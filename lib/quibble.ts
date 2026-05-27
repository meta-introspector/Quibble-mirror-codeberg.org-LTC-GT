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
const sodium = require('sodium-universal')

const ROOM_SYNC_PROTOCOL = 'quibble-room-sync'
const ROOM_SYNC_ID = b4a.from('room-writer-sync-v1')
const FRIEND_PROTOCOL = 'quibble-friend'
const FRIEND_PROTOCOL_ID = b4a.from('friend-v1')
const HEX_KEY_RE = /^[a-f0-9]{64}$/i

function _friendAcceptSigData (fromKey: string, targetKey: string, dmRoomLink: string | null, timestamp: number): Buffer {
  return b4a.from(`friend-accept|${fromKey}|${targetKey}|${dmRoomLink ?? ''}|${timestamp}`)
}

/**
 * Derive a shared DM encryption key via X25519 ECDH.
 * Both parties compute DH(myX25519Secret, theirX25519Public) independently and
 * arrive at the same result — no key material is ever transmitted over the wire.
 */
export function deriveDmEncryptionKey (mySecretKey: Buffer, theirPublicKeyHex: string): Buffer {
  const theirPk = b4a.from(theirPublicKeyHex, 'hex')

  const myX25519Sk = b4a.allocUnsafe(sodium.crypto_box_SECRETKEYBYTES)
  sodium.crypto_sign_ed25519_sk_to_curve25519(myX25519Sk, mySecretKey)

  const theirX25519Pk = b4a.allocUnsafe(sodium.crypto_box_PUBLICKEYBYTES)
  sodium.crypto_sign_ed25519_pk_to_curve25519(theirX25519Pk, theirPk)

  const shared = b4a.allocUnsafe(sodium.crypto_scalarmult_BYTES)
  sodium.crypto_scalarmult(shared, myX25519Sk, theirX25519Pk)

  const key = b4a.allocUnsafe(sodium.crypto_secretbox_KEYBYTES)
  sodium.crypto_generichash(key, b4a.concat([b4a.from('quibble-dm-v1'), shared]))
  return key
}

function _writerSyncSigData (roomKey: string, writerKey: string, identityKey: string): Buffer {
  return b4a.from(`room-local-writer|${roomKey}|${writerKey}|${identityKey}`)
}

/**
 * Encrypt a friend protocol message so only the intended recipient can read it.
 *
 * Converts both parties' Ed25519 identity keys to X25519, then seals the payload
 * with crypto_box_easy (X25519 key agreement + XSalsa20-Poly1305 AEAD).
 * A random 24-byte nonce is generated per message.
 *
 * Wire format: { enc, from, to, nonce, box }
 *   - enc:   algorithm tag, always "crypto_box"
 *   - from:  sender's identity public key (hex) — needed by receiver to open the box
 *   - to:    target's identity public key (hex) — used for fast rejection before decrypt
 *   - nonce: random 24 bytes (hex) — safe to transmit publicly
 *   - box:   ciphertext + 16-byte MAC (hex)
 *
 * Only the holder of targetSecretKey can decrypt this message.
 */
function _encryptFriendMessage (
  payload: Record<string, unknown>,
  senderSecretKey: Buffer,
  senderPublicKeyHex: string,
  targetPublicKeyHex: string
): Buffer {
  const plaintext = b4a.from(JSON.stringify(payload))

  const senderX25519Sk = b4a.allocUnsafe(sodium.crypto_box_SECRETKEYBYTES)
  sodium.crypto_sign_ed25519_sk_to_curve25519(senderX25519Sk, senderSecretKey)

  const targetX25519Pk = b4a.allocUnsafe(sodium.crypto_box_PUBLICKEYBYTES)
  sodium.crypto_sign_ed25519_pk_to_curve25519(targetX25519Pk, b4a.from(targetPublicKeyHex, 'hex'))

  const nonce = b4a.allocUnsafe(sodium.crypto_box_NONCEBYTES)
  sodium.randombytes_buf(nonce)

  const ciphertext = b4a.allocUnsafe(plaintext.length + sodium.crypto_box_MACBYTES)
  sodium.crypto_box_easy(ciphertext, plaintext, nonce, targetX25519Pk, senderX25519Sk)

  return b4a.from(JSON.stringify({
    enc: 'crypto_box',
    from: senderPublicKeyHex,
    to: targetPublicKeyHex,
    nonce: b4a.toString(nonce, 'hex'),
    box: b4a.toString(ciphertext, 'hex')
  }))
}

/**
 * Decrypt an incoming friend protocol message.
 *
 * Fast-rejects without decrypting if:
 *   - the envelope is not in crypto_box format
 *   - the "to" field does not match our own identity key
 *   - the "from" field is not a valid 64-char hex key
 *
 * If the box cannot be opened (wrong key, tampered ciphertext, bad nonce)
 * returns null so the caller can silently discard the message.
 *
 * Returns the decrypted payload as a plain object on success.
 */
