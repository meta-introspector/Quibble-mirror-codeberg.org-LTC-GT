import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRoomStore } from '../../server/room/store.js'
import type { Quibble } from '../../lib/quibble.js'

// The functions under test (persistRoom, loadPersistedRooms, getDmRoomForFriend,
// updateDmPeerProfile, unpersistRoom) are pure file I/O and never touch quibble,
// so a stub satisfies the constructor without starting any P2P machinery.
const quibbleStub = {} as unknown as Quibble

function makeStore () {
  const dir = mkdtempSync(join(tmpdir(), 'quibble-rooms-'))
  const store = createRoomStore(join(dir, 'rooms.json'), quibbleStub)
  return { store, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

const FRIEND = 'f'.repeat(64)
const ROOM = 'r'.repeat(64)
const LINK = 'pear://quibble/testlink'

test('persistRoom stores a DM room with friendKey/peerName/peerAvatar', () => {
  const { store, cleanup } = makeStore()
  try {
    store.persistRoom(ROOM, LINK, 'enckey', 'dm', { friendKey: FRIEND, peerName: 'Bob', peerAvatar: 'pic' })
    const rooms = store.loadPersistedRooms()
    assert.equal(rooms.length, 1)
    assert.equal(rooms[0].type, 'dm')
    assert.equal(rooms[0].friendKey, FRIEND)
    assert.equal(rooms[0].peerName, 'Bob')
    assert.equal(rooms[0].peerAvatar, 'pic')
    assert.equal(rooms[0].encryptionKey, 'enckey')
  } finally { cleanup() }
})

test('getDmRoomForFriend finds the DM room by friendKey', () => {
  const { store, cleanup } = makeStore()
  try {
    store.persistRoom(ROOM, LINK, 'enckey', 'dm', { friendKey: FRIEND, peerName: 'Bob' })
    const found = store.getDmRoomForFriend(FRIEND)
    assert.ok(found)
    assert.equal(found!.roomKey, ROOM)
    // This lookup is what re-friending uses to resume the same DM room.
  } finally { cleanup() }
})

test('getDmRoomForFriend returns null for an unknown friend', () => {
  const { store, cleanup } = makeStore()
  try {
    store.persistRoom(ROOM, LINK, 'enckey', 'dm', { friendKey: FRIEND })
    assert.equal(store.getDmRoomForFriend('b'.repeat(64)), null)
  } finally { cleanup() }
})

test('getDmRoomForFriend ignores non-DM rooms with a matching key', () => {
  const { store, cleanup } = makeStore()
  try {
    // A plain room carrying no friendKey must never be matched.
    store.persistRoom(ROOM, LINK, null, 'room')
    assert.equal(store.getDmRoomForFriend(FRIEND), null)
  } finally { cleanup() }
})

test('updateDmPeerProfile refreshes the snapshot on the friend\'s DM room', () => {
  const { store, cleanup } = makeStore()
  try {
    store.persistRoom(ROOM, LINK, 'enckey', 'dm', { friendKey: FRIEND, peerName: 'Bob', peerAvatar: 'old' })
    store.updateDmPeerProfile(FRIEND, 'Bobby', 'new')
    const found = store.getDmRoomForFriend(FRIEND)
    assert.equal(found!.peerName, 'Bobby')
    assert.equal(found!.peerAvatar, 'new')
  } finally { cleanup() }
})

test('a plain (non-DM) room persists with no friendKey', () => {
  const { store, cleanup } = makeStore()
  try {
    store.persistRoom(ROOM, LINK, null, 'room')
    const rooms = store.loadPersistedRooms()
    assert.equal(rooms[0].type, 'room')
    assert.equal(rooms[0].friendKey, null)
  } finally { cleanup() }
})

test('unpersistRoom removes a room entry', () => {
  const { store, cleanup } = makeStore()
  try {
    store.persistRoom(ROOM, LINK, 'enckey', 'dm', { friendKey: FRIEND })
    store.unpersistRoom(ROOM)
    assert.equal(store.loadPersistedRooms().length, 0)
  } finally { cleanup() }
})
