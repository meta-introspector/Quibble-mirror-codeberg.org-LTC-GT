import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import b4a from 'b4a'
import { handleFriendMessageEvent } from '../../server/friends/events.js'
import { encryptFriendMessage, friendAcceptSigData } from '../../lib/friend-protocol.js'
import { Quibble } from '../../lib/quibble.js'
import type { FriendEntry } from '../../server/friends/store.js'
import type { NotificationEntry } from '../../server/context.js'

const require = createRequire(import.meta.url)
const sodium = require('sodium-universal')

function signKeypair () {
  const publicKey = b4a.allocUnsafe(sodium.crypto_sign_PUBLICKEYBYTES)
  const secretKey = b4a.allocUnsafe(sodium.crypto_sign_SECRETKEYBYTES)
  sodium.crypto_sign_keypair(publicKey, secretKey)
  return { publicKey, secretKey, hex: b4a.toString(publicKey, 'hex') }
}

// ─── friend-profile-update guard (via the real handleFriendMessageEvent) ────────

function makeOpts (friends: FriendEntry[]) {
  const saved: Array<{ key: string; name: string; avatar?: string | null }> = []
  const broadcasts: Array<Record<string, unknown>> = []
  const opts = {
    quibble: {} as unknown as Quibble,
    persistRoom: () => {},
    saveFriend: (key: string, name: string, _dmRoomKey?: string, avatar?: string | null) => {
      saved.push({ key, name, avatar })
    },
    loadFriends: () => friends,
    broadcast: (m: Record<string, unknown>) => { broadcasts.push(m) },
    pushNotification: (type: NotificationEntry['type'], payload: Record<string, unknown>) =>
      ({ id: 'n', type, payload, timestamp: 0, read: false }) as NotificationEntry,
    loadNotifications: () => [] as NotificationEntry[]
  }
  return { opts, saved, broadcasts }
}

test('friend-profile-update from a non-friend is ignored (not persisted)', async () => {
  const { opts, saved, broadcasts } = makeOpts([]) // empty friends list
  await handleFriendMessageEvent(
    { type: 'friend-profile-update', fromKey: 'a'.repeat(64), fromName: 'Stranger', fromAvatar: 'data:img' },
    opts
  )
  assert.equal(saved.length, 0, 'stranger must not be saved as a friend')
  assert.equal(broadcasts.length, 0, 'no profile-updated broadcast for a stranger')
})

test('friend-profile-update from an existing friend is applied', async () => {
  const friendKey = 'b'.repeat(64)
  const { opts, saved, broadcasts } = makeOpts([{ key: friendKey, name: 'Old Name' }])
  await handleFriendMessageEvent(
    { type: 'friend-profile-update', fromKey: friendKey, fromName: 'New Name', fromAvatar: 'data:new' },
    opts
  )
  assert.equal(saved.length, 1)
  assert.equal(saved[0].key, friendKey)
  assert.equal(saved[0].name, 'New Name')
  assert.equal(saved[0].avatar, 'data:new')
  assert.equal(broadcasts[0]?.type, 'friend-profile-updated')
})

// ─── friend-accept pending-request gate (via the real _onFriendMessage) ─────────

const me = signKeypair()

// Build an encrypted, validly-signed friend-accept from `sender` addressed to `me`.
// dmRoomLink is omitted so the accept path never reaches DM key derivation.
function makeSignedAccept (sender: ReturnType<typeof signKeypair>) {
  const timestamp = Date.now()
  const sigData = friendAcceptSigData(sender.hex, me.hex, null, null, timestamp)
  const sig = b4a.allocUnsafe(sodium.crypto_sign_BYTES)
  sodium.crypto_sign_detached(sig, sigData, sender.secretKey)
  const payload = {
    type: 'friend-accept',
    fromKey: sender.hex,
    targetKey: me.hex,
    timestamp,
    signature: b4a.toString(sig, 'hex')
  }
  return encryptFriendMessage(payload, sender.secretKey, sender.hex, me.hex)
}

function makeReceiver (pending: Map<string, Buffer[]>) {
  const emitted: string[] = []
  const self = Object.create(Quibble.prototype) as InstanceType<typeof Quibble>
  self.identity = {
    publicKey: me.publicKey,
    secretKey: me.secretKey,
    dmPublicKey: b4a.alloc(32, 0x43),
    dmSecretKey: b4a.alloc(32, 0x02)
  } as Identity
  self._pendingFriendMessages = pending
  self.emit = ((event: string) => { emitted.push(event); return true }) as typeof self.emit
  return { self, emitted }
}

test('friend-accept with no matching pending request is dropped', () => {
  const sender = signKeypair()
  const { self, emitted } = makeReceiver(new Map()) // we never sent this person a request
  Quibble.prototype._onFriendMessage.call(self, makeSignedAccept(sender))
  assert.ok(!emitted.includes('friend-message'), 'unsolicited accept must not emit friend-message')
})

test('friend-accept for a request we actually sent is processed', () => {
  const sender = signKeypair()
  const pending = new Map<string, Buffer[]>([[sender.hex, [b4a.from('req')]]])
  const { self, emitted } = makeReceiver(pending)
  Quibble.prototype._onFriendMessage.call(self, makeSignedAccept(sender))
  assert.ok(emitted.includes('friend-message'), 'solicited accept should be processed')
  assert.ok(!pending.has(sender.hex), 'pending entry should be consumed')
})
