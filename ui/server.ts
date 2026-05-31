/**
 * Main HTTP + WebSocket server.
 *
 *   1. HTTP + WebSocket listen — starts immediately so the browser doesn't
 *      spin on retries while the P2P node is warming up.
 *   2. P2P init — loads identity, starts Quibble, restores persisted rooms.
 *   3. p2pReady resolves — WebSocket connections accepted before this point
 *      are held and released once the P2P node is ready.
 *
 * Each WebSocket connection gets a SessionContext — a snapshot of the shared
 * server state (identity, profile, quibble) scoped to that connection's
 * lifetime. Handlers receive a PipelineContext (SessionContext + parsed
 * message) and write mutations back via ctx.profile after dispatch.
 */

import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'
import { existsSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import b4a from 'b4a'

import { loadIdentity } from '../lib/identity.js'
import { createProfileStore } from './profile-store.js'
import { createFriendsStore } from './friends-store.js'
import { createRoomStore } from './room-store.js'
import { initQuibble } from './quibble-init.js'
import { createCallTracker } from './call-tracker.js'
import { createRoomWatcher } from './room-watcher.js'
import { findOpenPort } from './helpers.js'
import { parseIceServersFromEnv, getDefaultIceServers, getLanUrls } from './utils.js'
import { createHttpHandler } from './http-handler.js'
import { dispatchMessage } from './ws-dispatch.js'

import type { SessionContext } from './handlers/context.js'
import type { PipelineContext } from './handlers/context.js'
import { normalizePresenceStatus } from './handlers/context.js'

// Config
const __dirname = dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = join(__dirname, '..', '..')
const PUBLIC_COMPILED = join(__dirname, '..', 'ui', 'public')
const PUBLIC_STATIC = join(PROJECT_ROOT, 'ui', 'public')
const DEFAULT_PORT = Number(process.env.PORT || 3000)
const LISTEN_HOST = process.env.HOST || '0.0.0.0'
const IDENTITY_DIR = process.env.QUIBBLE_IDENTITY_DIR ? String(process.env.QUIBBLE_IDENTITY_DIR) : undefined

const rtcIceServers = parseIceServersFromEnv() || getDefaultIceServers()

let localResetInProgress = false

// Shutdown / reset
function scheduleAppShutdown ({ wipeLocal = false } = {}) {
  if (localResetInProgress) return
  localResetInProgress = true

  setTimeout(async () => {
    try {
      await quibble.destroy()
    } catch (err) {
      console.error('Failed destroying Quibble during reset:', (err as Error).message)
    }

    try { wss.close() } catch {}
    try { httpServer.close() } catch {}

    if (wipeLocal) {
      const resetPaths = new Set([identity.dir!])
      if (storageDir && !storageDir.startsWith(identity.dir!)) resetPaths.add(storageDir)

      for (const target of resetPaths) {
        try {
          rmSync(target, { recursive: true, force: true })
        } catch (err) {
          console.error(`Failed deleting ${target}:`, (err as Error).message)
        }
      }
    }

    setTimeout(() => process.exit(0), 120)
  }, 40)
}

function scheduleLocalReset () {
  scheduleAppShutdown({ wipeLocal: true })
}

function scheduleIdentityReload () {
  scheduleAppShutdown({ wipeLocal: false })
}

const httpServer = createServer(createHttpHandler({
  publicCompiled: PUBLIC_COMPILED,
  publicStatic: PUBLIC_STATIC,
  onReset: scheduleLocalReset
}))

// Early HTTP + WebSocket listen
// Start accepting connections immediately so the browser doesn't spin on
// retries while the P2P node is still warming up.
const listenPort = await findOpenPort(DEFAULT_PORT)
if (listenPort !== DEFAULT_PORT) {
  console.warn(`⚠️  Port ${DEFAULT_PORT} is in use, using ${listenPort} instead.`)
}
const wss = new WebSocketServer({ server: httpServer })
wss.on('error', (err) => {
  console.error('WebSocket server error:', err.message)
})
await new Promise<void>((resolve, reject) => {
  httpServer.once('error', reject)
  httpServer.listen(listenPort, LISTEN_HOST, resolve)
})
console.log(`\n  🚀 Quibble Web UI running at http://localhost:${listenPort}`)
const lanUrls = getLanUrls(listenPort)
for (const url of lanUrls) console.log(`  📱 LAN: ${url}`)
console.log('')

// Gate that resolves once the P2P node + persisted rooms are ready.
let _resolveP2PReady: () => void
const p2pReady: Promise<void> = new Promise(resolve => { _resolveP2PReady = resolve })

// P2P Node
let identity = await loadIdentity({ dir: IDENTITY_DIR })
let storageDir: string
const { quibble, storageDir: _storageDir } = await initQuibble(identity)
storageDir = _storageDir


// Profile persistence
const { profilePath, loadProfile, saveProfile } = createProfileStore(identity)

// Friends persistence
const { loadFriends, saveFriend, removeFriend } = createFriendsStore(identity)

// Room persistence
const roomsPath = join(identity.dir!, 'rooms.json')
const { persistRoom, unpersistRoom, restorePersistedRooms } = createRoomStore(roomsPath, quibble)

// Active calls
const { setActiveCall, getActiveCall, clearActiveCallByRoomCallId, clearActiveCallsForRoom } = createCallTracker()

// Room watchers
const { startWatching, stopWatching, cleanupConnection } = createRoomWatcher()

await restorePersistedRooms()

for (const { key, dmRoomKey } of loadFriends()) {
  if (dmRoomKey) quibble.registerDmRoom(dmRoomKey, key)
}

_resolveP2PReady!()
console.log(`  Identity: ${identity.name} (${b4a.toString(identity.publicKey!, 'hex').slice(0, 16)}…)`)
console.log(`  Storage:  ${storageDir}\n`)

// WebSocket connection handler
wss.on('connection', async (ws) => {
  await p2pReady
  if (ws.readyState !== ws.OPEN) return

  let profile = loadProfile()
  if (!existsSync(profilePath)) {
    profile = saveProfile(profile)
  }
  identity.name = profile.username || profile.fullName || identity.name
  identity.avatar = profile.avatar || null
  identity.status = normalizePresenceStatus(profile.presenceStatus)
  const pubKeyHex = b4a.toString(identity.publicKey, 'hex')

  ws.send(JSON.stringify({ type: 'rtc-config', iceServers: rtcIceServers }))

  ws.send(JSON.stringify({
    type: 'identity',
    publicKey: pubKeyHex,
    name: profile.username,
    fullName: profile.fullName,
    username: profile.username,
    avatar: profile.avatar,
    presenceStatus: identity.status,
    setupDone: profile.setupDone
  }))

  ws.send(JSON.stringify({ type: 'friends-list', friends: loadFriends() }))

  for (const [keyHex, room] of quibble.rooms) {
    ws.send(JSON.stringify({
      type: 'room-info',
      roomKey: keyHex,
      link: room.inviteLink,
      writable: room.writable
    }))
  }

  /**
   * SessionContext — per-connection
   *
   * Holds references to the P2P node, identity, and profile so that
   * every message handler on this connection shares the same live state.
   * Mutating `ctx.profile` here (e.g. via `saveProfile`) is the canonical
   * way for handlers to propagate profile changes without re-loading disk.
   *
   */
  const ctx: SessionContext = {
    ws,
    quibble,
    identity,
    profile,
    senderHex: pubKeyHex,
    saveProfile: (data) => {
      const updated = saveProfile(data)
      ctx.profile = updated
      return updated
    },
    saveFriend,
    removeFriend,
    persistRoom,
    unpersistRoom,
    startWatching: (room, keyHex) => startWatching(room, keyHex, ws),
    stopWatching: (keyHex) => stopWatching(keyHex, ws),
    getActiveCall,
    setActiveCall,
    clearActiveCallByRoomCallId,
    clearActiveCallsForRoom,
    scheduleLocalReset,
    scheduleIdentityReload
  }

  /**
   * Message pipeline — runs once per incoming WebSocket frame.
   *
   * Flow:
   *   raw bytes -> JSON parse -> PipelineContext -> dispatchMessage -> handler
   *
   * PipelineContext is a shallow copy of SessionContext extended with the
   * parsed message. Handlers may mutate `pctx.profile`; the mutation is
   * written back to `ctx.profile` after dispatch so the session stays in sync.

   */
  ws.on('message', async (raw) => {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(raw.toString())
    } catch {
      return
    }

    // Assemble the per-message context by spreading session state + message.
    const pctx: PipelineContext = { ...ctx, msg }

    try {
      await dispatchMessage(pctx)
    } catch (err) {
      const rawMessage = String((err as Error)?.message || 'Server error')
      if (rawMessage === 'Not writable') {
        const roomKey = msg?.roomKey ? String(msg.roomKey) : null
        const room = roomKey ? quibble.rooms.get(roomKey) : null
        ws.send(JSON.stringify({
          type: 'room-permission',
          roomKey,
          writable: room ? Boolean(room.writable) : false
        }))
        ws.send(JSON.stringify({
          type: 'error',
          code: 'room-not-writable',
          roomKey,
          message: 'This room is read-only on this device. Ask a current room writer to grant write access before sending messages.'
        }))
      } else {
        ws.send(JSON.stringify({ type: 'error', message: rawMessage }))
      }
    }

    // Sync profile mutations back to the session context
    ctx.profile = pctx.profile
  })

  ws.on('close', () => cleanupConnection(ws))
})


