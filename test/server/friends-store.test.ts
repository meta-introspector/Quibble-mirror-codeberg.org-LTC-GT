import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFriendsStore } from '../../server/friends/store.js'

function makeStore () {
  const dir = mkdtempSync(join(tmpdir(), 'quibble-friends-'))
  const store = createFriendsStore({ dir } as unknown as Identity)
  return { store, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

const KEY = 'a'.repeat(64)
const DM_KEY = 'd'.repeat(64)

// ─── requestSent ──────────────────────────────────────────────────────────────

test('requestSent creates a pending-out record', () => {
  const { store, cleanup } = makeStore()
  try {
    assert.equal(store.requestSent(KEY), true)
    assert.equal(store.get(KEY)?.status, 'pending-out')
  } finally { cleanup() }
})

test('requestSent is refused when a friend record already exists', () => {
  const { store, cleanup } = makeStore()
  try {
    store.requestSent(KEY)
    store.accepted(KEY)
    assert.equal(store.requestSent(KEY), false)
    assert.equal(store.get(KEY)?.status, 'friend')
  } finally { cleanup() }
})

// ─── requestReceived ──────────────────────────────────────────────────────────

test('requestReceived creates a pending-in record with the peer profile and dmKey', () => {
  const { store, cleanup } = makeStore()
  try {
    assert.equal(store.requestReceived(KEY, 'Bob', DM_KEY, 'pic'), 'pending-in')
    const entry = store.get(KEY)
    assert.equal(entry?.status, 'pending-in')
    assert.equal(entry?.name, 'Bob')
    assert.equal(entry?.dmKey, DM_KEY)
    assert.equal(entry?.avatar, 'pic')
  } finally { cleanup() }
})

test('requestReceived detects crossed requests (we already have pending-out)', () => {
  const { store, cleanup } = makeStore()
  try {
    store.requestSent(KEY)
    assert.equal(store.requestReceived(KEY, 'Bob', DM_KEY, null), 'crossed')
    // Record keeps their profile/dmKey so the crossed auto-accept can use it.
    assert.equal(store.get(KEY)?.dmKey, DM_KEY)
  } finally { cleanup() }
})

test('requestReceived is idempotent for a repeated request (re-flushed outbox)', () => {
  const { store, cleanup } = makeStore()
  try {
    store.requestReceived(KEY, 'Bob', DM_KEY, null)
    assert.equal(store.requestReceived(KEY, 'Bob', DM_KEY, null), 'pending-in')
    assert.equal(store.list().length, 1)
  } finally { cleanup() }
})

test('requestReceived from an existing friend does not demote the friendship', () => {
  const { store, cleanup } = makeStore()
  try {
    store.requestSent(KEY)
    store.accepted(KEY)
    assert.equal(store.requestReceived(KEY, 'Bob', DM_KEY, null), 'friend')
    assert.equal(store.get(KEY)?.status, 'friend')
  } finally { cleanup() }
})

// ─── accepted (the authorization gate) ────────────────────────────────────────

test('accepted transitions pending-out to friend', () => {
  const { store, cleanup } = makeStore()
  try {
    store.requestSent(KEY)
    assert.equal(store.accepted(KEY, 'Bob', 'pic'), true)
    const entry = store.get(KEY)
    assert.equal(entry?.status, 'friend')
    assert.equal(entry?.name, 'Bob')
    assert.equal(entry?.avatar, 'pic')
  } finally { cleanup() }
})

test('accepted returns false with no record — unsolicited accepts are unauthorized', () => {
  const { store, cleanup } = makeStore()
  try {
    assert.equal(store.accepted(KEY, 'Mallory', null), false)
    assert.equal(store.get(KEY), null)
  } finally { cleanup() }
})

test('accepted returns false for pending-in (they must use acceptedByUs path)', () => {
  const { store, cleanup } = makeStore()
  try {
    store.requestReceived(KEY, 'Bob', DM_KEY, null)
    assert.equal(store.accepted(KEY), false)
    assert.equal(store.get(KEY)?.status, 'pending-in')
  } finally { cleanup() }
})

// ─── acceptedByUs ─────────────────────────────────────────────────────────────

test('acceptedByUs transitions pending-in to friend and keeps dmKey', () => {
  const { store, cleanup } = makeStore()
  try {
    store.requestReceived(KEY, 'Bob', DM_KEY, null)
    assert.equal(store.acceptedByUs(KEY), true)
    assert.equal(store.get(KEY)?.status, 'friend')
    assert.equal(store.get(KEY)?.dmKey, DM_KEY)
  } finally { cleanup() }
})

test('acceptedByUs is refused without a pending-in record', () => {
  const { store, cleanup } = makeStore()
  try {
    assert.equal(store.acceptedByUs(KEY), false)
    store.requestSent(KEY)
    assert.equal(store.acceptedByUs(KEY), false)
  } finally { cleanup() }
})

// ─── decline / cancel / remove ────────────────────────────────────────────────

test('declined removes a pending-out record', () => {
  const { store, cleanup } = makeStore()
  try {
    store.requestSent(KEY)
    assert.equal(store.declined(KEY), true)
    assert.equal(store.get(KEY), null)
  } finally { cleanup() }
})

test('declinedByUs removes a pending-in record', () => {
  const { store, cleanup } = makeStore()
  try {
    store.requestReceived(KEY, 'Bob', DM_KEY, null)
    assert.equal(store.declinedByUs(KEY), true)
    assert.equal(store.get(KEY), null)
  } finally { cleanup() }
})

test('declined does not touch a friend record', () => {
  const { store, cleanup } = makeStore()
  try {
    store.requestSent(KEY)
    store.accepted(KEY)
    assert.equal(store.declined(KEY), false)
    assert.equal(store.get(KEY)?.status, 'friend')
  } finally { cleanup() }
})

test('cancelled removes a pending-out record; cancelledByPeer removes pending-in', () => {
  const { store, cleanup } = makeStore()
  try {
    store.requestSent(KEY)
    assert.equal(store.cancelled(KEY), true)
    assert.equal(store.get(KEY), null)

    store.requestReceived(KEY, 'Bob', DM_KEY, null)
    assert.equal(store.cancelledByPeer(KEY), true)
    assert.equal(store.get(KEY), null)
  } finally { cleanup() }
})

test('removed deletes a friend and returns the entry (snapshot source)', () => {
  const { store, cleanup } = makeStore()
  try {
    store.requestSent(KEY)
    store.accepted(KEY, 'Bob', 'pic')
    const removed = store.removed(KEY)
    assert.equal(removed?.name, 'Bob')
    assert.equal(removed?.avatar, 'pic')
    assert.equal(store.get(KEY), null)
  } finally { cleanup() }
})

test('removed refuses non-friend records', () => {
  const { store, cleanup } = makeStore()
  try {
    store.requestSent(KEY)
    assert.equal(store.removed(KEY), null)
    assert.equal(store.get(KEY)?.status, 'pending-out')
  } finally { cleanup() }
})

// ─── profileSeen ──────────────────────────────────────────────────────────────

test('profileSeen updates an existing record', () => {
  const { store, cleanup } = makeStore()
  try {
    store.requestSent(KEY)
    store.accepted(KEY, 'Bob', null)
    store.profileSeen(KEY, 'Bobby', 'newpic')
    assert.equal(store.get(KEY)?.name, 'Bobby')
    assert.equal(store.get(KEY)?.avatar, 'newpic')
  } finally { cleanup() }
})

test('profileSeen never creates a record — strangers cannot insert themselves', () => {
  const { store, cleanup } = makeStore()
  try {
    store.profileSeen(KEY, 'Mallory', 'pic')
    assert.equal(store.get(KEY), null)
    assert.equal(store.list().length, 0)
  } finally { cleanup() }
})

// ─── list / persistence ───────────────────────────────────────────────────────

test('list filters by status', () => {
  const { store, cleanup } = makeStore()
  try {
    const other = 'b'.repeat(64)
    store.requestSent(KEY)
    store.requestReceived(other, 'Carol', DM_KEY, null)
    assert.equal(store.list('pending-out').length, 1)
    assert.equal(store.list('pending-in').length, 1)
    assert.equal(store.list('friend').length, 0)
    assert.equal(store.list().length, 2)
  } finally { cleanup() }
})

test('records survive a store re-open (restart)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quibble-friends-'))
  try {
    const first = createFriendsStore({ dir } as unknown as Identity)
    first.requestSent(KEY)
    const second = createFriendsStore({ dir } as unknown as Identity)
    assert.equal(second.get(KEY)?.status, 'pending-out')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
