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
// @ts-ignore
import DHT from 'hyperdht'
import b4a from 'b4a'

import { Room, parseLink, createLink } from './room.js'
import { deriveDmEncryptionKey, encryptFriendMessage, decryptFriendMessage, friendAcceptSigData, HEX_KEY_RE } from './friend-protocol.js'

const require = createRequire(import.meta.url)
const Protomux = require('protomux')
const c = require('compact-encoding')
const crypto = require('hypercore-crypto')
const sodium = require('sodium-universal')

const ROOM_SYNC_PROTOCOL = 'quibble-room-sync'
const ROOM_SYNC_ID = b4a.from('room-writer-sync-v1')
const FRIEND_PROTOCOL = 'quibble-friend'
const FRIEND_PROTOCOL_ID = b4a.from('friend-v1')

const CALL_SIGNAL_PROTOCOL = 'quibble-rtc-signal'
const CALL_SIGNAL_ID = b4a.from('rtc-signal-v1')

/** Builds the canonical byte string signed when announcing a local writer key to peers. */
function _writerSyncSigData (roomKey: string, writerKey: string, identityKey: string): Buffer {
  return b4a.from(`room-local-writer|${roomKey}|${writerKey}|${identityKey}`)
}

export class Quibble extends EventEmitter {
  identity: Identity
  store: InstanceType<typeof Corestore>
  swarm: InstanceType<typeof Hyperswarm>
  rooms: Map<string, Room>
  _peersByKey: Map<string, Set<unknown>>
  _sockets: Set<unknown>
  _writerSyncBySocket: Map<unknown, { messages: { send(buf: Buffer): void }[]; open(): void; close(): void }>
  _writerGrantCache: Map<string, Set<string>>
  _dmRoomFriends: Map<string, string>
  _friendChannelsBySocket: Map<unknown, { messages: { send(buf: Buffer): void }[]; open(): void; close(): void }>
  _pendingFriendMessages: Map<string, Buffer[]>
  _lastFriendMsgTimestamps: Map<string, number>
  _inboxTopicToIdentity: Map<string, string>
  _socketToFriendIdentity: Map<unknown, string>
  _callSignalChannelsBySocket: Map<unknown, { messages: { send(buf: Buffer): void }[]; open(): void; close(): void }>

  constructor (opts: QuibbleOpts) {
    super()
    this.identity = opts.identity
    this.store = new Corestore(opts.storage)
    const swarmOpts = opts.swarmOpts || {}
    if (!swarmOpts.dht && process.env.QUIBBLE_DHT_BOOTSTRAP) {
      try {
        const bootstrap = JSON.parse(process.env.QUIBBLE_DHT_BOOTSTRAP)
        swarmOpts.dht = new DHT({ bootstrap })
      } catch (err) {
        console.error('Failed to parse QUIBBLE_DHT_BOOTSTRAP:', err)
      }
    }
    this.swarm = new Hyperswarm({ ...swarmOpts, keyPair: { publicKey: this.identity.publicKey, secretKey: this.identity.secretKey! } })
    this.rooms = new Map()
    this._peersByKey = new Map()
    this._sockets = new Set()
    this._writerSyncBySocket = new Map()
    this._writerGrantCache = new Map()
    this._dmRoomFriends = new Map()
    this._friendChannelsBySocket = new Map()
    this._pendingFriendMessages = new Map()
    this._lastFriendMsgTimestamps = new Map()
    this._inboxTopicToIdentity = new Map()
    this._socketToFriendIdentity = new Map()
    this._callSignalChannelsBySocket = new Map()

    // Announce on own inbox topic so peers can send us friend requests
    this.swarm.join(crypto.discoveryKey(this.identity.publicKey), { server: true, client: false })

    // Replicate Corestore over every Hyperswarm connection
    this.swarm.on('connection', (socket, info) => {
      this.store.replicate(socket)
      const pkHex = b4a.toString(info.publicKey, 'hex')
      this._sockets.add(socket)
      if (!this._peersByKey.has(pkHex)) this._peersByKey.set(pkHex, new Set())
      this._peersByKey.get(pkHex)!.add(socket)

      // Tag socket with the friend identity if this connection is to a known inbox topic
      for (const topic of ((info as any).topics || [])) {
        const topicHex = b4a.toString(topic, 'hex')
        const identityKey = this._inboxTopicToIdentity.get(topicHex)
        if (identityKey) {
          this._socketToFriendIdentity.set(socket, identityKey)
          break
        }
      }

      this._attachWriterSync(socket)
      this._attachFriendProtocol(socket)
      this._attachCallSignalProtocol(socket)
      this._announceAllRoomsToSocket(socket)
      socket.on('close', () => {
        const s = this._peersByKey.get(pkHex)
        if (s) { s.delete(socket); if (s.size === 0) this._peersByKey.delete(pkHex) }
        this._sockets.delete(socket)
        this._socketToFriendIdentity.delete(socket)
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
        const signalChannel = this._callSignalChannelsBySocket.get(socket)
        if (signalChannel) {
          try { signalChannel.close() } catch {}
          this._callSignalChannelsBySocket.delete(socket)
        }
      })
      this.emit('connection', socket, info)
    })
  }

