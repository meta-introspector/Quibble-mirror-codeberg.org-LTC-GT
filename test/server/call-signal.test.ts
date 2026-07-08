import { test } from 'node:test'
import assert from 'node:assert/strict'
import b4a from 'b4a'
import { handleCallSignal } from '../../server/calls/handler.js'
import { Quibble } from '../../lib/quibble.js'
import type { PipelineContext } from '../../server/context.js'

// Build a minimal object with the maps sendCallSignal needs,
// backed by the real prototype method — no Hyperswarm/Corestore started.
function makeSignalingInstance () {
  const q = Object.create(Quibble.prototype) as InstanceType<typeof Quibble>
  q._peersByKey = new Map()
  q._callSignalChannelsBySocket = new Map()
  return q
}

function makeChannel (onSend: (buf: Buffer) => void = () => {}) {
  return { messages: [{ send: onSend }], open () {}, close () {} }
}

const mockIdentity: Identity = {
  publicKey: Buffer.alloc(32, 0xab),
  secretKey: Buffer.alloc(64, 0x01),
  dmPublicKey: Buffer.alloc(32, 0x43),
  dmSecretKey: Buffer.alloc(32, 0x02),
  name: "alice",
};

const SENDER_HEX = b4a.toString(mockIdentity.publicKey, 'hex')

function makeCtx (
  msg: Record<string, unknown>,
  sendCallSignal: (target: string, payload: Record<string, unknown>) => void = () => {}
): PipelineContext {
  const rooms = new Map<string, unknown>()
  rooms.set('roomkey123', {})
  return {
    quibble: { rooms, sendCallSignal },
    identity: mockIdentity,
    msg
  } as unknown as PipelineContext
}

test('routes signal via sendCallSignal with correct payload', () => {
  let capturedTarget = ''
  let capturedPayload: Record<string, unknown> = {}

  const ctx = makeCtx({
    roomKey: 'roomkey123',
    callId: 'call-abc',
    target: 'peerB',
    channelId: 'general',
    signal: { kind: 'peerjs', from: 'peerA', to: 'peerB', pj: { type: 'OFFER' } }
  }, (target, payload) => {
    capturedTarget = target
    capturedPayload = payload
  })

  handleCallSignal(ctx)

  assert.equal(capturedTarget, 'peerB')
  assert.equal(capturedPayload.callId, 'call-abc')
  assert.equal(capturedPayload.roomKey, 'roomkey123')
  assert.equal(capturedPayload.channelId, 'general')
  assert.equal(capturedPayload.target, 'peerB')
  assert.equal(capturedPayload.sender, SENDER_HEX)
  assert.deepEqual(capturedPayload.signal, { kind: 'peerjs', from: 'peerA', to: 'peerB', pj: { type: 'OFFER' } })
})

test('never calls room.append', () => {
  let appendCalled = false
  const rooms = new Map<string, unknown>()
  rooms.set('roomkey123', { append: () => { appendCalled = true } })

  const ctx = {
    quibble: { rooms, sendCallSignal: () => {} },
    identity: mockIdentity,
    msg: { roomKey: 'roomkey123', callId: 'call-abc', target: 'peerB', signal: { kind: 'peerjs' } }
  } as unknown as PipelineContext

  handleCallSignal(ctx)
  assert.equal(appendCalled, false, 'room.append must never be called for call-signal')
})

test('no-op when target is missing', () => {
  let called = false
  const ctx = makeCtx(
    { roomKey: 'roomkey123', callId: 'call-abc', signal: { kind: 'peerjs' } },
    () => { called = true }
  )
  handleCallSignal(ctx)
  assert.equal(called, false)
})

test('no-op when callId is missing', () => {
  let called = false
  const ctx = makeCtx(
    { roomKey: 'roomkey123', target: 'peerB', signal: { kind: 'peerjs' } },
    () => { called = true }
  )
  handleCallSignal(ctx)
  assert.equal(called, false)
})

test('no-op when signal is missing', () => {
  let called = false
  const ctx = makeCtx(
    { roomKey: 'roomkey123', callId: 'call-abc', target: 'peerB' },
    () => { called = true }
  )
  handleCallSignal(ctx)
  assert.equal(called, false)
})

