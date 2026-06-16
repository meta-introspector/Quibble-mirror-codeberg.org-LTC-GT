import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reorderCodecs, VIDEO_CODEC_ORDER, AUDIO_CODEC_ORDER } from '../../lib/peerjs-bridge.js'

const mimes = (codecs: { mimeType: string }[]) => codecs.map((c) => c.mimeType)

test('video codecs are reordered AV1 > VP9 > VP8, others last', () => {
  const input = [
    { mimeType: 'video/VP8' },
    { mimeType: 'video/H264' },
    { mimeType: 'video/VP9' },
    { mimeType: 'video/AV1' }
  ]
  assert.deepEqual(mimes(reorderCodecs(input, VIDEO_CODEC_ORDER)), ['video/AV1', 'video/VP9', 'video/VP8', 'video/H264'])
})

test('audio codecs put Opus first', () => {
  const input = [{ mimeType: 'audio/PCMU' }, { mimeType: 'audio/opus' }, { mimeType: 'audio/G722' }]
  assert.equal(reorderCodecs(input, AUDIO_CODEC_ORDER)[0].mimeType, 'audio/opus')
})

test('AV1 absence is a graceful no-op (fallback to VP9/VP8)', () => {
  const input = [{ mimeType: 'video/VP8' }, { mimeType: 'video/VP9' }]
  assert.deepEqual(mimes(reorderCodecs(input, VIDEO_CODEC_ORDER)), ['video/VP9', 'video/VP8'])
})

test('matching is case-insensitive and order is stable for unranked codecs', () => {
  const input = [{ mimeType: 'video/h264' }, { mimeType: 'video/rtx' }, { mimeType: 'video/av1' }]
  assert.deepEqual(mimes(reorderCodecs(input, VIDEO_CODEC_ORDER)), ['video/av1', 'video/h264', 'video/rtx'])
})

test('an empty codec list is handled', () => {
  assert.deepEqual(reorderCodecs([], VIDEO_CODEC_ORDER), [])
})
