/**
 * Quibble – core P2P node.
 *
 * Wires together:
 *   • Corestore  – persistence & replication of all Hypercores
 *   • Hyperswarm – peer discovery  (topics = room discoveryKeys)
 *   • Room       – Autobase-backed multi-writer rooms
 *   • Voice      – Protomux real-time audio channels
 *
 * A single Quibble instance manages one identity and multiple rooms.
 */

import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import Corestore from 'corestore'
import Hyperswarm from 'hyperswarm'
import b4a from 'b4a'

import { Room, parseLink, createLink } from './room.js'

const require = createRequire(import.meta.url)
const Protomux = require('protomux')
const c = require('compact-encoding')
const crypto = require('hypercore-crypto')

const ROOM_SYNC_PROTOCOL = 'quibble-room-sync'
const ROOM_SYNC_ID = b4a.from('room-writer-sync-v1')
const FRIEND_PROTOCOL = 'quibble-friend'
const FRIEND_PROTOCOL_ID = b4a.from('friend-v1')
const HEX_KEY_RE = /^[a-f0-9]{64}$/i

export class Quibble extends EventEmitter {
  identity: Identity
  store: InstanceType<typeof Corestore>
  swarm: InstanceType<typeof Hyperswarm>
  rooms: Map<string, Room>
  _peersByKey: Map<string, Set<unknown>>
  _sockets: Set<unknown>
  _writerSyncBySocket: Map<unknown, { messages: { send(buf: Buffer): void }[]; open(): void; close(): void }>
  _writerGrantCache: Map<string, Set<string>>
  _friendChannelsBySocket: Map<unknown, { messages: { send(buf: Buffer): void }[]; open(): void; close(): void }>
  _pendingFriendMessages: Map<string, Buffer[]>

  constructor (opts: QuibbleOpts) {
    super()
    this.identity = opts.identity
    this.store = new Corestore(opts.storage)
    this.swarm = new Hyperswarm(opts.swarmOpts)
    this.rooms = new Map()
    this._peersByKey = new Map()
    this._sockets = new Set()
    this._writerSyncBySocket = new Map()
    this._writerGrantCache = new Map()
    this._friendChannelsBySocket = new Map()
    this._pendingFriendMessages = new Map()

    // Announce on own inbox topic so peers can send us friend requests
    this.swarm.join(crypto.discoveryKey(this.identity.publicKey), { server: true, client: false })

    // Replicate Corestore over every Hyperswarm connection
    this.swarm.on('connection', (socket, info) => {
      this.store.replicate(socket)
      const pkHex = b4a.toString(info.publicKey, 'hex')
      this._sockets.add(socket)
      if (!this._peersByKey.has(pkHex)) this._peersByKey.set(pkHex, new Set())
      this._peersByKey.get(pkHex)!.add(socket)
      this._attachWriterSync(socket)
      this._attachFriendProtocol(socket)
      this._announceAllRoomsToSocket(socket)
      socket.on('close', () => {
        const s = this._peersByKey.get(pkHex)
        if (s) { s.delete(socket); if (s.size === 0) this._peersByKey.delete(pkHex) }
        this._sockets.delete(socket)
        const writerChannel = this._writerSyncBySocket.get(socket)
        if (writerChannel) {
          try { writerChannel.close() } catch {}
          this._writerSyncBySocket.delete(socket)
        }
        const friendChannel = this._friendChannelsBySocket.get(socket)
        if (friendChannel) {
          try { friendChannel.close() } catch {}
          this._friendChannelsBySocket.delete(socket)
        }
      })
      this.emit('connection', socket, info)
    })
  }

  async ready () {
    await this.store.ready()
    return this
  }

  // ─── Room management ───

  /**
   * Create a brand-new room (we are the first member + indexer).
   * @returns {Promise<Room>}
   */
  async createRoom (opts: { namespace?: string; encryptionKey?: Buffer | null } = {}) {
    const namespace = opts.namespace || `room-${Date.now()}-${Math.random().toString(16).slice(2)}`
    const room = new Room(this.store, {
      key: null,
      identity: this.identity,
      encryptionKey: opts.encryptionKey || null,
      namespace
    })
    await room.ready()

    const keyHex = b4a.toString(room.key!, 'hex')
    this.rooms.set(keyHex, room)

    // Join Hyperswarm with the room's discovery key so peers can find us
    this.swarm.join(room.discoveryKey!, { server: true, client: true })
    this._announceRoomToPeers(room)

    this.emit('room', room)
    return room
  }

