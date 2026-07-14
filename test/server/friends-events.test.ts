import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import b4a from 'b4a'
import { createFriendsStore } from '../../server/friends/store.js'
import { handleFriendMessageEvent, type FriendEventOpts } from '../../server/friends/events.js'
import type { Quibble } from '../../lib/quibble.js'
import type { Profile } from '../../server/context.js'

const require = createRequire(import.meta.url)
const sodium = require('sodium-universal')

const LOW_KEY = '1'.repeat(64)   // lexicographically below any real hex key start? kept explicit below
const PEER_DM_KEY = 'd'.repeat(64)

function boxSecretKey () {
  const pk = b4a.allocUnsafe(sodium.crypto_box_PUBLICKEYBYTES)
  const sk = b4a.allocUnsafe(sodium.crypto_box_SECRETKEYBYTES)
  sodium.crypto_box_keypair(pk, sk)
  return sk
}

/**
 * Real friends store in a temp dir + a stubbed Quibble capturing transport
 * calls. `ownKeyHex` controls the crossed-request tiebreak.
 */
function makeHarness (ownKeyHex: string) {
  const dir = mkdtempSync(join(tmpdir(), 'quibble-friend-events-'))
  const friends = createFriendsStore({ dir } as unknown as Identity)

  const calls = { joined: [] as string[], acked: [] as string[], acceptsSent: [] as string[], created: 0 }
  const fakeRoom = { key: b4a.from('9'.repeat(64), 'hex'), inviteLink: 'pear://quibble/fake' }
  const quibble = {
    rooms: new Map(),
    joinRoom: async (link: string) => { calls.joined.push(link); return fakeRoom },
    createRoom: async () => { calls.created++; return fakeRoom },
    registerDmRoom: () => {},
    sendFriendAck: (key: string) => calls.acked.push(key),
    sendFriendAccept: (key: string) => calls.acceptsSent.push(key)
  } as unknown as Quibble

  const broadcasts: Record<string, unknown>[] = []
  const peerProfileUpdates: string[] = []
  const opts: FriendEventOpts = {
    quibble,
    identity: { publicKey: b4a.from(ownKeyHex, 'hex'), dmSecretKey: boxSecretKey(), name: 'me' } as unknown as Identity,
    friends,
    getDmRoomForFriend: () => null,
    persistRoom: () => {},
    updateDmPeerProfile: (key) => peerProfileUpdates.push(key),
    loadProfile: () => ({ avatar: null } as unknown as Profile),
    broadcast: (msg) => broadcasts.push(msg)
  }

  return { friends, opts, calls, broadcasts, peerProfileUpdates, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

const OWN = '5'.repeat(64)
const PEER = '8'.repeat(64) // higher than OWN → we are the tiebreak winner in crossed tests

test('unsolicited friend-accept is unauthorized: no friend created, no room joined', async () => {
  const h = makeHarness(OWN)
  try {
    await handleFriendMessageEvent({ type: 'friend-accept', fromKey: PEER, fromName: 'Mallory', dmRoomLink: 'pear://quibble/evil' }, h.opts)
    assert.equal(h.friends.get(PEER), null)
    assert.equal(h.calls.joined.length, 0)
    assert.equal(h.broadcasts.length, 0)
  } finally { h.cleanup() }
})

test('accept for a request we sent becomes a friendship and is acked', async () => {
  const h = makeHarness(OWN)
  try {
    h.friends.requestSent(PEER)
    await handleFriendMessageEvent({ type: 'friend-accept', fromKey: PEER, fromName: 'Bob', dmRoomLink: 'pear://quibble/dm', _derivedEncKey: null }, h.opts)
    assert.equal(h.friends.get(PEER)?.status, 'friend')
    assert.deepEqual(h.calls.joined, ['pear://quibble/dm'])
    assert.deepEqual(h.calls.acked, [PEER])
    assert.equal(h.broadcasts[0]?.type, 'friend-updated')
  } finally { h.cleanup() }
})

test('incoming request creates pending-in and broadcasts it', async () => {
  const h = makeHarness(OWN)
  try {
    await handleFriendMessageEvent({ type: 'friend-request', fromKey: PEER, fromName: 'Bob', dmKey: PEER_DM_KEY }, h.opts)
    assert.equal(h.friends.get(PEER)?.status, 'pending-in')
    assert.equal(h.broadcasts[0]?.type, 'friend-updated')
  } finally { h.cleanup() }
})

test('crossed requests: the lower key auto-accepts and creates exactly one room', async () => {
  const h = makeHarness(OWN) // OWN (5…) < PEER (8…): we auto-accept
  try {
    h.friends.requestSent(PEER)
    await handleFriendMessageEvent({ type: 'friend-request', fromKey: PEER, fromName: 'Bob', dmKey: PEER_DM_KEY }, h.opts)
    assert.equal(h.friends.get(PEER)?.status, 'friend')
    assert.equal(h.calls.created, 1)
    assert.deepEqual(h.calls.acceptsSent, [PEER])
  } finally { h.cleanup() }
})

test('crossed requests: the higher key waits (no accept, still pending-out)', async () => {
  const h = makeHarness(PEER) // we are 8…, requester LOW is 1… < us: we wait
  try {
    h.friends.requestSent(LOW_KEY)
    await handleFriendMessageEvent({ type: 'friend-request', fromKey: LOW_KEY, fromName: 'Alice', dmKey: PEER_DM_KEY }, h.opts)
    assert.equal(h.friends.get(LOW_KEY)?.status, 'pending-out')
    assert.equal(h.calls.created, 0)
    assert.equal(h.calls.acceptsSent.length, 0)
  } finally { h.cleanup() }
})

test('stranger profile-update is ignored — no record created, nothing broadcast', async () => {
  const h = makeHarness(OWN)
  try {
    await handleFriendMessageEvent({ type: 'friend-profile-update', fromKey: PEER, fromName: 'Mallory', fromAvatar: 'pic' }, h.opts)
    assert.equal(h.friends.get(PEER), null)
    assert.equal(h.broadcasts.length, 0)
  } finally { h.cleanup() }
})

test('peer cancel clears our pending-in', async () => {
  const h = makeHarness(OWN)
  try {
    h.friends.requestReceived(PEER, 'Bob', PEER_DM_KEY, null)
    await handleFriendMessageEvent({ type: 'friend-cancel', fromKey: PEER }, h.opts)
    assert.equal(h.friends.get(PEER), null)
    assert.equal(h.broadcasts[0]?.type, 'friend-removed')
  } finally { h.cleanup() }
})

test('peer removal deletes the friendship and snapshots the peer profile onto the room', async () => {
  const h = makeHarness(OWN)
  try {
    h.friends.requestSent(PEER)
    h.friends.accepted(PEER, 'Bob', 'pic')
    await handleFriendMessageEvent({ type: 'friend-removed', fromKey: PEER }, h.opts)
    assert.equal(h.friends.get(PEER), null)
    assert.deepEqual(h.peerProfileUpdates, [PEER])
    assert.equal(h.broadcasts[0]?.type, 'friend-removed')
  } finally { h.cleanup() }
})