function _decryptFriendMessage (
  buf: Buffer,
  receiverSecretKey: Buffer,
  receiverPublicKeyHex: string
): Record<string, unknown> | null {
  let envelope: Record<string, unknown>
  try { envelope = JSON.parse(b4a.toString(buf)) } catch { return null }

  if (envelope.enc !== 'crypto_box') return null
  if (String(envelope.to || '') !== receiverPublicKeyHex) return null
  if (!HEX_KEY_RE.test(String(envelope.from || ''))) return null

  try {
    const senderX25519Pk = b4a.allocUnsafe(sodium.crypto_box_PUBLICKEYBYTES)
    sodium.crypto_sign_ed25519_pk_to_curve25519(senderX25519Pk, b4a.from(String(envelope.from), 'hex'))

    const receiverX25519Sk = b4a.allocUnsafe(sodium.crypto_box_SECRETKEYBYTES)
    sodium.crypto_sign_ed25519_sk_to_curve25519(receiverX25519Sk, receiverSecretKey)

    const nonce = b4a.from(String(envelope.nonce || ''), 'hex')
    const ciphertext = b4a.from(String(envelope.box || ''), 'hex')
    if (ciphertext.length < sodium.crypto_box_MACBYTES) return null

    const plaintext = b4a.allocUnsafe(ciphertext.length - sodium.crypto_box_MACBYTES)
    const ok = sodium.crypto_box_open_easy(plaintext, ciphertext, nonce, senderX25519Pk, receiverX25519Sk)
    if (!ok) return null

    return JSON.parse(b4a.toString(plaintext))
  } catch { return null }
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
  // Maps discoveryKey(targetIdentityKey) hex → targetIdentityKey hex.
  // Populated when we join a target's inbox topic so the connection handler
  // can reverse-map an incoming topic back to the identity it belongs to.
  _inboxTopicToIdentity: Map<string, string>
  // Maps socket → identityKey hex for sockets we have positively identified
  // as belonging to a specific friend identity via inbox topic matching.
  _socketToFriendIdentity: Map<unknown, string>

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
    this._dmRoomFriends = new Map()
    this._friendChannelsBySocket = new Map()
    this._pendingFriendMessages = new Map()
    this._inboxTopicToIdentity = new Map()
    this._socketToFriendIdentity = new Map()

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

    // Only flush pending messages addressed to this socket's known identity
    const socketIdentity = this._socketToFriendIdentity.get(socket)
    if (socketIdentity) {
      const pending = this._pendingFriendMessages.get(socketIdentity)
      if (pending) {
        for (const buf of pending) {
          try { channel.messages[0].send(buf) } catch {}
        }
      }
    }
  }

  _onFriendMessage (buf: Buffer) {
    const ownKey = b4a.toString(this.identity.publicKey, 'hex')
    const msg = _decryptFriendMessage(buf, this.identity.secretKey, ownKey)
    if (!msg) return

    if (msg.targetKey !== ownKey) return
    if (msg.type !== 'friend-request' && msg.type !== 'friend-accept') return
    const fromKey = String(msg.fromKey || '')
    if (!HEX_KEY_RE.test(fromKey)) return

    if (msg.type === 'friend-accept') {
      const signature = String(msg.signature || '')
      if (!signature) return
      try {
        const sigData = _friendAcceptSigData(
          fromKey,
          String(msg.targetKey),
          msg.dmRoomLink ? String(msg.dmRoomLink) : null,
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

      // Derive the DM encryption key via ECDH — never transmitted over the wire
      const derivedEncKey = msg.dmRoomLink
        ? deriveDmEncryptionKey(this.identity.secretKey, fromKey)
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
   * The payload is encrypted with _encryptFriendMessage before any of the above,
   * so even if routing fails and the message reaches the wrong peer it is unreadable.
   */
  sendFriendMessage (targetKeyHex: string, payload: Record<string, unknown>) {
    const senderPublicKeyHex = b4a.toString(this.identity.publicKey, 'hex')
    const buf = _encryptFriendMessage(payload, this.identity.secretKey, senderPublicKeyHex, targetKeyHex)

    // Register the inbox topic so incoming connections can be tagged
    const targetPk = b4a.from(targetKeyHex, 'hex')
    const topicHex = b4a.toString(crypto.discoveryKey(targetPk), 'hex')
    this._inboxTopicToIdentity.set(topicHex, targetKeyHex)

    // Send only to sockets we have positively identified as belonging to this identity
    for (const [socket, identityKey] of this._socketToFriendIdentity) {
      if (identityKey === targetKeyHex) {
        const channel = this._friendChannelsBySocket.get(socket)
        if (channel) try { channel.messages[0].send(buf) } catch {}
      }
    }

    this.swarm.join(crypto.discoveryKey(targetPk), { server: false, client: true })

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

  registerDmRoom (roomKeyHex: string, friendIdentityKeyHex: string) {
    this._dmRoomFriends.set(roomKeyHex.toLowerCase(), friendIdentityKeyHex.toLowerCase())
  }

  sendFriendAccept (targetKeyHex: string, fromName: string, dmRoomLink?: string) {
    this._pendingFriendMessages.delete(targetKeyHex)
    const fromKey = b4a.toString(this.identity.publicKey, 'hex')
    const timestamp = Date.now()
    const sigData = _friendAcceptSigData(fromKey, targetKeyHex, dmRoomLink ?? null, timestamp)
    const sig = b4a.allocUnsafe(sodium.crypto_sign_BYTES)
    sodium.crypto_sign_detached(sig, sigData, this.identity.secretKey)
    this.sendFriendMessage(targetKeyHex, {
      type: 'friend-accept',
      fromKey,
      fromName: String(fromName || ''),
      targetKey: targetKeyHex,
      dmRoomLink: dmRoomLink || null,
      timestamp,
      signature: b4a.toString(sig, 'hex')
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

    // DM rooms: verify identity claim and allowlist before granting
    const allowedFriend = this._dmRoomFriends.get(roomKey)
    if (allowedFriend !== undefined) {
      const identityKey = String(payload.identityKey || '').trim().toLowerCase()
      const signature = String(payload.signature || '')
      if (!HEX_KEY_RE.test(identityKey) || !signature) return
      if (identityKey !== allowedFriend) return
      try {
        const sigData = _writerSyncSigData(roomKey, writerKey, identityKey)
        const ok = sodium.crypto_sign_verify_detached(
          b4a.from(signature, 'hex'),
          sigData,
          b4a.from(identityKey, 'hex')
        )
        if (!ok) return
      } catch { return }
    }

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
