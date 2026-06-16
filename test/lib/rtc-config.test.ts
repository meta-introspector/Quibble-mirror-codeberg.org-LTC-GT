import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildIceServers, getStunEntry, STUN_PRESETS, DEFAULT_TURN } from '../../lib/rtc-config.js'

const firstUrl = (server: IceServer) => Array.isArray(server.urls) ? server.urls[0] : server.urls
const turnEntries = (servers: IceServer[]) => servers.filter((s) => firstUrl(s).startsWith('turn:'))

test('default config is Cloudflare STUN plus the shared TURN relay', () => {
  const servers = buildIceServers()
  assert.equal(firstUrl(servers[0]), 'stun:stun.cloudflare.com:3478')
  assert.equal(turnEntries(servers).length, DEFAULT_TURN.length)
})

test('a STUN preset selects that server', () => {
  const servers = buildIceServers({ stunPreset: 'twilio' })
  assert.deepEqual(servers[0], STUN_PRESETS.twilio)
})

test('a custom STUN URL is used verbatim', () => {
  const entry = getStunEntry('custom', 'stun:my.host:3478')
  assert.deepEqual(entry, { urls: 'stun:my.host:3478' })
})

test('a blank custom STUN URL falls back to the default', () => {
  assert.deepEqual(getStunEntry('custom', '   '), STUN_PRESETS.cloudflare)
})

test('a custom TURN server replaces the default relay', () => {
  const servers = buildIceServers({
    turnUrl: 'turn:my.relay:3478',
    turnUsername: 'user',
    turnCredential: 'secret'
  })
  const turns = turnEntries(servers)
  assert.equal(turns.length, 1)
  assert.deepEqual(turns[0], { urls: 'turn:my.relay:3478', username: 'user', credential: 'secret' })
})

test('a blank custom TURN URL keeps the default relay', () => {
  const servers = buildIceServers({ turnUrl: '   ' })
  assert.equal(turnEntries(servers).length, DEFAULT_TURN.length)
})

test('an explicit custom list is returned verbatim', () => {
  const custom: IceServer[] = [{ urls: 'stun:only.this:3478' }]
  assert.deepEqual(buildIceServers({ custom }), custom)
})
