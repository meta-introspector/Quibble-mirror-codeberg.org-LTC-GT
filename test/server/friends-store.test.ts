import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFriendsStore } from '../../server/friends/store.js'

function makeStore () {
  const dir = mkdtempSync(join(tmpdir(), 'quibble-friends-'))
  const store = createFriendsStore({ dir } as unknown as Identity)
  return { store, dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

const KEY = 'a'.repeat(64)

test('saveFriend adds a friend and loadFriends returns it', () => {
  const { store, cleanup } = makeStore()
  try {
    store.saveFriend(KEY, 'Bob', 'avatar-data')
    const friends = store.loadFriends()
    assert.equal(friends.length, 1)
    assert.equal(friends[0].key, KEY)
    assert.equal(friends[0].name, 'Bob')
    assert.equal(friends[0].avatar, 'avatar-data')
  } finally { cleanup() }
})

test('saveFriend updates name/avatar of an existing friend without duplicating', () => {
  const { store, cleanup } = makeStore()
  try {
    store.saveFriend(KEY, 'Bob', 'v1')
    store.saveFriend(KEY, 'Bobby', 'v2')
    const friends = store.loadFriends()
    assert.equal(friends.length, 1)
    assert.equal(friends[0].name, 'Bobby')
    assert.equal(friends[0].avatar, 'v2')
  } finally { cleanup() }
})

test('removeFriend hard-deletes and returns the removed entry (snapshot source)', () => {
  const { store, cleanup } = makeStore()
  try {
    store.saveFriend(KEY, 'Bob', 'avatar-data')
    const removed = store.removeFriend(KEY)
    // The returned entry is what removal snapshots onto the room record.
    assert.ok(removed)
    assert.equal(removed!.name, 'Bob')
    assert.equal(removed!.avatar, 'avatar-data')
    // Hard delete: no tombstone left behind.
    assert.equal(store.loadFriends().length, 0)
  } finally { cleanup() }
})

test('removeFriend returns null for an unknown key', () => {
  const { store, cleanup } = makeStore()
  try {
    assert.equal(store.removeFriend(KEY), null)
  } finally { cleanup() }
})

test('a removed friend can be re-added (no lingering removed state)', () => {
  const { store, cleanup } = makeStore()
  try {
    store.saveFriend(KEY, 'Bob', 'v1')
    store.removeFriend(KEY)
    store.saveFriend(KEY, 'Bob', 'v2')
    const friends = store.loadFriends()
    assert.equal(friends.length, 1)
    assert.equal(friends[0].avatar, 'v2')
  } finally { cleanup() }
})

test('friends.json never persists a removed/tombstone flag', () => {
  const { store, dir, cleanup } = makeStore()
  try {
    store.saveFriend(KEY, 'Bob', 'v1')
    store.removeFriend(KEY)
    store.saveFriend(KEY, 'Bob', 'v2')
    const raw = readFileSync(join(dir, 'friends.json'), 'utf-8')
    assert.equal(existsSync(join(dir, 'friends.json')), true)
    assert.equal(raw.includes('removed'), false)
  } finally { cleanup() }
})