  /**
  * Join an existing room by key buffer or pear://quibble/... link.
   * @param {Buffer|string} keyOrLink
   * @returns {Promise<Room>}
   */
  async joinRoom (keyOrLink: Buffer | string, opts: { namespace?: string; encryptionKey?: Buffer | null } = {}) {
    let key
    if (typeof keyOrLink === 'string' && keyOrLink.startsWith('pear://quibble/')) {
      key = parseLink(keyOrLink)
    } else if (typeof keyOrLink === 'string') {
      key = b4a.from(keyOrLink, 'hex')
    } else {
      key = keyOrLink
    }

    const keyHex = b4a.toString(key, 'hex')
    if (this.rooms.has(keyHex)) return this.rooms.get(keyHex)

    const room = new Room(this.store, {
      key,
      identity: this.identity,
      encryptionKey: opts.encryptionKey || null,
      namespace: opts.namespace || `room-${keyHex}`
    })
    await room.ready()

    this.rooms.set(keyHex, room)
    this.swarm.join(room.discoveryKey!, { server: true, client: true })
    this._announceRoomToPeers(room)

    this.emit('room', room)
    return room
  }

  /**
   * Leave a room and stop replicating it.
   */
  async leaveRoom (keyOrLink: Buffer | string) {
    let keyHex
    if (typeof keyOrLink === 'string' && keyOrLink.startsWith('pear://quibble/')) {
      keyHex = b4a.toString(parseLink(keyOrLink), 'hex')
    } else if (typeof keyOrLink === 'string') {
      keyHex = keyOrLink
    } else {
      keyHex = b4a.toString(keyOrLink, 'hex')
    }

    const room = this.rooms.get(keyHex)
    if (!room) return
    this.rooms.delete(keyHex)
    this._writerGrantCache.delete(keyHex)
    await this.swarm.leave(room.discoveryKey!)
    await room.close()
  }

  _attachWriterSync (socket: unknown) {
    if (this._writerSyncBySocket.has(socket)) return

    const mux = Protomux.from(socket)
    const channel = mux.createChannel({
      protocol: ROOM_SYNC_PROTOCOL,
      id: ROOM_SYNC_ID,
      messages: [
        {
          encoding: c.buffer,
          onmessage: (buf: Buffer) => {
            this._onWriterSyncMessage(buf)
          }
        }
      ]
    })

    channel.open()
    this._writerSyncBySocket.set(socket, channel)
  }

  _attachFriendProtocol (socket: unknown) {
    if (this._friendChannelsBySocket.has(socket)) return

    const mux = Protomux.from(socket)
    const channel = mux.createChannel({
      protocol: FRIEND_PROTOCOL,
      id: FRIEND_PROTOCOL_ID,
      messages: [
        {
          encoding: c.buffer,
          onmessage: (buf: Buffer) => this._onFriendMessage(buf)
        }
      ]
    })

    channel.open()
    this._friendChannelsBySocket.set(socket, channel)

    // Flush any pending messages to this new peer
    for (const messages of this._pendingFriendMessages.values()) {
      for (const buf of messages) {
        try { channel.messages[0].send(buf) } catch {}
      }
    }
  }

  _onFriendMessage (buf: Buffer) {
    let msg: Record<string, unknown>
    try { msg = JSON.parse(b4a.toString(buf)) } catch { return }

    const ownKey = b4a.toString(this.identity.publicKey, 'hex')
    if (msg.targetKey !== ownKey) return
    if (msg.type !== 'friend-request' && msg.type !== 'friend-accept') return
    if (!HEX_KEY_RE.test(String(msg.fromKey || ''))) return

    if (msg.type === 'friend-accept') this._pendingFriendMessages.delete(String(msg.fromKey))

    this.emit('friend-message', msg)
  }

