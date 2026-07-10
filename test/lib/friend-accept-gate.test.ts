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
const stranger = signKeypair()

// Minimal instance backed by the real prototype — no Hyperswarm/Corestore started.
function makeReceiverInstance () {
  const q = Object.create(Quibble.prototype) as InstanceType<typeof Quibble>
  q.identity = { publicKey: receiver.pk, secretKey: receiver.sk } as unknown as Identity
  q._pendingFriendMessages = new Map()
  q._outgoingFriendRequests = new Set()
  const emitted: Record<string, unknown>[] = []
  q.on('friend-message', (msg: Record<string, unknown>) => emitted.push(msg))
  return { q, emitted }
}

/** A correctly signed + encrypted friend-accept from `sender` to the receiver. */
function makeSignedAccept (sender: ReturnType<typeof signKeypair>) {
  const timestamp = Date.now()
  const sigData = friendAcceptSigData(sender.pkHex, receiver.pkHex, null, null, timestamp)
  const sig = b4a.allocUnsafe(sodium.crypto_sign_BYTES)
  sodium.crypto_sign_detached(sig, sigData, sender.sk)
  const payload = {
    type: 'friend-accept',
    fromKey: sender.pkHex,
    fromName: 'Mallory',
    targetKey: receiver.pkHex,
    dmRoomLink: null,
    dmKey: null,
    timestamp,
    signature: b4a.toString(sig, 'hex')
  }
  return encryptFriendMessage(payload, sender.sk, sender.pkHex, receiver.pkHex)
}

test('unsolicited friend-accept is dropped (no outgoing request to the sender)', () => {
  const { q, emitted } = makeReceiverInstance()
  q._onFriendMessage(makeSignedAccept(stranger))
  assert.equal(emitted.length, 0)
})

test('friend-accept is honored when we sent that peer a request', () => {
  const { q, emitted } = makeReceiverInstance()
  q._outgoingFriendRequests.add(stranger.pkHex)
  q._onFriendMessage(makeSignedAccept(stranger))
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0].type, 'friend-accept')
  assert.equal(emitted[0].fromKey, stranger.pkHex)
  // Authorization is single-use: the outgoing record is consumed.
  assert.equal(q._outgoingFriendRequests.has(stranger.pkHex), false)
})

test('authorized but unsigned friend-accept is still rejected', () => {
  const { q, emitted } = makeReceiverInstance()
  q._outgoingFriendRequests.add(stranger.pkHex)
  const payload = {
    type: 'friend-accept',
    fromKey: stranger.pkHex,
    targetKey: receiver.pkHex,
    dmRoomLink: null,
    dmKey: null,
    timestamp: Date.now()
    // no signature
  }
  q._onFriendMessage(encryptFriendMessage(payload, stranger.sk, stranger.pkHex, receiver.pkHex))
  assert.equal(emitted.length, 0)
})
