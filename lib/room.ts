/**
 * Room – an Autobase-backed multi-writer chat room.
 *
 * Architecture:
 *   • Each room is an Autobase with one linearized view core.
 *   • Every participant is a writer + indexer so any peer can produce the view.
 *   • Messages are JSON objects appended to the writer's local core.
 *   • The `apply` handler routes messages: add-writer requests mutate the
 *     Autobase membership, everything else is appended to the view.
 *   • Corestore replication carries all cores over Hyperswarm connections.
 *
 * Invite link format:
 *   pear://quibble/<z32(base.key)>
 */

import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import type { Corestore as CorestoreType } from 'autobase'
import type AutobaseType from 'autobase'
import b4a from 'b4a'
import z32 from 'z32'

const require = createRequire(import.meta.url)
const Autobase = require('autobase')
const sodium = require('sodium-universal')

// ─── Constants ───

const QUIBBLE_PREFIX = 'pear://quibble/'
const INVITE_KEY_BYTES = 32
const INVITE_EXTRA_BYTES = 96

// ─── Autobase handlers ───

function open (store: CorestoreType) {
  return store.get('view', { valueEncoding: 'json' })
}

async function apply (
  nodes: { value: unknown }[],
  view: { append(v: unknown): Promise<void>; length: number; get(i: number): Promise<unknown> },
  host: { addWriter(key: Buffer, opts?: { indexer?: boolean }): Promise<void> }
) {
  let admins: Set<string> | null = null
  let owner: string | null = null

  // Replay all plaintext system messages in the committed view to derive the
  // authoritative admin set, skipping any entries whose sender wasn't authorized
  // at the time they were written (handles tampered messages already in the log).
  async function ensureAdmins () {
    if (admins !== null) return
    admins = new Set<string>()
    for (let i = 0; i < view.length; i++) {
      const entry = await view.get(i)
      if (!entry || typeof entry !== 'object') continue
      const m = entry as Record<string, unknown>
      if (m.type !== 'system') continue
      const d = m.data as Record<string, unknown> | undefined
      const s = String(m.sender || '')
      const authorized = admins!.size === 0 || admins!.has(s)
      if (m.action === 'room-owner-set' && d?.owner && authorized) {
        owner = String(d.owner)
        admins!.add(owner)
      }
      if (m.action === 'room-admin-set' && Array.isArray(d?.admins) && authorized) {
        admins!.clear()
        for (const k of d!.admins as unknown[]) admins!.add(String(k))
        if (owner) admins!.add(owner)
      }
    }
  }

  for (const node of nodes) {
    const msg = node.value as Record<string, unknown> | null
    if (!msg || !msg.type) continue

    if (msg.type === 'system') {
      const data = msg.data as Record<string, unknown> | undefined
      const sender = String(msg.sender || '')

      if (msg.action === 'add-writer' && data?.key) {
        await ensureAdmins()
        if (admins!.size === 0 || admins!.has(sender)) {
          try {
            await host.addWriter(b4a.from(String(data.key), 'hex'), { indexer: true })
          } catch {}
        }
      } else if (msg.action === 'room-owner-set' && data?.owner) {
        await ensureAdmins()
        if (admins!.size === 0 || admins!.has(sender)) {
          owner = String(data.owner)
          admins!.add(owner)
        }
      } else if (msg.action === 'room-admin-set' && Array.isArray(data?.admins)) {
        await ensureAdmins()
        if (admins!.size === 0 || admins!.has(sender)) {
          admins = new Set<string>()
          for (const k of data!.admins as unknown[]) admins.add(String(k))
          if (owner) admins.add(owner)
        }
      }
    }

    // Always append - rejected privilege ops stay in history for auditability
    await view.append(msg)
  }
}

// ─── Room class ───

export class Room extends EventEmitter {
  store: CorestoreType
  identity: Identity | undefined
  encryptionKey: Buffer | null
  _bootstrapKey: Buffer | null
  _namespace: string | null
  base: AutobaseType | null
  _messageKey: Buffer | null
  _viewLen: number
  _onViewUpdate: (() => void) | null
  _draining: boolean
  _drainPending: boolean
  _watchers: Set<(msg: RoomMessage, seq: number) => void>

  constructor (store: CorestoreType, opts: RoomConstructorOpts = {}) {
    super()
    this.store = store
    this.identity = opts.identity
    this.encryptionKey = opts.encryptionKey || null
    this._bootstrapKey = opts.key || null
    this._namespace = opts.namespace || null
    this.base = null
    this._messageKey = null
    this._viewLen = 0
    this._onViewUpdate = null
    this._draining = false
    this._drainPending = false
    this._watchers = new Set()
  }

