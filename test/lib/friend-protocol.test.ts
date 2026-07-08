import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import b4a from 'b4a'
import {
  deriveDmEncryptionKey,
  encryptFriendMessage,
  decryptFriendMessage,
  friendAcceptSigData,
  HEX_KEY_RE
} from '../../lib/friend-protocol.js'

const require = createRequire(import.meta.url)
const sodium = require('sodium-universal')

function signKeypair () {
  const pk = b4a.allocUnsafe(sodium.crypto_sign_PUBLICKEYBYTES)
  const sk = b4a.allocUnsafe(sodium.crypto_sign_SECRETKEYBYTES)
  sodium.crypto_sign_keypair(pk, sk)
  return { pkHex: b4a.toString(pk, 'hex'), sk }
}

function boxKeypair () {
  const pk = b4a.allocUnsafe(sodium.crypto_box_PUBLICKEYBYTES)
  const sk = b4a.allocUnsafe(sodium.crypto_box_SECRETKEYBYTES)
  sodium.crypto_box_keypair(pk, sk)
  return { pkHex: b4a.toString(pk, 'hex'), sk }
}

const alice = signKeypair()
const bob = signKeypair()
const mallory = signKeypair()

test('encrypt/decrypt round-trips a payload between two identities', () => {
  const payload = { type: 'friend-request', fromKey: alice.pkHex, fromName: 'alice' }
  const buf = encryptFriendMessage(payload, alice.sk, alice.pkHex, bob.pkHex)
  const decrypted = decryptFriendMessage(buf, bob.sk, bob.pkHex)
  assert.deepEqual(decrypted, payload)
})

test('envelope fields are well-formed and payload is not in plaintext', () => {
  const buf = encryptFriendMessage({ fromKey: alice.pkHex, secret: 'hunter2' }, alice.sk, alice.pkHex, bob.pkHex)
  const envelope = JSON.parse(b4a.toString(buf))
  assert.equal(envelope.enc, 'crypto_box')
  assert.equal(envelope.from, alice.pkHex)
  assert.equal(envelope.to, bob.pkHex)
  assert.match(envelope.nonce, /^[0-9a-f]{48}$/)
  assert.ok(!b4a.toString(buf).includes('hunter2'))
})

test('decryption fails for a recipient other than the envelope target', () => {
  const buf = encryptFriendMessage({ fromKey: alice.pkHex }, alice.sk, alice.pkHex, bob.pkHex)
  assert.equal(decryptFriendMessage(buf, mallory.sk, mallory.pkHex), null)
})

test('decryption fails on tampered ciphertext', () => {
  const buf = encryptFriendMessage({ fromKey: alice.pkHex }, alice.sk, alice.pkHex, bob.pkHex)
  const envelope = JSON.parse(b4a.toString(buf))
  const flipped = (parseInt(envelope.box.slice(0, 2), 16) ^ 0xff).toString(16).padStart(2, '0')
  envelope.box = flipped + envelope.box.slice(2)
  assert.equal(decryptFriendMessage(b4a.from(JSON.stringify(envelope)), bob.sk, bob.pkHex), null)
})

test('rejects a payload whose fromKey does not match the envelope sender', () => {
  // Mallory encrypts with her own key but claims the payload came from Alice
  const spoofed = encryptFriendMessage(
    { type: 'friend-profile-update', fromKey: alice.pkHex, fromName: 'evil alice' },
    mallory.sk, mallory.pkHex, bob.pkHex
  )
  assert.equal(decryptFriendMessage(spoofed, bob.sk, bob.pkHex), null)
})

test('rejects a payload with no fromKey at all', () => {
  const buf = encryptFriendMessage({ type: 'friend-profile-update' }, alice.sk, alice.pkHex, bob.pkHex)
  assert.equal(decryptFriendMessage(buf, bob.sk, bob.pkHex), null)
})

test('rejects malformed envelopes without throwing', () => {
  assert.equal(decryptFriendMessage(b4a.from('not json'), bob.sk, bob.pkHex), null)
  assert.equal(decryptFriendMessage(b4a.from('{}'), bob.sk, bob.pkHex), null)
  assert.equal(decryptFriendMessage(b4a.from(JSON.stringify({ enc: 'rot13', to: bob.pkHex, from: alice.pkHex })), bob.sk, bob.pkHex), null)
})

test('deriveDmEncryptionKey produces the same shared key on both sides', () => {
  const a = boxKeypair()
  const b = boxKeypair()
  const keyA = deriveDmEncryptionKey(a.sk, b.pkHex)
  const keyB = deriveDmEncryptionKey(b.sk, a.pkHex)
  assert.equal(b4a.toString(keyA, 'hex'), b4a.toString(keyB, 'hex'))
  assert.equal(keyA.length, sodium.crypto_secretbox_KEYBYTES)
})

test('deriveDmEncryptionKey differs for different peer keys', () => {
  const a = boxKeypair()
  const key1 = deriveDmEncryptionKey(a.sk, boxKeypair().pkHex)
  const key2 = deriveDmEncryptionKey(a.sk, boxKeypair().pkHex)
  assert.notEqual(b4a.toString(key1, 'hex'), b4a.toString(key2, 'hex'))
})

// A friend-accept's dmKey is attacker-controlled (the signature only proves the
// sender signed their own message), so _onFriendMessage must reject any dmKey that
// fails HEX_KEY_RE before calling deriveDmEncryptionKey - otherwise the malformed
// key throws synchronously and crashes the handler. These two tests pin the
// contract that guard depends on.
test('deriveDmEncryptionKey throws on a peer key that is not 32 bytes', () => {
  const a = boxKeypair()
  for (const bad of ['', 'abcd', 'zz'.repeat(32), 'a'.repeat(62)]) {
    assert.throws(() => deriveDmEncryptionKey(a.sk, bad))
  }
})

test('HEX_KEY_RE rejects the malformed keys deriveDmEncryptionKey would throw on', () => {
  for (const bad of ['', 'abcd', 'not-a-valid-hex-key', 'a'.repeat(62), 'z'.repeat(64)]) {
    assert.ok(!HEX_KEY_RE.test(bad))
  }
})

test('friendAcceptSigData is canonical and null-safe', () => {
  const ts = 1720000000000
  const withAll = friendAcceptSigData('aa', 'bb', 'link', 'dmkey', ts)
  assert.equal(b4a.toString(withAll), `friend-accept|aa|bb|link|dmkey|${ts}`)
  const withNulls = friendAcceptSigData('aa', 'bb', null, null, ts)
  assert.equal(b4a.toString(withNulls), `friend-accept|aa|bb|||${ts}`)
})

test('HEX_KEY_RE matches 64-char hex keys only', () => {
  assert.ok(HEX_KEY_RE.test(alice.pkHex))
  assert.ok(!HEX_KEY_RE.test(alice.pkHex.slice(0, 63)))
  assert.ok(!HEX_KEY_RE.test(alice.pkHex + 'aa'))
  assert.ok(!HEX_KEY_RE.test('z'.repeat(64)))
})