test('no-op for unknown roomKey', () => {
  let called = false
  const ctx = makeCtx(
    { roomKey: 'no-such-room', callId: 'call-abc', target: 'peerB', signal: { kind: 'peerjs' } },
    () => { called = true }
  )
  handleCallSignal(ctx)
  assert.equal(called, false)
})

test('channelId defaults to general when omitted', () => {
  let payload: Record<string, unknown> = {}
  const ctx = makeCtx(
    { roomKey: 'roomkey123', callId: 'call-abc', target: 'peerB', signal: { kind: 'peerjs' } },
    (_, p) => { payload = p }
  )
  handleCallSignal(ctx)
  assert.equal(payload.channelId, 'general')
})

test('dmKey is null when not provided', () => {
  let payload: Record<string, unknown> = {}
  const ctx = makeCtx(
    { roomKey: 'roomkey123', callId: 'call-abc', target: 'peerB', signal: { kind: 'peerjs' } },
    (_, p) => { payload = p }
  )
  handleCallSignal(ctx)
  assert.equal(payload.dmKey, null)
})

test('dmKey is passed through when provided', () => {
  let payload: Record<string, unknown> = {}
  const ctx = makeCtx(
    { roomKey: 'roomkey123', callId: 'call-abc', target: 'peerB', signal: { kind: 'peerjs' }, dmKey: 'dm-key-xyz' },
    (_, p) => { payload = p }
  )
  handleCallSignal(ctx)
  assert.equal(payload.dmKey, 'dm-key-xyz')
})

// ── sendCallSignal ────────────────────────────────────────────────────────────

test('sendCallSignal serializes payload and delivers to the target socket', () => {
  const q = makeSignalingInstance()
  const socket = {}
  let received: Record<string, unknown> = {}
  q._peersByKey.set('peer-bob', new Set([socket]))
  q._callSignalChannelsBySocket.set(socket, makeChannel(buf => { received = JSON.parse(buf.toString()) }))

  q.sendCallSignal('peer-bob', { callId: 'call-1', signal: { kind: 'peerjs' } })

  assert.equal(received.callId, 'call-1')
  assert.deepEqual(received.signal, { kind: 'peerjs' })
})

test('sendCallSignal is a no-op for an unknown target peer', () => {
  const q = makeSignalingInstance()
  // _peersByKey is empty — target not connected
  assert.doesNotThrow(() => q.sendCallSignal('ghost', { callId: 'call-1', signal: {} }))
})

test('sendCallSignal sends to all sockets when a peer has multiple connections', () => {
  const q = makeSignalingInstance()
  const socket1 = {}
  const socket2 = {}
  const delivered: string[] = []
  q._peersByKey.set('peer-bob', new Set([socket1, socket2]))
  q._callSignalChannelsBySocket.set(socket1, makeChannel(() => delivered.push('s1')))
  q._callSignalChannelsBySocket.set(socket2, makeChannel(() => delivered.push('s2')))

  q.sendCallSignal('peer-bob', { callId: 'call-1', signal: {} })

  assert.equal(delivered.length, 2)
  assert.ok(delivered.includes('s1'))
  assert.ok(delivered.includes('s2'))
})

test('sendCallSignal skips sockets with no Protomux channel', () => {
  const q = makeSignalingInstance()
  const socket = {}
  q._peersByKey.set('peer-bob', new Set([socket]))
  // no entry in _callSignalChannelsBySocket
  assert.doesNotThrow(() => q.sendCallSignal('peer-bob', { callId: 'call-1', signal: {} }))
})

test('sendCallSignal continues to remaining sockets when one channel throws', () => {
  const q = makeSignalingInstance()
  const socket1 = {}
  const socket2 = {}
  let socket2Delivered = false
  q._peersByKey.set('peer-bob', new Set([socket1, socket2]))
  q._callSignalChannelsBySocket.set(socket1, makeChannel(() => { throw new Error('channel closed') }))
  q._callSignalChannelsBySocket.set(socket2, makeChannel(() => { socket2Delivered = true }))

  assert.doesNotThrow(() => q.sendCallSignal('peer-bob', { callId: 'call-1', signal: {} }))
  assert.equal(socket2Delivered, true)
})