  // ─── Lifecycle ───

  async ready () {
    const baseOpts: Record<string, unknown> = { open, apply, valueEncoding: 'json', ackInterval: 1000 }

    if (this.encryptionKey) {
      baseOpts.encryptionKey = this.encryptionKey
    }

    const baseStore = (this._namespace && typeof this.store.namespace === 'function')
      ? this.store.namespace(this._namespace)
      : this.store.session()

    const base = new Autobase(baseStore, this._bootstrapKey, baseOpts)
    this.base = base
    await base.ready()
    this._messageKey = deriveMessageKey(base.key)

    this._viewLen = base.view ? base.view.length : 0

    const viewCore = (base.view as unknown as {
      core?: { download?: (range: { start: number; end: number }) => unknown }
      download?: (range: { start: number; end: number }) => unknown
    })
    try {
      (viewCore.core?.download ?? viewCore.download)?.call(viewCore.core ?? viewCore, { start: 0, end: -1 })
    } catch {}

    // If we created the room, add ourselves as the first writer+indexer
    // (creator is the bootstrap).
    if (!this._bootstrapKey) {
      // We are the creator – already an indexer by default
    }

    this.emit('ready', {
      key: base.key,
      discoveryKey: base.discoveryKey,
      link: this.inviteLink
    })

    return this
  }

  get key () { return this.base?.key }
  get discoveryKey () { return this.base?.discoveryKey }
  get writable () { return this.base?.writable }
  get isIndexer () { return this.base?.isIndexer }

  get inviteLink () {
    if (!this.base?.key) return null
    return createLink(this.base.key)
  }

  // ─── Messaging ───

  async append (msg: RoomMessage) {
    if (!this.base) throw new Error('Room not ready')
    const payload = shouldEncryptMessage(msg)
      ? encryptMessage(msg, this._messageKey!)
      : msg

    await this.base.append(payload)
    this.emit('append', msg)
  }

  /**
   * Fetch the last `n` messages from the view.
   */
  async history (n = 50) {
    const { messages } = await this.historyPage({ limit: n })
    return messages
  }

  /**
   * Fetch a page of messages with sequence metadata.
   * `beforeSeq` is an exclusive upper bound over view indices.
   */
  async historyPage ({ limit = 100, beforeSeq }: { limit?: number; beforeSeq?: number | null } = {}) {
    if (!this.base?.view) return { messages: [], total: 0, nextBeforeSeq: null }

    await this.base.update()
    const total = this.base.view.length
    const end = typeof beforeSeq === 'number'
      ? Math.max(0, Math.min(beforeSeq, total))
      : total
    const start = Math.max(0, end - Math.max(1, Number(limit) || 100))

    const messages = []
    for (let seq = start; seq < end; seq++) {
      const node = await this.base.view.get(seq)
      const decoded = decodeMessage(node, this._messageKey)
      if (decoded) messages.push({ ...decoded, _seq: seq })
    }

    const nextBeforeSeq = start > 0 ? start : null
    return { messages, total, nextBeforeSeq }
  }

  /**
   * Stream new messages as they arrive.  Returns a cleanup function.
   */
  watch (cb: (msg: RoomMessage, seq: number) => void) {
    this._watchers.add(cb)
    this._ensureWatchPump()

    return () => {
      this._watchers.delete(cb)
      if (this._watchers.size === 0) this._stopWatchPump()
    }
  }

  _ensureWatchPump () {
    if (this._onViewUpdate) return

    this._onViewUpdate = () => { void this._drainNewEntries() }
    this.base!.on('update', this._onViewUpdate)

    // Catch up on anything appended before the listener attached.
    this.base!.update().catch(() => {}).then(() => this._drainNewEntries())
  }

  _stopWatchPump () {
    if (this._onViewUpdate && this.base) this.base.off('update', this._onViewUpdate)
    this._onViewUpdate = null
  }

  /**
   * Decode and deliver view entries beyond `_viewLen` to all watchers.
   * Re-entrancy safe: a drain is async and an Autobase 'update' can fire
   * mid-drain — the pending flag folds those into one follow-up pass.
   */
  async _drainNewEntries () {
    if (this._draining) {
      this._drainPending = true
      return
    }
    this._draining = true
    try {
      do {
        this._drainPending = false
        const view = this.base?.view
        if (!view) break
        const len = view.length
        if (len <= this._viewLen) continue

        const start = this._viewLen
        this._viewLen = len

        for (let seq = start; seq < len; seq++) {
          let decoded = null
          try {
            decoded = decodeMessage(await view.get(seq), this._messageKey)
          } catch {
            decoded = null
          }
          if (!decoded) continue

          for (const watcher of this._watchers) {
            try {
              watcher(decoded, seq)
            } catch {}
          }
        }
      } while (this._drainPending)
    } finally {
      this._draining = false
    }
  }

