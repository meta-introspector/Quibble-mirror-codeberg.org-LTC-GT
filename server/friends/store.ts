/**
 * Friends store — the single home of the friendship lifecycle, persisted to
 * a JSON file inside the identity directory.
 *
 * Modeled as a state machine: none → pending-out | pending-in → friend.
 * The API is transitions, not setters — every method validates the current
 * status, so illegal moves (and the bugs they enabled: unsolicited accepts,
 * stranger profile-inserts) are unrepresentable rather than checked ad hoc.
 *
 * The DM room link is NOT here: rooms.json owns friendKey/peerName/peerAvatar
 * because the conversation outlives the friendship.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'


export type FriendStatus = 'pending-out' | 'pending-in' | 'friend' | 'blocked'

export type FriendEntry = {
  key: string
  status: FriendStatus
  name: string
  avatar?: string | null
  dmKey?: string
  updatedAt: number
}

export type FriendsStore = ReturnType<typeof createFriendsStore>

export function createFriendsStore (identity: Identity) {
  const friendsPath = join(identity.dir!, 'friends.json')

  function loadAll (): FriendEntry[] {
    try {
      if (existsSync(friendsPath)) {
        const parsed = JSON.parse(readFileSync(friendsPath, 'utf-8'))
        if (Array.isArray(parsed)) {
          return parsed.filter(e => e?.key && typeof e.status === 'string')
        }
      }
    } catch {}
    return []
  }

  function saveAll (entries: FriendEntry[]) {
    writeFileSync(friendsPath, JSON.stringify(entries, null, 2))
  }

  // ─── Reads ──────────────────────────────────────────────────────────────

  function get (key: string): FriendEntry | null {
    return loadAll().find(e => e.key === key) ?? null
  }

  function list (status?: FriendStatus): FriendEntry[] {
    const entries = loadAll()
    return status ? entries.filter(e => e.status === status) : entries
  }

  // ─── Transitions ────────────────────────────────────────────────────────

  /** none → pending-out. Refused if any record exists for the key. */
  function requestSent (key: string, name?: string): boolean {
    const entries = loadAll()
    if (entries.some(e => e.key === key)) return false
    entries.push({ key, status: 'pending-out', name: name || key.slice(0, 8), updatedAt: Date.now() })
    saveAll(entries)
    return true
  }

  /**
   * Inbound request. none → pending-in (returns 'pending-in').
   * If we already have a pending-out to them, both sides requested — returns
   * 'crossed' so the caller can auto-accept (the record keeps their profile
   * and dmKey either way). Idempotent for re-flushed duplicates; an existing
   * friendship is never demoted (returns 'friend').
   */
  function requestReceived (key: string, name: string, dmKey?: string | null, avatar?: string | null): 'pending-in' | 'crossed' | 'friend' {
    const entries = loadAll()
    const entry = entries.find(e => e.key === key)

    if (!entry) {
      entries.push({
        key,
        status: 'pending-in',
        name: name || key.slice(0, 8),
        avatar: avatar ?? null,
        ...(dmKey ? { dmKey } : {}),
        updatedAt: Date.now()
      })
      saveAll(entries)
      return 'pending-in'
    }

    // Capture/refresh their profile and dmKey on any existing record.
    entry.name = name || entry.name
    if (avatar !== undefined) entry.avatar = avatar
    if (dmKey) entry.dmKey = dmKey
    entry.updatedAt = Date.now()
    saveAll(entries)

    if (entry.status === 'friend') return 'friend'
    if (entry.status === 'pending-out') return 'crossed'
    return 'pending-in'
  }

  /**
   * Their accept of our request: pending-out → friend.
   * Returns false for any other state — THIS is the authorization gate for
   * inbound accepts: an accept from a key we never requested is unauthorized.
   */
  function accepted (key: string, name?: string, avatar?: string | null): boolean {
    const entries = loadAll()
    const entry = entries.find(e => e.key === key)
    if (entry?.status !== 'pending-out') return false
    entry.status = 'friend'
    if (name) entry.name = name
    if (avatar !== undefined) entry.avatar = avatar
    entry.updatedAt = Date.now()
    saveAll(entries)
    return true
  }

  /** We accepted their request: pending-in → friend. */
  function acceptedByUs (key: string, name?: string, avatar?: string | null): boolean {
    const entries = loadAll()
    const entry = entries.find(e => e.key === key)
    if (entry?.status !== 'pending-in') return false
    entry.status = 'friend'
    if (name) entry.name = name
    if (avatar !== undefined) entry.avatar = avatar
    entry.updatedAt = Date.now()
    saveAll(entries)
    return true
  }

  function deleteIfStatus (key: string, status: FriendStatus): boolean {
    const entries = loadAll()
    const idx = entries.findIndex(e => e.key === key && e.status === status)
    if (idx < 0) return false
    entries.splice(idx, 1)
    saveAll(entries)
    return true
  }

  /** They declined our request: pending-out → gone. */
  function declined (key: string): boolean { return deleteIfStatus(key, 'pending-out') }

  /** We declined their request: pending-in → gone. */
  function declinedByUs (key: string): boolean { return deleteIfStatus(key, 'pending-in') }

  /** We cancelled our request: pending-out → gone. */
  function cancelled (key: string): boolean { return deleteIfStatus(key, 'pending-out') }

  /** They cancelled their request: pending-in → gone. */
  function cancelledByPeer (key: string): boolean { return deleteIfStatus(key, 'pending-in') }

  /**
   * Unfriend (either side): friend → gone. Returns the removed entry so the
   * caller can snapshot name/avatar onto the DM room record.
   */
  function removed (key: string): FriendEntry | null {
    const entries = loadAll()
    const idx = entries.findIndex(e => e.key === key && e.status === 'friend')
    if (idx < 0) return null
    const [entry] = entries.splice(idx, 1)
    saveAll(entries)
    return entry
  }

  /** Profile update from the peer. Updates an EXISTING record only — never creates. */
  function profileSeen (key: string, name?: string, avatar?: string | null): boolean {
    const entries = loadAll()
    const entry = entries.find(e => e.key === key)
    if (!entry) return false
    if (name) entry.name = name
    if (avatar !== undefined) entry.avatar = avatar
    entry.updatedAt = Date.now()
    saveAll(entries)
    return true
  }

  // ─── Pending friend-message outbox persistence (transport, unchanged) ───

  const pendingPath = join(identity.dir!, 'pending-friend-messages.json')

  function loadPendingFriendMessages (): Map<string, Buffer[]> {
    try {
      if (existsSync(pendingPath)) {
        const raw = JSON.parse(readFileSync(pendingPath, 'utf-8'))
        const map = new Map<string, Buffer[]>()
        for (const [key, hexBufs] of Object.entries(raw)) {
          if (Array.isArray(hexBufs)) {
            map.set(key, (hexBufs as string[]).map(h => Buffer.from(h, 'hex')))
          }
        }
        return map
      }
    } catch {}
    return new Map()
  }

  function savePendingFriendMessages (data: Map<string, Buffer[]>) {
    const obj: Record<string, string[]> = {}
    for (const [key, bufs] of data) {
      if (bufs.length) obj[key] = bufs.map(b => b.toString('hex'))
    }
    writeFileSync(pendingPath, JSON.stringify(obj, null, 2))
  }

  // ─── Replay-guard timestamp persistence (transport) ─────────────────────

  const timestampsPath = join(identity.dir!, 'friend-message-timestamps.json')

  /** Highest processed friend-message timestamp per peer; replay guard state. */
  function loadFriendMessageTimestamps (): Map<string, number> {
    try {
      if (existsSync(timestampsPath)) {
        const raw = JSON.parse(readFileSync(timestampsPath, 'utf-8'))
        const map = new Map<string, number>()
        for (const [key, ts] of Object.entries(raw)) {
          if (typeof ts === 'number') map.set(key, ts)
        }
        return map
      }
    } catch {}
    return new Map()
  }

  function saveFriendMessageTimestamps (data: Map<string, number>) {
    writeFileSync(timestampsPath, JSON.stringify(Object.fromEntries(data), null, 2))
  }

  return {
    friendsPath,
    // state machine
    get,
    list,
    requestSent,
    requestReceived,
    accepted,
    acceptedByUs,
    declined,
    declinedByUs,
    cancelled,
    cancelledByPeer,
    removed,
    profileSeen,
    // transport persistence
    loadPendingFriendMessages,
    savePendingFriendMessages,
    loadFriendMessageTimestamps,
    saveFriendMessageTimestamps
  }
}
