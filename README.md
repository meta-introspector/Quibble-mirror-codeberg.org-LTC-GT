<div align="center">
  <img src="client/mascot_icon.webp" alt="Quibble Logo" width="200" />

  # Quibble

  *Futura Vox Libera*

  ---

[![In Active Development | Help Wanted](https://img.shields.io/badge/IN%20ACTIVE%20DEVELOPMENT-HELP%20WANTED-orange?style=for-the-badge)](https://codeberg.org/LTC-GT/Quibble/issues/12)

---

  [![TypeScript](https://img.shields.io/badge/typescript-%23007ACC.svg?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
  [![Node.js](https://img.shields.io/badge/node.js-6DA55F?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org)
  [![DAT](https://img.shields.io/badge/DAT-peer--to--peer-blue?style=for-the-badge)](https://dat-ecosystem.org/)
  [![Rust](https://img.shields.io/badge/rust-%23CE422B.svg?style=for-the-badge&logo=rust&logoColor=white)](https://www.rust-lang.org/)
  [![Tauri](https://img.shields.io/badge/tauri-24C8DB?style=for-the-badge&logo=tauri&logoColor=white)](https://tauri.app/)
  [![PNPM](https://img.shields.io/badge/pnpm-%234a4a4a.svg?style=for-the-badge&logo=pnpm&logoColor=f69220)](https://pnpm.io/)
  [![License: LGPL v3](https://img.shields.io/badge/License-LGPL_v3-blue.svg?style=for-the-badge)](https://www.gnu.org/licenses/lgpl-3.0)
  
  
  [![GNU/Linux](https://img.shields.io/badge/GNU%2FLinux-FCC624?style=for-the-badge&logo=linux&logoColor=black)](https://www.linux.org/)
  [![macOS](https://img.shields.io/badge/mac%20os-000000?style=for-the-badge&logo=macos&logoColor=F0F0F0)](https://www.apple.com/macos/)
  [![Windows](https://img.shields.io/badge/Windows-0078D4?style=for-the-badge&logo=windows&logoColor=white)](https://www.microsoft.com/windows/)

  ![CI](https://ci.codeberg.org/api/badges/17197/status.svg)

</div>

End-to-end encrypted, peer-to-peer chat with text, unlimited file and media sharing, and high-fidelity voice/video calls with screen sharing - no servers, no surveillance, no one in the middle. And powered by 100% free software you can trust!

Quibble is built on the `quibble` protocol, a self contained Typescript abstraction layer ontop of the [DAT Ecosystem P2P Javascript Project](https://dat-ecosystem.org).

Every room is an [Autobase](https://github.com/holepunchto/autobase) multi-writer log backed by [Corestore](https://github.com/holepunchto/corestore), so messages persist and can be delivered to peers who join later (offline delivery). Invite links use the `pear://quibble/...` format. Each peer's messages live in an append-only [Hypercore](https://github.com/holepunchto/hypercore) log, managed alongside file cores by [Corestore](https://github.com/holepunchto/corestore), and merged into a consistent room view by [Autobase](https://github.com/holepunchto/autobase). Peers discover each other and open noise-encrypted connections via [Hyperswarm](https://github.com/holepunchto/hyperswarm) - a DHT built on [HyperDHT](https://github.com/holepunchto/hyperdht) - with chat, replication, and WebRTC signaling all sharing a single pipe through [Protomux](https://github.com/holepunchto/protomux). No brokers, no central servers - no one to spy on you.

Quibble ships as a precompiled [Hyperdrive](https://github.com/holepunchto/hyperdrive) package. TypeScript is compiled to JavaScript ahead of time so the [Pear runtime](https://pears.com) can install and run the app directly from a `dat://` address - no build toolchain required at runtime. The app can also be packaged as a native desktop binary via [Tauri](https://tauri.app).

---

### Quibble aims to replace traditional chat and messaging platforms - from IRC to Discord and Slack - by building a fully free and user-owned ecosystem. 

Instead of relying on centralized services, Quibble gives you direct control: your device maintains a copy of the distributed hash table (DHT), so your data and network presence are truly yours.

Learn more on our website at https://quibble.chat

---


## Quick start

For install instructions, see [INSTALL.md](./INSTALL.md/#installing-quibble).

### In-room commands

We follow IRC-style slash commands for in-room actions. Type a command at the message prompt to execute it:

| Command | Description |
|---|---|
| `/send <path>` | Share a file (stored in a dedicated Hypercore) |
| `/download <msgId> [dir]` | Download a shared file |
| `/history [n]` | Show the last _n_ messages (default 30) |
| `/peers` | List connected peers |
| `/add-writer <hexKey>` | Grant write access to a peer |
| `/info` | Room key, link, writer/indexer status |
| `/quit` | Leave the room |

Anything else typed at the prompt is sent as a text message.

## Development

For quick development tips and build instructions, see [Development Tips of INSTALL.MD](./INSTALL.md#development-tips).

## Architecture

```mermaid
graph TD
    Client["Browser / Desktop<br/>(HTML + TypeScript)"]
    Server["Local Node.js Server<br/>HTTP + WebSocket"]
    P2PNode["Quibble P2P Node<br/>Identity · Rooms · Files · Calls"]
    Hyperswarm["Hyperswarm<br/>DHT peer discovery"]
    Corestore["Corestore<br/>Hypercore persistence"]
    Autobase["Autobase<br/>multi-writer room log"]
    Tauri["Tauri Shell (Rust)<br/>Desktop wrapper"]
    Hyperdrive["Hyperdrive<br/>Pear distribution"]

    Client <-->|"WebSocket / JSON"| Server
    Server -->|"creates / owns"| P2PNode
    P2PNode -->|"peer discovery"| Hyperswarm
    P2PNode -->|"read/write cores"| Corestore
    Corestore -->|"wraps"| Autobase
    Tauri -->|"spawns + opens WebView"| Server
    Hyperdrive -->|"seeds precompiled app"| Server
```

> [!NOTE]
> The server is always a local process - never a remote service. All P2P networking happens inside the Node.js process. The browser/WebView talks only to `localhost`.

### Key concepts

- **Rooms** - Each room is an Autobase whose bootstrap key is encoded as a `pear://quibble/<z32>` invite link. Every writer is also an indexer so any peer can produce the linearized view.
- **Messages** - JSON objects with a `type` field: `text`, `file`, `system`, `reaction`, `voice`, etc. All carry a sender public key, display name, timestamp, and unique ID.
- **Default encryption** - Room messages are encrypted by default with libsodium (`crypto_secretbox`) using a per-room key derived from the room key. `add-writer` control messages remain plaintext so Autobase membership updates still work.
- **File sharing** - Files are split into 64 KiB blocks in a new Hypercore. A `file` message in the room references the core key; recipients replicate it via Corestore.
- **Voice/Video** - Real-time audio, video, and screen-share over WebRTC, managed with [PeerJS](https://peerjs.com/). PeerJS normally needs a signaling broker; here its signaling rides the Autobase room channel as `call-signal` messages instead, so calls stay fully P2P with no broker. Each member dials every other, forming a mesh that scales to any number of participants. Codecs default to AV1 with Opus, falling back to VP9/VP8 where AV1 is unavailable. Media flows P2P (DTLS/SRTP) and never touches Autobase. A shared STUN/TURN default works out of the box; pick your own in Settings or override server-wide with `QUIBBLE_ICE_SERVERS_JSON` / `TURN_URL`. See [docs/stun-turn.md](docs/stun-turn.md).
- **Offline delivery** - Because messages live in Hypercores replicated through Corestore, a peer joining later will catch up on the full view history.
- **Paged sync (Git/Torrent-style)** - The Web UI fetches message history in pages by sequence cursor (`beforeSeq`) and loads older pages only when needed, so peers do not transmit an entire database file on each join.
- **Room types** - Every room carries an explicit `type` field (`room` or `dm`). DM rooms are end-to-end encrypted using an ECDH-derived key and are excluded from the main server list. Regular rooms and DM rooms are structurally identical at the Autobase layer; the type is stored in `rooms.json` and propagated to the client on connection.
- **Hyperdrive distribution** - The app can be packaged as a precompiled Hyperdrive (`pnpm build:hyperdrive`) and distributed via the Pear runtime (`pear seed ./hyperdrive`). TypeScript is compiled to JavaScript ahead of time so no compiler is needed at runtime.
