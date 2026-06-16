# Quibble - Developer Reference

> P2P chat built on Hyperswarm + Autobase. No central servers. Messages live in append-only Hypercores replicated across peers.

---

## Table of Contents

- [High-Level Architecture](#high-level-architecture)
- [Library (`lib/`)](#library-lib)
  - [Identity](#identity)
  - [Room](#room)
  - [Quibble (P2P Node)](#quibble-p2p-node)
  - [Friend Protocol](#friend-protocol)
  - [Messages](#messages)
  - [File Transfer](#file-transfer)
  - [Voice / Video](#voice--video)
- [Server (`server/`)](#server-server)
  - [Startup Sequence](#startup-sequence)
  - [WebSocket Dispatch](#websocket-dispatch)
  - [Session & Pipeline Context](#session--pipeline-context)
  - [Handler Modules](#handler-modules)
- [Application (`application/`)](#application-application)
- [Hyperdrive Packaging](#hyperdrive-packaging)
- [Cryptography Summary](#cryptography-summary)
- [Data Flow Diagrams](#data-flow-diagrams)
- [Environment Variables](#environment-variables)
- [Build & Dev Scripts](#build--dev-scripts)

---

## High-Level Architecture

```mermaid
graph TD
    Browser["Browser / WebView<br/>(HTML + TS client)"]
    WSServer["Node.js Server<br/>HTTP + WebSocket<br/>server/server.ts"]
    QuibbleNode["Quibble P2P Node<br/>lib/quibble.ts"]
    Hyperswarm["Hyperswarm<br/>(DHT peer discovery)"]
    Corestore["Corestore<br/>(Hypercore persistence)"]
    Autobase["Autobase<br/>(multi-writer log)"]
    TauriShell["Tauri Shell (Rust)<br/>application/src-tauri"]

    Browser <-->|"WebSocket / JSON messages"| WSServer
    WSServer -->|"creates / owns"| QuibbleNode
    QuibbleNode -->|"peer discovery"| Hyperswarm
    QuibbleNode -->|"read/write cores"| Corestore
    Corestore -->|"wraps"| Autobase
    TauriShell -->|"spawns node + opens WebView"| WSServer
```

> [!NOTE]
> The server is always a local process - it is never a remote service. The browser/WebView talks to `localhost`. All P2P networking happens inside the Node.js server process through `lib/quibble.ts`.

---

## Library (`lib/`)

These modules are the pure P2P primitives. They have no knowledge of the HTTP/WebSocket server.

### Identity

**File:** [lib/identity.ts](lib/identity.ts)

Identity is an Ed25519 keypair derived from a 24-word BIP-39 mnemonic (256-bit entropy). This means a single seed phrase can recover an identity on any device.

```mermaid
flowchart TD
    SeedPhrase["24-word BIP-39 mnemonic<br/>(256-bit entropy)"]
    Entropy["Raw entropy bytes (32B)"]
    Keypair["Ed25519 keypair<br/>publicKey + secretKey"]
    IdentityState["IdentityState JSON<br/>{ seedPhrase, name, updatedAt }"]
    AutobaseStore["Autobase-backed Corestore<br/>~/.quibble/identity-hyperdb/"]

    SeedPhrase -->|"mnemonicToEntropy()"| Entropy
    Entropy -->|"crypto.keyPair()"| Keypair
    SeedPhrase --> IdentityState
    IdentityState -->|"base.append()"| AutobaseStore
    AutobaseStore -->|"view.get(last)"| IdentityState
```

**Key functions:**

| Function | Purpose |
|---|---|
| `loadIdentity(opts)` | Load or create identity from `~/.quibble`. Returns `{ publicKey, secretKey, seedPhrase, name, dir }`. |
| `importSeedPhrase(phrase)` | Replaces identity; validates phrase produces a 32-byte keypair before persisting. |
| `setName(name)` | Appends a new identity state with the updated display name. |
| `getSeedPhrase(opts)` | Reads the current mnemonic for backup/export. |

> [!CAUTION]
> Identity state is stored as an **append-only Autobase log**. Importing a new seed phrase does not delete the old state - it appends a new record. The last record always wins. Legacy `~/.neet/identity.json` files are migrated automatically on first load.

> [!WARNING]
> The `secretKey` buffer must never be logged or transmitted. All downstream callers receive only the `publicKey` hex for sharing.

---

### Room

**File:** [lib/room.ts](lib/room.ts)

A room is an **Autobase** with one linearised view core. Every participant is a writer + indexer so any peer can produce the view.

```mermaid
classDiagram
    class Room {
        +store: Corestore
        +identity: Identity
        +encryptionKey: Buffer | null
        +base: Autobase
        +key: Buffer
        +discoveryKey: Buffer
        +writable: boolean
        +inviteLink: string
        +ready()
        +append(msg)
        +history(n)
        +historyPage(opts)
        +watch(cb)
        +addWriter(writerKey)
        +close()
    }

    class Autobase {
        +local: Hypercore
        +view: Hypercore
        +activeWriters: number
        +append(value)
        +update()
        +addWriter(key)
    }

    Room --> Autobase : owns
```

**Invite link format:**

```
pear://quibble/<z32-encoded(key[32B] + padding[96B])>
```

The 96 bytes of padding are BLAKE2b-derived from the key using seed `quibble-invite-v2` - they are cosmetic (preventing short links) and do not carry key material.

**Message encryption:**

All non-system messages are encrypted at rest in the Autobase view using `xsalsa20poly1305` (libsodium `crypto_secretbox_easy`). The key is BLAKE2b-derived from the room key:

```
messageKey = BLAKE2b("quibble-room-msg-v1" || roomKey)
```

> [!IMPORTANT]
> `add-writer`, `room-admin-set`, and `room-owner-set` system messages are stored **in plaintext** so the `apply` handler can verify admin authority without needing the room encryption key. All other messages are encrypted.

**Admin model (inside `apply`):**

```mermaid
flowchart TD
    Node["Autobase node arrives"]
    IsSystem{type == system?}
    Action{action?}
    EnsureAdmins["Replay view to build<br/>admin/owner set"]
    AddWriter["host.addWriter() if<br/>sender is admin or no admins set yet"]
    AdminSet["Replace admins set<br/>(owner always preserved)"]
    OwnerSet["Set owner, add to admins"]
    AppendView["view.append(msg)<br/>(always, for auditability)"]

    Node --> IsSystem
    IsSystem -->|yes| Action
    IsSystem -->|no| AppendView
    Action -->|add-writer| EnsureAdmins --> AddWriter --> AppendView
    Action -->|room-admin-set| EnsureAdmins --> AdminSet --> AppendView
    Action -->|room-owner-set| EnsureAdmins --> OwnerSet --> AppendView
    Action -->|other| AppendView
```

> [!NOTE]
> Rejected privilege operations (e.g. a non-admin trying to add a writer) are still appended to the view for auditability. The operation is simply not executed by `host.addWriter()`.

---

### Quibble (P2P Node)

**File:** [lib/quibble.ts](lib/quibble.ts)

The central orchestrator. Manages one identity, one Corestore, one Hyperswarm instance, and N rooms.

```mermaid
graph LR
    Quibble["Quibble<br/>(EventEmitter)"]
    Swarm["Hyperswarm"]
    Store["Corestore"]
    Rooms["Map&lt;keyHex, Room&gt;"]
    WriterSync["Protomux channel<br/>quibble-room-sync<br/>(writer-key negotiation)"]
    FriendProto["Protomux channel<br/>quibble-friend<br/>(friend requests/accepts)"]

    Quibble --> Swarm
    Quibble --> Store
    Quibble --> Rooms
    Swarm -->|"on connection"| WriterSync
    Swarm -->|"on connection"| FriendProto
    Store -->|"replicate(socket)"| Swarm
```

**Connection lifecycle per socket:**

```mermaid
sequenceDiagram
    participant Swarm
    participant Quibble
    participant Socket

    Swarm->>Quibble: connection(socket, info)
    Quibble->>Socket: store.replicate(socket)
    Quibble->>Socket: _attachWriterSync(socket)
    Quibble->>Socket: _attachFriendProtocol(socket)
    Quibble->>Socket: _announceAllRoomsToSocket(socket)
    Note over Socket: Flush pending friend messages
    Socket-->>Quibble: close
    Quibble->>Quibble: cleanup maps & channels
```

**Writer-sync protocol (`quibble-room-sync`):**

When peers connect, each side announces its local writer key per room. The receiving side verifies a signature and calls `room.addWriter()` if authorized.

DM rooms require the identity key to match the stored friend key **and** the signature to verify before granting access.

```mermaid
sequenceDiagram
    participant PeerA
    participant PeerB

    PeerA->>PeerB: { type: 'room-local-writer', roomKey, writerKey, identityKey, signature }
    Note over PeerB: Verify: sodium.crypto_sign_verify_detached(sig, sigData, identityKey)
    Note over PeerB: For DM rooms: also check identityKey == allowedFriend
    PeerB->>PeerB: room.addWriter(writerKey)
    PeerB->>PeerA: { type: 'room-local-writer', ... } (mirror)
```

---

### Friend Protocol

**File:** [lib/friend-protocol.ts](lib/friend-protocol.ts)

All friend signaling (request + accept) is end-to-end encrypted using **X25519 ECDH + XSalsa20-Poly1305** (`crypto_box_easy`).

Ed25519 identity keys are converted to X25519 curve keys in-process using `crypto_sign_ed25519_sk_to_curve25519` / `crypto_sign_ed25519_pk_to_curve25519`.

```mermaid
sequenceDiagram
    participant Alice
    participant Swarm
    participant Bob

    Alice->>Alice: encryptFriendMessage(payload, aliceSecretKey, alicePubHex, bobPubHex)
    Note over Alice: Wire: { enc:"crypto_box", from, to, nonce, box }
    Alice->>Swarm: join(discoveryKey(bobPubKey))
    Alice->>Swarm: broadcast encrypted message to all peers
    Swarm->>Bob: encrypted message arrives
    Bob->>Bob: decryptFriendMessage(buf, bobSecretKey, bobPubHex)
    Note over Bob: Fast-reject if envelope.to != bobPubHex
    Bob->>Bob: emit('friend-message', decrypted)
```

**DM encryption key derivation (on accept):**

```
sharedSecret = X25519(mySecretKey, theirPublicKey)
dmEncKey = BLAKE2b("quibble-dm-v1" || sharedSecret)
```

Both peers independently compute the same key. It is never transmitted.

> [!CAUTION]
> `_pendingFriendMessages` buffers outgoing messages in memory. If the process is killed before the peer connects, queued messages are lost. There is currently no durable message queue.

---

### Messages

**File:** [lib/messages.ts](lib/messages.ts)

Pure constructors - no I/O. Every message carries:

| Field | Type | Description |
|---|---|---|
| `type` | string | `text`, `file`, `voice`, `video`, `system`, `reaction`, `encrypted` |
| `id` | hex(16B) | Unique message ID (random) |
| `sender` | hex(32B) | Sender's Ed25519 public key |
| `senderName` | string | Display name at send time |
| `senderStatus` | string | `online` \| `idle` \| `dnd` \| `invisible` \| `offline` |
| `timestamp` | number | Unix ms |

System messages also carry `action` and `data` fields. Known actions:

`join`, `leave`, `add-writer`, `room-owner-set`, `room-admin-set`, `room-profile-set`, `room-name-set`, `room-kick`, `room-ban`, `room-unban`, `room-unkick`, `room-disband`, `channel-add`, `channel-kick`, `message-edit`, `message-reaction`, `message-pin`, `message-unpin`, `custom-emoji-add`, `custom-emoji-remove`, `call-start`, `call-join`, `call-signal`, `call-end`

---

### File Transfer

**File:** [lib/file-transfer.ts](lib/file-transfer.ts)

Files are stored in a dedicated per-file Hypercore (not the room Autobase). The room log only holds a `file` message with the Hypercore key as a pointer.

```mermaid
sequenceDiagram
    participant Sender
    participant Store as Corestore
    participant Room

    Sender->>Store: store.get({ name: 'file-ts-name' })
    loop every 64 KiB block
        Sender->>Store: core.append(block)
    end
    Sender->>Room: room.append(fileMsg(filename, size, mime, core.key, identity))
    Note over Room: coreKey hex in message points to the file core

    participant Receiver
    Room->>Receiver: file message arrives via watch()
    Receiver->>Store: store.get(key)
    Receiver->>Store: core.update({ wait: true })
    loop i = 0..core.length
        Receiver->>Store: core.get(i)
    end
    Receiver->>Receiver: write blocks to destDir/filename
```

> [!NOTE]
> Files persist and are available to peers who join later, since the Hypercore is replicated via Corestore over every Hyperswarm connection.

---

### Voice / Video

**Files:** [lib/voice.ts](lib/voice.ts), [lib/video.ts](lib/video.ts), [lib/rtc-config.ts](lib/rtc-config.ts), [lib/peerjs-bridge.ts](lib/peerjs-bridge.ts), [client/app.calls.peerjs-adapter.ts](client/app.calls.peerjs-adapter.ts), [client/app.calls.calling.ts](client/app.calls.calling.ts)

Calls run on **PeerJS**. PeerJS expects a central PeerServer broker, which Quibble does not have.
Instead, `app.calls.peerjs-adapter.ts` subclasses `Peer` and overrides `_createServerConnection()`
to return a `DhtSignalingSocket`. That socket tunnels PeerJS's OFFER/ANSWER/CANDIDATE messages
through the existing `call-signal` channel (Autobase, replicated over Hyperswarm) and feeds inbound
ones back in. No broker, and it works on Pear mobile where no Node server runs.

The call mesh forms by one rule: members already in a call dial each newcomer (on `call-join`); the
newcomer only answers. That gives exactly one connection per pair and scales to any number of peers.

Codecs prefer **AV1 > VP9 > VP8** for video and **Opus** for audio via `setCodecPreferences`,
falling back automatically where AV1 is not available (most mobile). ICE config comes from
`lib/rtc-config.ts` (server defaults) layered with the user's Settings; see
[docs/stun-turn.md](docs/stun-turn.md).

PeerJS ships as a browser UMD bundle copied to `client/vendor/peerjs.min.js` by
`scripts/copy-vendor.mjs` (run automatically by `pnpm build:ts`), since the client loads plain
`<script>` tags with no bundler.

---

## Server (`server/`)

The server is a Node.js HTTP + WebSocket process. It bridges the browser UI to the P2P node.

### Startup Sequence

**File:** [server/server.ts](server/server.ts)

```mermaid
sequenceDiagram
    participant Process
    participant HTTP
    participant P2P

    Process->>HTTP: createServer + WebSocketServer
    Process->>HTTP: listen (PORT, HOST) - immediately
    Note over HTTP: Browser can connect; messages held until p2pReady
    Process->>P2P: loadIdentity()
    Process->>P2P: initQuibble(identity) - retry up to 8x on Corestore lock
    Process->>P2P: createProfileStore, createFriendsStore, createRoomStore
    Process->>P2P: restorePersistedRooms()
    Process->>P2P: registerDmRoom() for all friends with dmRoomKey
    Process->>Process: _resolveP2PReady()
    Note over HTTP: WebSocket connections released
    HTTP->>Process: new WS connection
    Process->>Browser: identity, friends-list, room-info, rtc-config
```

> [!IMPORTANT]
> HTTP and WebSocket listeners start **before** the P2P node is ready. Incoming WebSocket connections wait on the `p2pReady` promise. This prevents the browser spinning on connection retries during slow startup.

---

### WebSocket Dispatch

**File:** [server/ws-dispatch.ts](server/ws-dispatch.ts)

All incoming WebSocket messages are dispatched by `msg.type` in a single `switch` statement:

```mermaid
graph TD
    WS["ws.on('message')"]
    Parse["JSON.parse()"]
    PCtx["PipelineContext<br/>= SessionContext + msg"]
    Dispatch["dispatchMessage(pctx)"]
    Handlers["Handler modules<br/>profile / identity / room /<br/>messages / calls / friends"]
    ErrorGuard["Error handler<br/>'Not writable' -&gt; room-permission<br/>others -&gt; error"]

    WS --> Parse --> PCtx --> Dispatch --> Handlers
    Dispatch -->|throws| ErrorGuard
```

---

### Session & Pipeline Context

**File:** [server/context.ts](server/context.ts)

```mermaid
classDiagram
    class SessionContext {
        +ws: WebSocket
        +quibble: Quibble
        +identity: Identity
        +profile: Profile
        +senderHex: string
        +saveProfile()
        +saveFriend()
        +removeFriend()
        +getFriend()
        +hasFriend()
        +persistRoom()
        +unpersistRoom()
        +startWatching()
        +stopWatching()
        +getActiveCall()
        +setActiveCall()
        +clearActiveCallByRoomCallId()
        +clearActiveCallsForRoom()
        +scheduleLocalReset()
        +scheduleIdentityReload()
    }

    class PipelineContext {
        +msg: Record of string to unknown
    }

    SessionContext <|-- PipelineContext
```

`SessionContext` lives for the lifetime of a WebSocket connection. `PipelineContext` is a shallow spread of `SessionContext` plus the parsed message - created once per incoming frame.

Handlers mutate `pctx.profile` via `ctx.saveProfile()`; the server syncs this back to `ctx.profile` after dispatch.

---

### Handler Modules

| Module | Handlers |
|---|---|
| [server/profile/handler.ts](server/profile/handler.ts) | `set-profile`, `set-presence-status` |
| [server/identity/handler.ts](server/identity/handler.ts) | `download-seed-phrase`, `import-seed-phrase`, `reset-local-db` |
| [server/room/handler.ts](server/room/handler.ts) | `create-room`, `join-room`, `leave-room`, `watch-room`, `set-room-name`, `set-room-profile`, `set-room-admins`, `set-room-owner`, `disband-room`, `kick-user-channel`, `ban-user`, `unban-user` |
| [server/messages/handler.ts](server/messages/handler.ts) | `send-message`, `edit-message`, `toggle-message-reaction`, `add-channel`, `upload-file`, `pin-message`, `unpin-message`, `get-history`, `download-file`, `add-custom-emoji`, `remove-custom-emoji` |
| [server/calls/handler.ts](server/calls/handler.ts) | `start-call`, `join-call`, `call-signal`, `end-call` |
| [server/friends/handler.ts](server/friends/handler.ts) | `friend-request`, `friend-accept`, `remove-friend` |

**Room moderation checks (applied before every mutation):**

```mermaid
flowchart TD
    Req["Incoming mutation request"]
    Ban{Sender banned?}
    ModOnly{Channel mod-only?}
    Admin{Sender admin?}
    OK["Allow"]
    Deny["Send error, return"]

    Req --> Ban
    Ban -->|yes| Deny
    Ban -->|no| ModOnly
    ModOnly -->|yes| Admin
    Admin -->|yes| OK
    Admin -->|no| Deny
    ModOnly -->|no| OK
```

**Writer-access wait:** When a room is not yet writable (write access propagates async over P2P), the server waits up to ~2 seconds before rejecting with `room-not-writable`. This covers the common case of a peer who just joined and hasn't received the writer grant yet.

---

## Application (`application/`)

**File:** [application/src-tauri/src/lib.rs](application/src-tauri/src/lib.rs)

A Tauri (Rust) wrapper that runs the Node.js server as a subprocess and opens a WebView pointing to `http://127.0.0.1:3000`.

```mermaid
sequenceDiagram
    participant Tauri
    participant Node
    participant WebView

    Tauri->>Node: spawn node dist/ui/server.js (PORT=3000 HOST=127.0.0.1)
    Tauri->>Tauri: wait_for_server(30s) - poll TCP :3000 every 250ms
    Tauri->>WebView: window.show()
    WebView->>Node: WebSocket connection to ws://127.0.0.1:3000
    Note over Tauri: System tray: Open / Quit
    Note over Tauri: CloseRequested - dialog: Minimize to Tray or Quit
    Tauri->>Node: kill() on Quit / RunEvent::Exit
```

> [!NOTE]
> On Linux, `WEBKIT_DISABLE_DMABUF_RENDERER=1` is set automatically to work around NVIDIA GPU DMA-BUF failures in WebKitGTK.

> [!CAUTION]
> The Tauri build locates `package.json` by walking up the directory tree from the executable. In production bundles the Node.js files must be present relative to the binary or bundled as Tauri sidecars. The current production path resolution walks up to 10 levels looking for `package.json`.

---

## Hyperdrive Packaging

**Script:** [scripts/build-hyperdrive.mjs](scripts/build-hyperdrive.mjs)

Assembles a self-contained `hyperdrive/` directory from precompiled JS, suitable for seeding to a Hyperdrive or running with the Pear runtime. TypeScript is compiled ahead of time — no TS toolchain needed at runtime.

**Build steps:**

1. `pnpm build:css` — compile Tailwind CSS
2. `pnpm build:ts` — compile TS → `dist/`
3. Copy compiled JS trees (`dist/{client,server,lib,bin}`) into `hyperdrive/`
4. Copy static assets (`index.html`, `*.css`, `*.webp`) from `client/` into `hyperdrive/client/` alongside the compiled JS
5. Write `hyperdrive/package.json` — runtime deps only, Pear metadata

**Output layout:**

| Path | Contents |
|---|---|
| `hyperdrive/{server,lib,bin}/` | Compiled server, library, and bin JS |
| `hyperdrive/client/` | Compiled client JS + all static assets co-located |
| `hyperdrive/package.json` | `"main": "server/server.js"`, `"pear": { "type": "terminal" }`, runtime deps |

**Path resolution in packaged mode:**

`server/server.ts` detects whether it is running inside a Hyperdrive by checking if `PROJECT_ROOT/client/` exists. In a Hyperdrive the project root resolves outside the drive, so the check fails and `PUBLIC_STATIC` falls back to `PUBLIC_COMPILED` — both then point to `hyperdrive/client/` which holds all assets. In dev the source `client/` exists so the two-root fallback behaviour is unchanged.

**Pear commands:**

```bash
pear seed ./hyperdrive    # publish to Hyperdrive network
pear dev ./hyperdrive     # run locally via Pear runtime
```

> [!NOTE]
> `"pear": { "type": "terminal" }` starts the HTTP + WebSocket server; the user opens a browser to the printed port. Change to `"type": "desktop"` and add `Pear.Window` management if a native window is required.

---

## Cryptography Summary

| Operation | Algorithm | Key material |
|---|---|---|
| Identity keypair | Ed25519 | Derived from 32B BIP-39 entropy |
| Room message encryption | XSalsa20-Poly1305 (`crypto_secretbox_easy`) | `BLAKE2b("quibble-room-msg-v1" + roomKey)` |
| Friend message encryption | X25519 + XSalsa20-Poly1305 (`crypto_box_easy`) | Ed25519 keys converted to X25519 in-process |
| DM encryption key | ECDH (`crypto_scalarmult`) + BLAKE2b | `BLAKE2b("quibble-dm-v1" + sharedSecret)` - never transmitted |
| Writer-sync signature | Ed25519 (`crypto_sign_detached`) | Identity secret key |
| Friend-accept signature | Ed25519 (`crypto_sign_detached`) | Identity secret key |
| Room invite padding | BLAKE2b | `BLAKE2b("quibble-invite-v2" + roomKey)` |
| Peer discovery | HyperDHT topics | `discoveryKey(roomKey)` or `discoveryKey(identityPublicKey)` |

> [!WARNING]
> All cryptographic operations use `sodium-universal` (libsodium bindings). The message key is derived from the room's Autobase key - losing the room key means losing the ability to decrypt the message history even if the raw Corestore data still exists.

---

## Data Flow Diagrams

### Sending a chat message end-to-end

```mermaid
sequenceDiagram
    participant UI as Browser UI
    participant WS as WebSocket Server
    participant Room as Room (Autobase)
    participant Peers as Remote Peers

    UI->>WS: { type: 'send-message', roomKey, text, channelId }
    WS->>WS: moderation checks
    WS->>Room: room.append(textMsg + channelId)
    Room->>Room: encryptMessage(msg, messageKey)
    Room->>Room: base.append(encrypted)
    Room->>Peers: Corestore replicates new Hypercore block
    Peers->>Peers: base.update() -> decryptMessage
    Peers->>Peers: watcher callbacks fire
    Peers-->>WS: (other clients' room watchers emit room-message)
    WS-->>UI: { type: 'room-message', ... }
```

### Friend request -> DM room creation

```mermaid
sequenceDiagram
    participant Alice as Alice (UI)
    participant AliceServer as Alice (Server)
    participant Swarm
    participant BobServer as Bob (Server)
    participant Bob as Bob (UI)

    Alice->>AliceServer: { type: 'friend-request', targetKey }
    AliceServer->>Swarm: sendFriendRequest(targetKey, name)
    Note over AliceServer: Encrypted with Bob's public key
    Swarm->>BobServer: encrypted friend-request message
    BobServer->>Bob: { type: 'friend-request-received', fromKey, fromName }
    Bob->>BobServer: { type: 'friend-accept', fromKey }
    BobServer->>BobServer: createRoom() -> DM room
    BobServer->>BobServer: derive dmEncKey = ECDH(bob, alice)
    BobServer->>Swarm: sendFriendAccept(aliceKey, name, dmRoomLink)
    Note over BobServer: Signed with Bob's secret key
    Swarm->>AliceServer: encrypted friend-accept message
    AliceServer->>AliceServer: verify signature
    AliceServer->>AliceServer: derive dmEncKey = ECDH(alice, bob)
    AliceServer->>AliceServer: joinRoom(dmRoomLink, { encryptionKey })
    AliceServer->>Alice: { type: 'friend-saved', key, dmRoomKey }
```

---

## Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP/WS listen port |
| `HOST` | `0.0.0.0` | Bind address |
| `QUIBBLE_IDENTITY_DIR` | `~/.quibble` | Identity storage directory |
| `QUIBBLE_UI_STORAGE` | `<identity.dir>/storage-ui` | Corestore data directory |
| `QUIBBLE_ICE_SERVERS_JSON` | - | JSON array of ICE server objects; overrides all defaults |
| `TURN_URL` | - | TURN server URL handed to every client (replaces the shared default relay) |
| `TURN_USERNAME` | - | TURN credential username |
| `TURN_CREDENTIAL` | - | TURN credential password |

---

## Build & Dev Scripts

```bash
# TypeScript compile
pnpm build:ts

# Run server only (browser UI mode)
pnpm dev

# Run two isolated clients for local P2P testing
pnpm dev:dual          # spawns client-a (:3000) and client-b (:3001)
pnpm dev:client-a      # client-a alone
pnpm dev:client-b      # client-b alone

# CSS (Tailwind)
pnpm build:css
pnpm watch:css

# Tests
pnpm test              # all
pnpm test:lib          # identity + messages + rtc-config unit tests
pnpm test:client       # peerjs signaling bridge + codec preference tests
pnpm test:server       # typecheck test

# Hyperdrive / Pear packaging
pnpm build:hyperdrive  # compile + assemble hyperdrive/ output directory
pnpm hyperdrive        # build + run server from hyperdrive/ (mirrors pnpm dev)

# Desktop (Tauri)
pnpm desktop:dev
pnpm desktop:build
pnpm desktop:build:macos
pnpm desktop:build:linux
pnpm desktop:build:windows
pnpm desktop:build:all
```

> [!NOTE]
> `pnpm dev` uses `server/server.ts` directly (the canonical server). `dist/ui/server.js` (used by Tauri) is a copy compiled into `dist/ui/` - both run the same code.

> [!CAUTION]
> Corestore acquires a file lock on the storage directory. Starting two dev servers pointing at the same `QUIBBLE_UI_STORAGE` will cause the second to retry 8 times then throw `"Corestore path is locked"`. Use `pnpm dev:dual` or separate env vars to run two nodes.