  /** Waits for the underlying Corestore to be ready. Must be called before using the instance. */
  async ready () {
    await this.store.ready()
    return this
  }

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

  /** Opens a Protomux channel on the socket for writer-key negotiation (room write-access sync). */
  _attachWriterSync (socket: unknown) {
    if (this._writerSyncBySocket.has(socket)) return

    const mux = Protomux.from(socket)
    const channel = mux.createChannel({
      protocol: ROOM_SYNC_PROTOCOL,
      id: ROOM_SYNC_ID,
      messages: [
        {
          encoding: c.buffer,
          onmessage: (buf: Buffer) => this._onWriterSyncMessage(buf)
        }
      ]
    })

    channel.open()
    this._writerSyncBySocket.set(socket, channel)
  }

  /** Opens a Protomux channel on the socket for friend request/accept messages, and flushes any buffered outgoing messages. */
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

    // Flush all pending friend messages to every new peer - encryption handles access control
    for (const pending of this._pendingFriendMessages.values()) {
      for (const buf of pending) {
        try { channel.messages[0].send(buf) } catch {}
      }
    }
  }

  /** Opens a Protomux channel on the socket for ephemeral WebRTC signaling frames (never stored in Autobase). */
  _attachCallSignalProtocol (socket: unknown) {
    if (this._callSignalChannelsBySocket.has(socket)) {
      return
    }

    const mux = Protomux.from(socket)
    const channel = mux.createChannel({
      protocol: CALL_SIGNAL_PROTOCOL,
      id: CALL_SIGNAL_ID,
      messages: [
        {
          encoding: c.buffer,
          onmessage: (buf: Buffer) => {
            try { this.emit('call-signal', JSON.parse(buf.toString())) } catch {}
          }
        }
      ]
    })

    channel.open()
    this._callSignalChannelsBySocket.set(socket, channel)
  }

  /** Send a WebRTC signaling payload directly to a peer over the Protomux channel (bypasses Autobase). */
  sendCallSignal (targetPeerKey: string, payload: Record<string, unknown>): void {
    const sockets = this._peersByKey.get(targetPeerKey)
    if (!sockets || sockets.size === 0) return
    const buf = b4a.from(JSON.stringify(payload))
    for (const socket of sockets) {
      const channel = this._callSignalChannelsBySocket.get(socket)
      if (channel) { try { channel.messages[0].send(buf) } catch {} }
    }
  }

  /** Handles an incoming friend protocol message - decrypts, validates, verifies signature on accepts, then emits 'friend-message'. */
  _onFriendMessage (buf: Buffer) {
    const ownKey = b4a.toString(this.identity.publicKey, 'hex')
    const msg = decryptFriendMessage(buf, this.identity.secretKey, ownKey)
    if (!msg) return

    if (msg.targetKey !== ownKey) return
    if (msg.type !== 'friend-request' && msg.type !== 'friend-accept' && msg.type !== 'friend-decline' && msg.type !== 'friend-profile-update' && msg.type !== 'friend-removed' && msg.type !== 'friend-ack' && msg.type !== 'friend-cancel') return
    const fromKey = String(msg.fromKey || '')
    if (!HEX_KEY_RE.test(fromKey)) return

    // Replay guard: drop anything at or below the sender's high-water mark.
    // Only the authenticated sender can advance their own mark (crypto_box),
    // so third parties can't abuse it. Also dedups outbox re-flushes.
    const timestamp = Number(msg.timestamp) || 0
    const lastSeen = this._lastFriendMsgTimestamps.get(fromKey) || 0
    if (timestamp <= lastSeen) {
      // A re-flushed accept means our ack was lost — re-ack so the accepter
      // isn't stranded re-sending forever.
      if (msg.type === 'friend-accept') this.sendFriendAck(fromKey)
      return
    }
    this._lastFriendMsgTimestamps.set(fromKey, timestamp)
    this.emit('friend-timestamps-changed', this._lastFriendMsgTimestamps)

    // friend-ack acknowledges that the requester received our accept, so we can
    // drop the buffered accept. decline/removed are terminal and clear likewise.
    if (msg.type === 'friend-decline' || msg.type === 'friend-removed' || msg.type === 'friend-ack') {
      this._pendingFriendMessages.delete(fromKey)
      this.emit('friend-pending-changed', this._pendingFriendMessages)
      if (msg.type !== 'friend-ack') this.emit('friend-message', msg)
      return
    }

    if (msg.type === 'friend-accept') {
      // Authentication only — authorization (did we actually send them a
      // request?) is the domain's job: the friends store `accepted()`
      // transition refuses anything that isn't pending-out.
      const signature = String(msg.signature || '')
      if (!signature) return
      try {
        const sigData = friendAcceptSigData(
          fromKey,
          String(msg.targetKey),
          msg.dmRoomLink ? String(msg.dmRoomLink) : null,
          msg.dmKey ? String(msg.dmKey) : null,
          Number(msg.timestamp)
        )
        const ok = sodium.crypto_sign_verify_detached(
          b4a.from(signature, 'hex'),
          sigData,
          b4a.from(fromKey, 'hex')
        )
        if (!ok) return
      } catch { return }

      this._pendingFriendMessages.delete(fromKey)
      this.emit('friend-pending-changed', this._pendingFriendMessages)

      // Derive the DM room key via ECDH on the dedicated DM keypairs - the
      // shared secret itself is never transmitted, only each side's DM public key
      const derivedEncKey = (msg.dmRoomLink && msg.dmKey)
        ? deriveDmEncryptionKey(this.identity.dmSecretKey, String(msg.dmKey))
        : null
      this.emit('friend-message', { ...msg, _derivedEncKey: derivedEncKey ? b4a.toString(derivedEncKey, 'hex') : null })
      return
    }

    this.emit('friend-message', msg)
  }

  /**
   * Encrypt and deliver a friend protocol message to a specific identity.
   *
   * Routing strategy:
   *   1. Register discoveryKey(target) → targetIdentityKey so the connection
   *      handler can tag the right socket when the peer connects.
   *   2. Send immediately to any already-connected socket identified as the target.
   *   3. Join the target's inbox topic on the swarm so we discover them if offline.
   *   4. Buffer the encrypted message so it is replayed when the target connects.
   *
   * The payload is encrypted with encryptFriendMessage before any of the above,
   * so even if routing fails and the message reaches the wrong peer it is unreadable.
   */
  sendFriendMessage (targetKeyHex: string, payload: Record<string, unknown>) {
    const senderPublicKeyHex = b4a.toString(this.identity.publicKey, 'hex')
    const buf = encryptFriendMessage(payload, this.identity.secretKey, senderPublicKeyHex, targetKeyHex)

    // Register the inbox topic so incoming connections can be tagged
    const targetPk = b4a.from(targetKeyHex, 'hex')
    const topicHex = b4a.toString(crypto.discoveryKey(targetPk), 'hex')
    this._inboxTopicToIdentity.set(topicHex, targetKeyHex)

    // Broadcast to all peers with a friend channel open - crypto_box ensures only
    // the intended recipient can decrypt; everyone else gets a failed open and drops it
    for (const channel of this._friendChannelsBySocket.values()) {
      try { channel.messages[0].send(buf) } catch {}
    }

    this.swarm.join(crypto.discoveryKey(targetPk), { server: false, client: true })

    if (!this._pendingFriendMessages.has(targetKeyHex)) {
      this._pendingFriendMessages.set(targetKeyHex, [])
    }
    this._pendingFriendMessages.get(targetKeyHex)!.push(buf)
    this.emit('friend-pending-changed', this._pendingFriendMessages)
  }

  /** Sends a friend request to the target identity. */
  sendFriendRequest (targetKeyHex: string, fromName: string, fromAvatar?: string | null) {
    this.sendFriendMessage(targetKeyHex, {
      type: 'friend-request',
      fromKey: b4a.toString(this.identity.publicKey, 'hex'),
      fromName: String(fromName || ''),
      fromAvatar: fromAvatar ? String(fromAvatar) : null,
      targetKey: targetKeyHex,
      dmKey: b4a.toString(this.identity.dmPublicKey, 'hex'),
      timestamp: Date.now()
    })
  }

  /** Restores the replay-guard timestamp map on startup. */
  restoreFriendMessageTimestamps (data: Map<string, number>) {
    for (const [key, ts] of data) {
      if (HEX_KEY_RE.test(String(key || '')) && typeof ts === 'number') {
        this._lastFriendMsgTimestamps.set(String(key), ts)
      }
    }
  }

  /** Drops all buffered undelivered messages to a peer (used when cancelling a request). */
  clearPendingFriendMessages (targetKeyHex: string) {
    if (!this._pendingFriendMessages.delete(targetKeyHex)) return
    this.emit('friend-pending-changed', this._pendingFriendMessages)
  }

  /**
   * Tells a peer we cancelled our friend request so their pending-in entry
   * clears too. Buffered like a request so it lands even if they are offline.
   */
  sendFriendCancel (targetKeyHex: string) {
    this.sendFriendMessage(targetKeyHex, {
      type: 'friend-cancel',
      fromKey: b4a.toString(this.identity.publicKey, 'hex'),
      targetKey: targetKeyHex,
      timestamp: Date.now()
    })
  }

  /** Sends a profile update to an existing friend so name/avatar changes propagate after handshake. */
  sendFriendProfileUpdate (targetKeyHex: string, fromName: string, fromAvatar?: string | null) {
    this.sendFriendMessage(targetKeyHex, {
      type: 'friend-profile-update',
      fromKey: b4a.toString(this.identity.publicKey, 'hex'),
      fromName: String(fromName || ''),
      fromAvatar: fromAvatar ? String(fromAvatar) : null,
      targetKey: targetKeyHex,
      timestamp: Date.now()
    })
  }



  /** Associates a DM room with a friend's identity key so writer grants are restricted to that friend only. */
  registerDmRoom (roomKeyHex: string, friendIdentityKeyHex: string) {
    this._dmRoomFriends.set(roomKeyHex.toLowerCase(), friendIdentityKeyHex.toLowerCase())
  }

  /** Restores persisted pending friend messages on startup and re-joins swarm topics for each target. */
  restorePendingFriendMessages (data: Map<string, Buffer[]>) {
    for (const [targetKeyHex, bufs] of data) {
      if (!bufs.length) continue
      this._pendingFriendMessages.set(targetKeyHex, bufs)
      const targetPk = b4a.from(targetKeyHex, 'hex')
      const topicHex = b4a.toString(crypto.discoveryKey(targetPk), 'hex')
      this._inboxTopicToIdentity.set(topicHex, targetKeyHex)
      this.swarm.join(crypto.discoveryKey(targetPk), { server: false, client: true })
    }
  }

  /** Sends a decline to the original requester — fire-and-forget, not buffered. */
  sendFriendDecline (targetKeyHex: string) {
    const fromKey = b4a.toString(this.identity.publicKey, 'hex')
    const buf = encryptFriendMessage(
      { type: 'friend-decline', fromKey, targetKey: targetKeyHex, timestamp: Date.now() },
      this.identity.secretKey, fromKey, targetKeyHex
    )
    for (const channel of this._friendChannelsBySocket.values()) {
      try { channel.messages[0].send(buf) } catch {}
    }
  }

  /**
   * Notifies a peer that we removed them as a friend, so their client can drop
   * the friendship too. Buffered like a request so it lands even if they are
   * offline now. The shared DM room is untouched — only the relationship syncs.
   */
  sendFriendRemoved (targetKeyHex: string) {
    this.sendFriendMessage(targetKeyHex, {
      type: 'friend-removed',
      fromKey: b4a.toString(this.identity.publicKey, 'hex'),
      targetKey: targetKeyHex,
      timestamp: Date.now()
    })
  }

  /**
   * Acknowledges a received friend-accept so the accepter can drop its buffered
   * accept from the pending queue. Fire-and-forget (not buffered): we only send
   * this on receiving an accept, so a friend channel is already open. If it ever
   * races, the accepter re-flushes its accept on the next connect and we re-ack —
   * self-healing, and it avoids the ack itself accumulating in our own queue.
   */
  sendFriendAck (targetKeyHex: string) {
    const fromKey = b4a.toString(this.identity.publicKey, 'hex')
    const buf = encryptFriendMessage(
      { type: 'friend-ack', fromKey, targetKey: targetKeyHex },
      this.identity.secretKey, fromKey, targetKeyHex
    )
    for (const channel of this._friendChannelsBySocket.values()) {
      try { channel.messages[0].send(buf) } catch {}
    }
  }

  /** Clears any pending outgoing friend request, signs the accept payload, and delivers it to the target. */
  sendFriendAccept (targetKeyHex: string, fromName: string, dmRoomLink?: string, fromAvatar?: string | null) {
    this._pendingFriendMessages.delete(targetKeyHex)
    this.emit('friend-pending-changed', this._pendingFriendMessages)
    const fromKey = b4a.toString(this.identity.publicKey, 'hex')
    const dmKey = b4a.toString(this.identity.dmPublicKey, 'hex')
    const timestamp = Date.now()
    const sigData = friendAcceptSigData(fromKey, targetKeyHex, dmRoomLink ?? null, dmKey, timestamp)
    const sig = b4a.allocUnsafe(sodium.crypto_sign_BYTES)
    sodium.crypto_sign_detached(sig, sigData, this.identity.secretKey)
    this.sendFriendMessage(targetKeyHex, {
      type: 'friend-accept',
      fromKey,
      fromName: String(fromName || ''),
      fromAvatar: fromAvatar ? String(fromAvatar) : null,
      targetKey: targetKeyHex,
      dmRoomLink: dmRoomLink || null,
      dmKey,
      timestamp,
      signature: b4a.toString(sig, 'hex')
    })
  }

  /** Announces all known rooms' writer keys to a single newly-connected socket. */
  _announceAllRoomsToSocket (socket: unknown) {
    for (const room of this.rooms.values()) {
      this._announceRoomToSocket(room, socket)
    }
  }

  /** Announces a room's writer key to all currently-connected peers. */
  _announceRoomToPeers (room: Room) {
    for (const socket of this._sockets) {
      this._announceRoomToSocket(room, socket)
    }
  }

  /** Sends a signed writer-key announcement for one room to one socket. */
  _announceRoomToSocket (room: Room, socket: unknown) {
    const channel = this._writerSyncBySocket.get(socket)
    if (!channel || !room?.key || !room?.base?.local?.key) return

    const roomKey = b4a.toString(room.key, 'hex')
    const writerKey = b4a.toString(room.base.local.key, 'hex')
    const identityKey = b4a.toString(this.identity.publicKey, 'hex')
    const sigData = _writerSyncSigData(roomKey, writerKey, identityKey)
    const sig = b4a.allocUnsafe(sodium.crypto_sign_BYTES)
    sodium.crypto_sign_detached(sig, sigData, this.identity.secretKey)

    try {
      channel.messages[0].send(b4a.from(JSON.stringify({
        type: 'room-local-writer',
        roomKey,
        writerKey,
        identityKey,
        signature: b4a.toString(sig, 'hex')
      })))
    } catch {}
  }

  /** Handles an incoming writer-sync message - verifies the signature and grants write access if the peer is authorized. */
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

    // All rooms: verify the sender controls the identity key they are claiming.
    // DM rooms additionally restrict grants to the one allowlisted friend.
    const identityKey = String(payload.identityKey || '').trim().toLowerCase()
    const signature = String(payload.signature || '')
    if (!HEX_KEY_RE.test(identityKey) || !signature) return

    try {
      const sigData = _writerSyncSigData(roomKey, writerKey, identityKey)
      const ok = sodium.crypto_sign_verify_detached(
        b4a.from(signature, 'hex'),
        sigData,
        b4a.from(identityKey, 'hex')
      )
      if (!ok) return
    } catch { return }

    const allowedFriend = this._dmRoomFriends.get(roomKey)
    if (allowedFriend !== undefined && identityKey !== allowedFriend) return

    if (!this._writerGrantCache.has(roomKey)) this._writerGrantCache.set(roomKey, new Set())
    const granted = this._writerGrantCache.get(roomKey)!
    if (granted.has(writerKey)) return

    this._grantWriter(room, roomKey, writerKey, granted)
  }

  /** Adds a peer's core as a writer to the Autobase and records it in the grant cache to avoid redundant calls. */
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

  /** Closes all Protomux channels, rooms, the swarm, and the store. Safe to call multiple times. */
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
    this._lastFriendMsgTimestamps.clear()
    this._inboxTopicToIdentity.clear()
    this._socketToFriendIdentity.clear()
    this._sockets.clear()
    this._writerGrantCache.clear()
    this._dmRoomFriends.clear()

    for (const room of this.rooms.values()) {
      await room.close()
    }
    this.rooms.clear()
    await this.swarm.destroy()
    await this.store.close()
    this.emit('destroy')
  }
}