  sendFriendMessage (targetKeyHex: string, payload: Record<string, unknown>) {
    const buf = b4a.from(JSON.stringify(payload))

    for (const channel of this._friendChannelsBySocket.values()) {
      try { channel.messages[0].send(buf) } catch {}
    }

    this.swarm.join(crypto.discoveryKey(b4a.from(targetKeyHex, 'hex')), { server: false, client: true })

    if (!this._pendingFriendMessages.has(targetKeyHex)) {
      this._pendingFriendMessages.set(targetKeyHex, [])
    }
    this._pendingFriendMessages.get(targetKeyHex)!.push(buf)
  }

  sendFriendRequest (targetKeyHex: string, fromName: string) {
    this.sendFriendMessage(targetKeyHex, {
      type: 'friend-request',
      fromKey: b4a.toString(this.identity.publicKey, 'hex'),
      fromName: String(fromName || ''),
      targetKey: targetKeyHex,
      timestamp: Date.now()
    })
  }

  sendFriendAccept (targetKeyHex: string, fromName: string) {
    this._pendingFriendMessages.delete(targetKeyHex)
    this.sendFriendMessage(targetKeyHex, {
      type: 'friend-accept',
      fromKey: b4a.toString(this.identity.publicKey, 'hex'),
      fromName: String(fromName || ''),
      targetKey: targetKeyHex,
      timestamp: Date.now()
    })
  }

  _announceAllRoomsToSocket (socket: unknown) {
    for (const room of this.rooms.values()) {
      this._announceRoomToSocket(room, socket)
    }
  }

  _announceRoomToPeers (room: Room) {
    for (const socket of this._sockets) {
      this._announceRoomToSocket(room, socket)
    }
  }

  _announceRoomToSocket (room: Room, socket: unknown) {
    const channel = this._writerSyncBySocket.get(socket)
    if (!channel || !room?.key || !room?.base?.local?.key) return

    const payload = {
      type: 'room-local-writer',
      roomKey: b4a.toString(room.key, 'hex'),
      writerKey: b4a.toString(room.base.local.key, 'hex')
    }

    try {
      channel.messages[0].send(b4a.from(JSON.stringify(payload)))
    } catch {}
  }

  _onWriterSyncMessage (buf: Buffer) {
    let payload = null
    try {
      payload = JSON.parse(b4a.toString(buf))
    } catch {
      return
    }

    if (payload?.type !== 'room-local-writer') return

    const roomKey = String(payload.roomKey || '').trim().toLowerCase()
    const writerKey = String(payload.writerKey || '').trim().toLowerCase()
    if (!HEX_KEY_RE.test(roomKey) || !HEX_KEY_RE.test(writerKey)) return

    const room = this.rooms.get(roomKey)
    if (!room || !room.writable || !room.base?.local?.key) return

    const localWriterKey = b4a.toString(room.base.local.key, 'hex')
    if (writerKey === localWriterKey) return

    if (!this._writerGrantCache.has(roomKey)) this._writerGrantCache.set(roomKey, new Set())
    const granted = this._writerGrantCache.get(roomKey)!
    if (granted.has(writerKey)) return

    this._grantWriter(room, roomKey, writerKey, granted)
  }

  async _grantWriter (room: Room, roomKey: string, writerKey: string, granted: Set<string>) {
    try {
      await room.addWriter(b4a.from(writerKey, 'hex'))
      granted.add(writerKey)
      this.emit('writer-granted', { roomKey, writerKey })
    } catch {}
  }

  // ─── Utilities ───

  /** All active swarm connections */
  get connections () {
    return this.swarm.connections
  }

  /** Render a room key as a pear://quibble/... link */
  link (room: Room) {
    return createLink(room.key!)
  }

  // ─── Shutdown ───

  async destroy () {
    for (const channel of this._writerSyncBySocket.values()) {
      try { channel.close() } catch {}
    }
    this._writerSyncBySocket.clear()
    for (const channel of this._friendChannelsBySocket.values()) {
      try { channel.close() } catch {}
    }
    this._friendChannelsBySocket.clear()
    this._pendingFriendMessages.clear()
    this._sockets.clear()
    this._writerGrantCache.clear()

    for (const room of this.rooms.values()) {
      await room.close()
    }
    this.rooms.clear()
    await this.swarm.destroy()
    await this.store.close()
    this.emit('destroy')
  }
}
