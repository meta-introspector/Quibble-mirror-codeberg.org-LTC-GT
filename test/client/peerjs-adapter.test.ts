import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toCallSignal, inboundForLocal, type PeerjsSignal } from '../../lib/peerjs-bridge.js'

test('outbound PeerJS message is wrapped for the DHT call-signal channel', () => {
  const signal = toCallSignal({ type: 'OFFER', dst: 'peerB', payload: { sdp: 'x' } }, 'peerA')
  assert.equal(signal.kind, 'peerjs')
  assert.equal(signal.from, 'peerA')
  assert.equal(signal.to, 'peerB')
  assert.equal(signal.pj.type, 'OFFER')
})

test('an inbound signal addressed to us is delivered with src stamped', () => {
  const signal: PeerjsSignal = { kind: 'peerjs', from: 'peerA', to: 'me', pj: { type: 'ANSWER', payload: 1 } }
  const msg = inboundForLocal(signal, 'me')
  assert.ok(msg)
  assert.equal(msg?.type, 'ANSWER')
  assert.equal(msg?.src, 'peerA')
})

test('a signal addressed to another peer is dropped', () => {
  const signal: PeerjsSignal = { kind: 'peerjs', from: 'peerA', to: 'peerC', pj: { type: 'OFFER' } }
  assert.equal(inboundForLocal(signal, 'me'), null)
})

test('our own signal is ignored', () => {
  const signal: PeerjsSignal = { kind: 'peerjs', from: 'me', to: 'peerB', pj: { type: 'OFFER' } }
  assert.equal(inboundForLocal(signal, 'me'), null)
})

test('a broadcast signal with no explicit target is delivered', () => {
  const signal: PeerjsSignal = { kind: 'peerjs', from: 'peerA', to: '', pj: { type: 'OFFER' } }
  assert.ok(inboundForLocal(signal, 'me'))
})

test('a non-peerjs signal is ignored', () => {
  assert.equal(inboundForLocal({ kind: 'other' } as unknown as PeerjsSignal, 'me'), null)
  assert.equal(inboundForLocal(null, 'me'), null)
})
