import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import b4a from 'b4a'
import { Quibble } from '../../lib/quibble.js'
import { encryptFriendMessage, friendAcceptSigData } from '../../lib/friend-protocol.js'

const require = createRequire(import.meta.url)
const sodium = require('sodium-universal')

function signKeypair () {
  const pk = b4a.allocUnsafe(sodium.crypto_sign_PUBLICKEYBYTES)
  const sk = b4a.allocUnsafe(sodium.crypto_sign_SECRETKEYBYTES)
  sodium.crypto_sign_keypair(pk, sk)
  return { pk, pkHex: b4a.toString(pk, 'hex'), sk }
}

const receiver = signKeypair()
const sender = signKeypair()

// Minimal instance backed by the real prototype — no Hyperswarm/Corestore started.
function makeReceiverInstance () {
  const q = Object.create(Quibble.prototype) as InstanceType<typeof Quibble>
  q.identity = { publicKey: receiver.pk, secretKey: receiver.sk } as unknown as Identity
  q._pendingFriendMessages = new Map()
  q._lastFriendMsgTimestamps = new Map()
  q._friendChannelsBySocket = new Map()
  const emitted: Record<string, unknown>[] = []
  q.on('friend-message', (msg: Record<string, unknown>) => emitted.push(msg))
  const acked: string[] = []
  ;(q as unknown as Record<string, unknown>).sendFriendAck = (key: string) => acked.push(key)
  return { q, emitted, acked }
}

/** A correctly signed + encrypted friend-accept from `sender` to the receiver. */
function makeSignedAccept (timestamp: number) {
  const sigData = friendAcceptSigData(sender.pkHex, receiver.pkHex, null, null, timestamp)
  const sig = b4a.allocUnsafe(sodium.crypto_sign_BYTES)
  sodium.crypto_sign_detached(sig, sigData, sender.sk)
  const payload = {
    type: 'friend-accept',
    fromKey: sender.pkHex,
    fromName: 'Sender',
    targetKey: receiver.pkHex,
    dmRoomLink: null,
    dmKey: null,
    timestamp,
    signature: b4a.toString(sig, 'hex')
  }
  return encryptFriendMessage(payload, sender.sk, sender.pkHex, receiver.pkHex)
}

function makeRequest (timestamp: number) {
  const payload = {
    type: 'friend-request',
    fromKey: sender.pkHex,
    fromName: 'Sender',
    targetKey: receiver.pkHex,
    timestamp
  }
  return encryptFriendMessage(payload, sender.sk, sender.pkHex, receiver.pkHex)
}

test('valid signed friend-accept is emitted (authorization is the domain layer\'s job)', () => {
  const { q, emitted } = makeReceiverInstance()
  q._onFriendMessage(makeSignedAccept(Date.now()))
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0].type, 'friend-accept')
})

test('unsigned friend-accept is rejected', () => {
  const { q, emitted } = makeReceiverInstance()
  const payload = {
    type: 'friend-accept',
    fromKey: sender.pkHex,
    targetKey: receiver.pkHex,
    dmRoomLink: null,
    dmKey: null,
    timestamp: Date.now()
    // no signature
  }
  q._onFriendMessage(encryptFriendMessage(payload, sender.sk, sender.pkHex, receiver.pkHex))
  assert.equal(emitted.length, 0)
})

test('replayed message (same timestamp) is dropped', () => {
  const { q, emitted } = makeReceiverInstance()
  const buf = makeRequest(Date.now())
  q._onFriendMessage(buf)
  q._onFriendMessage(buf) // replay of the identical ciphertext
  assert.equal(emitted.length, 1)
})

test('older message than the high-water mark is dropped', () => {
  const { q, emitted } = makeReceiverInstance()
  const now = Date.now()
  q._onFriendMessage(makeRequest(now))
  q._onFriendMessage(makeRequest(now - 5000))
  assert.equal(emitted.length, 1)
})

test('message without a timestamp is dropped', () => {
  const { q, emitted } = makeReceiverInstance()
  const payload = { type: 'friend-request', fromKey: sender.pkHex, targetKey: receiver.pkHex }
  q._onFriendMessage(encryptFriendMessage(payload, sender.sk, sender.pkHex, receiver.pkHex))
  assert.equal(emitted.length, 0)
})

test('duplicate friend-accept still triggers a re-ack (lost-ack recovery)', () => {
  const { q, emitted, acked } = makeReceiverInstance()
  const buf = makeSignedAccept(Date.now())
  q._onFriendMessage(buf)
  assert.equal(emitted.length, 1)
  assert.equal(acked.length, 0)
  // The accepter re-flushes because our ack was lost — we must re-ack, not
  // silently drop, or they are stranded re-sending forever.
  q._onFriendMessage(buf)
  assert.equal(emitted.length, 1)
  assert.deepEqual(acked, [sender.pkHex])
})