  // ─── Writer management ───

  /**
   * Add a remote peer as a writer+indexer.
   * We append an add-writer system message which will be processed by `apply`.
   */
  async addWriter (writerKey: Buffer | string) {
    const { addWriterMsg } = await import('./messages.js')
    const msg = addWriterMsg(writerKey, this.identity!)
    await this.append(msg)
  }

  // ─── Replication (called by Quibble on each swarm connection) ───

  replicate (socket: unknown) {
    this.store.replicate(socket)
  }

  // ─── Cleanup ───

  async close () {
    this._stopWatchPump()
    this._watchers.clear()
    if (this.base) await this.base.close()
    this.emit('close')
  }
}

// ─── Helpers ───

/**
 * Parse a pear://quibble/... link into a room key buffer.
 */
export function parseLink (link: string) {
  if (!link.startsWith(QUIBBLE_PREFIX)) {
    throw new Error(`Invalid quibble link (expected ${QUIBBLE_PREFIX}…)`)
  }
  const payload = z32.decode(link.slice(QUIBBLE_PREFIX.length))
  if (payload.length < INVITE_KEY_BYTES) {
    throw new Error('Invalid quibble invite payload')
  }
  if (payload.length === INVITE_KEY_BYTES) return payload
  return payload.subarray(0, INVITE_KEY_BYTES)
}

/**
 * Create a quibble invite link from a key buffer.
 */
export function createLink (key: Buffer) {
  const payload = b4a.concat([key, deriveInvitePadding(key)])
  return QUIBBLE_PREFIX + z32.encode(payload)
}

function deriveInvitePadding (key: Buffer) {
  const out = b4a.alloc(INVITE_EXTRA_BYTES)
  const seed = b4a.concat([b4a.from('quibble-invite-v2'), key])

  for (let i = 0; i < INVITE_EXTRA_BYTES / INVITE_KEY_BYTES; i++) {
    const block = b4a.alloc(INVITE_KEY_BYTES)
    const input = b4a.concat([seed, Buffer.from([i])])
    sodium.crypto_generichash(block, input)
    block.copy(out, i * INVITE_KEY_BYTES)
  }

  return out
}

function shouldEncryptMessage (msg: RoomMessage | { type: string; action?: string }) {
  if (msg?.type !== 'system') return true
  // Keep privilege-controlling messages plaintext so the apply function can read
  // admin state from the view without needing the room encryption key.
  const PLAINTEXT_ACTIONS = new Set(['add-writer', 'room-admin-set', 'room-owner-set'])
  return !PLAINTEXT_ACTIONS.has(String(msg?.action))
}

function deriveMessageKey (roomKey: Buffer) {
  const key = b4a.allocUnsafe(sodium.crypto_secretbox_KEYBYTES)
  const ctx = b4a.from('quibble-room-msg-v1')
  const material = b4a.concat([ctx, roomKey])
  sodium.crypto_generichash(key, material)
  return key
}

function encryptMessage (msg: RoomMessage, key: Buffer) {
  const nonce = b4a.allocUnsafe(sodium.crypto_secretbox_NONCEBYTES)
  sodium.randombytes_buf(nonce)

  const plain = b4a.from(JSON.stringify(msg))
  const cipher = b4a.allocUnsafe(plain.length + sodium.crypto_secretbox_MACBYTES)
  sodium.crypto_secretbox_easy(cipher, plain, nonce, key)

  return {
    type: 'encrypted',
    enc: 'xsalsa20poly1305',
    nonce: b4a.toString(nonce, 'hex'),
    ciphertext: b4a.toString(cipher, 'hex')
  }
}

function decodeMessage (node: unknown, key: Buffer | null) {
  if (!node) return null
  const msg = node as Record<string, unknown>
  if (msg.type !== 'encrypted') return msg

  try {
    const nonce = b4a.from(msg.nonce as string, 'hex')
    const cipher = b4a.from(msg.ciphertext as string, 'hex')
    const out = b4a.allocUnsafe(Math.max(0, cipher.length - sodium.crypto_secretbox_MACBYTES))
    const ok = sodium.crypto_secretbox_open_easy(out, cipher, nonce, key)
    if (!ok) return null
    return JSON.parse(b4a.toString(out))
  } catch {
    return null
  }
}