// Peer events
quibble.swarm.on('connection', (socket: { on: (event: string, cb: () => void) => void }, info: { publicKey: Buffer }) => {
  const peerKey = b4a.toString(info.publicKey, 'hex')
  broadcast({ type: 'peer-connected', peerKey })
  broadcastSwarmStats()
  socket.on('close', () => {
    broadcast({ type: 'peer-disconnected', peerKey })
    broadcastSwarmStats()
  })
})

// Friend message events
quibble.on('friend-message', async (msg: Record<string, unknown>) => {
  if (msg.type === 'friend-accept') {
    const key = String(msg.fromKey)
    const name = String(msg.fromName || '')
    const dmRoomLink = msg.dmRoomLink ? String(msg.dmRoomLink) : null
    const dmEncryptionKey = msg._derivedEncKey ? String(msg._derivedEncKey) : null

    console.log('[friend-accept] from:', key.slice(0, 8), 'dmRoomLink:', dmRoomLink ? dmRoomLink.slice(0, 32) + '…' : null, '_derivedEncKey:', dmEncryptionKey ? 'set' : 'null')

    let dmRoomKey: string | undefined
    if (dmRoomLink) {
      try {
        const encryptionKey = dmEncryptionKey ? b4a.from(dmEncryptionKey, 'hex') : null
        const dmRoom = await quibble.joinRoom(dmRoomLink, { encryptionKey })
        dmRoomKey = b4a.toString(dmRoom!.key!, 'hex')
        persistRoom(dmRoomKey, dmRoomLink, dmEncryptionKey)
        quibble.registerDmRoom(dmRoomKey, key)
        console.log('[friend-accept] joined DM room:', dmRoomKey.slice(0, 8))
      } catch (err) {
        console.error('[friend-accept] joinRoom failed:', (err as Error).message)
      }
    }

    saveFriend(key, name, dmRoomKey)
    broadcast({ type: 'friend-saved', key, name: name || key.slice(0, 8), dmRoomKey: dmRoomKey ?? null, dmRoomLink: dmRoomLink ?? null })
  } else {
    broadcast({
      type: 'friend-request-received',
      fromKey: msg.fromKey,
      fromName: msg.fromName,
      timestamp: msg.timestamp
    })
  }
})

// Broadcast helpers
function broadcastSwarmStats () {
  const connections = quibble.swarm.connections?.size ?? 0
  const rooms = quibble.rooms.size
  const writers = new Map()
  for (const [key, room] of quibble.rooms) {
    writers.set(key, room.base?.activeWriters ?? 0)
  }
  broadcast({ type: 'swarm-stats', connections, rooms, writers: Object.fromEntries(writers) })
}

function broadcast (msg: Record<string, unknown>) {
  const data = JSON.stringify(msg)
  for (const ws of wss.clients) {
    try { ws.send(data) } catch {}
  }
}
