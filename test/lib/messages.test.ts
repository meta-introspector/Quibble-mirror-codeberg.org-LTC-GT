import { test } from 'node:test'
import assert from 'node:assert/strict'
import { msgId, textMsg, systemMsg, fileMsg, reactionMsg, voiceMsg, videoMsg } from '../../lib/messages.js'

const mockIdentity: Identity = {
  publicKey: Buffer.alloc(32, 0x42),
  secretKey: Buffer.alloc(64, 0x01),
  dmPublicKey: Buffer.alloc(32, 0x43),
  dmSecretKey: Buffer.alloc(32, 0x02),
  name: 'tester'
}

test('msgId returns 32-char hex string', () => {
  const id = msgId()
  assert.equal(typeof id, 'string')
  assert.equal(id.length, 32)
  assert.match(id, /^[0-9a-f]+$/)
})

test('msgId generates unique IDs', () => {
  const ids = new Set(Array.from({ length: 50 }, () => msgId()))
  assert.equal(ids.size, 50)
})

test('textMsg shape', () => {
  const msg = textMsg('hello world', mockIdentity)
  assert.equal(msg.type, 'text')
  assert.equal(msg.text, 'hello world')
  assert.equal(msg.senderName, 'tester')
  assert.equal(typeof msg.timestamp, 'number')
  assert.equal(typeof msg.id, 'string')
  assert.equal(msg.senderStatus, 'online')
})

test('textMsg sender is hex pubkey', () => {
  const msg = textMsg('hi', mockIdentity)
  assert.match(msg.sender, /^[0-9a-f]{64}$/)
})

test('systemMsg shape', () => {
  const msg = systemMsg('join', { channel: 'general' }, mockIdentity)
  assert.equal(msg.type, 'system')
  assert.equal(msg.action, 'join')
  assert.deepEqual(msg.data, { channel: 'general' })
})

test('fileMsg shape', () => {
  const coreKey = Buffer.alloc(32, 0xAB)
  const msg = fileMsg('notes.txt', 2048, 'text/plain', coreKey, mockIdentity)
  assert.equal(msg.type, 'file')
  assert.equal(msg.filename, 'notes.txt')
  assert.equal(msg.size, 2048)
  assert.equal(msg.mimeType, 'text/plain')
})

test('fileMsg defaults mimeType when empty', () => {
  const coreKey = Buffer.alloc(32, 0xAB)
  const msg = fileMsg('data.bin', 100, '', coreKey, mockIdentity)
  assert.equal(msg.mimeType, 'application/octet-stream')
})

test('reactionMsg shape', () => {
  const msg = reactionMsg('msg-abc', '👍', mockIdentity)
  assert.equal(msg.type, 'reaction')
  assert.equal(msg.targetId, 'msg-abc')
  assert.equal(msg.emoji, '👍')
})

test('voiceMsg shape', () => {
  const msg = voiceMsg('offer', 'session-xyz', mockIdentity)
  assert.equal(msg.type, 'voice')
  assert.equal(msg.action, 'offer')
  assert.equal(msg.sessionId, 'session-xyz')
})

test('videoMsg shape', () => {
  const msg = videoMsg('answer', 'session-abc', mockIdentity)
  assert.equal(msg.type, 'video')
  assert.equal(msg.action, 'answer')
  assert.equal(msg.sessionId, 'session-abc')
})

test('senderStatus defaults to online for unknown value', () => {
  const id: Identity = { ...mockIdentity, status: 'banana' }
  const msg = textMsg('test', id)
  assert.equal(msg.senderStatus, 'online')
})

test('senderStatus passes through valid values', () => {
  for (const status of ['online', 'idle', 'dnd', 'invisible', 'offline']) {
    const id: Identity = { ...mockIdentity, status }
    const msg = textMsg('test', id)
    assert.equal(msg.senderStatus, status)
  }
})
