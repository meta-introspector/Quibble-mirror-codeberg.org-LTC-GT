/**
 * Persists joined rooms to a JSON file so they survive process restarts.
 *
 * Each entry stores both the roomKey (hex) and the invite link. The invite
 * link is required because quibble.joinRoom() needs it to reconnect - the
 * roomKey alone is not enough to re-establish the P2P connection on startup.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import b4a from 'b4a'
import type { Quibble } from '../../lib/quibble.js'

/**
 * DM peer info carried on the room entry: the room outlives the friendship
 * (removal keeps the conversation), so the room record — not the friend
 * entry — owns the link to the peer and a display-name/avatar cache.
 */
export type DmPeer = { friendKey: string; peerName?: string | null; peerAvatar?: string | null }

export type PersistedRoom = {
  roomKey: string
  link: string
  encryptionKey: string | null
  addedAt: number
  type: 'room' | 'dm'
  friendKey?: string | null
  peerName?: string | null
  peerAvatar?: string | null
}

export function createRoomStore (roomsPath: string, quibble: Quibble) {
  function loadPersistedRooms (): PersistedRoom[] {
    try {
      if (!existsSync(roomsPath)) return []
      const parsed = JSON.parse(readFileSync(roomsPath, 'utf-8'))
      const rooms = Array.isArray(parsed?.rooms) ? parsed.rooms : []
      return rooms
        .map((entry: Record<string, unknown>) => ({
          roomKey: String(entry?.roomKey || '').trim(),
          link: String(entry?.link || '').trim(),
          encryptionKey: entry?.encryptionKey ? String(entry.encryptionKey).trim() : null,
          addedAt: Number(entry?.addedAt) || Date.now(),
          type: (entry?.type === 'dm' ? 'dm' : 'room') as 'room' | 'dm',
          friendKey: entry?.friendKey ? String(entry.friendKey).trim() : null,
          peerName: entry?.peerName ? String(entry.peerName) : null,
          peerAvatar: entry?.peerAvatar ? String(entry.peerAvatar) : null
        }))
        .filter((entry: { roomKey: string; link: string }) => entry.roomKey && entry.link)
    } catch {
      return []
    }
  }

  function savePersistedRooms (rooms: Partial<PersistedRoom>[]) {
    const clean: PersistedRoom[] = []
    const seen = new Set<string>()
    for (const entry of rooms) {
      const roomKey = String(entry?.roomKey || '').trim()
      const link = String(entry?.link || '').trim()
      if (!roomKey || !link) continue
      const dedupeKey = `${roomKey}:${link}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      clean.push({
        roomKey,
        link,
        encryptionKey: entry.encryptionKey ?? null,
        addedAt: Number(entry?.addedAt) || Date.now(),
        type: entry.type === 'dm' ? 'dm' : 'room',
        friendKey: entry.friendKey ?? null,
        peerName: entry.peerName ?? null,
        peerAvatar: entry.peerAvatar ?? null
      })
    }
    writeFileSync(roomsPath, JSON.stringify({ rooms: clean }, null, 2))
  }

  /** Adds or updates a room entry on disk. Matches on roomKey or invite link. */
  function persistRoom (roomKey: string, link: string, encryptionKey?: string | null, type?: 'room' | 'dm', dmPeer?: DmPeer) {
    const key = String(roomKey || '').trim()
    const invite = String(link || '').trim()
    if (!key || !invite) return

    const rooms = loadPersistedRooms()
    const idx = rooms.findIndex((entry) => entry.roomKey === key || entry.link === invite)
    if (idx >= 0) {
      rooms[idx] = {
        ...rooms[idx],
        roomKey: key,
        link: invite,
        encryptionKey: encryptionKey ?? rooms[idx].encryptionKey ?? null,
        addedAt: rooms[idx].addedAt || Date.now(),
        type: type ?? rooms[idx].type ?? 'room',
        ...(dmPeer ? { friendKey: dmPeer.friendKey, peerName: dmPeer.peerName ?? rooms[idx].peerName ?? null, peerAvatar: dmPeer.peerAvatar ?? rooms[idx].peerAvatar ?? null } : {})
      }
    } else {
      rooms.push({
        roomKey: key,
        link: invite,
        encryptionKey: encryptionKey ?? null,
        addedAt: Date.now(),
        type: type ?? 'room',
        friendKey: dmPeer?.friendKey ?? null,
        peerName: dmPeer?.peerName ?? null,
        peerAvatar: dmPeer?.peerAvatar ?? null
      })
    }
    savePersistedRooms(rooms)
  }

  /** Returns the persisted DM room entry for a friend, if one exists. */
  function getDmRoomForFriend (friendKey: string): PersistedRoom | null {
    const key = String(friendKey || '').trim()
    if (!key) return null
    return loadPersistedRooms().find((e) => e.type === 'dm' && e.friendKey === key) ?? null
  }

  /** Updates the cached peer name/avatar on a friend's DM room entry. */
  function updateDmPeerProfile (friendKey: string, peerName?: string | null, peerAvatar?: string | null) {
    const key = String(friendKey || '').trim()
    if (!key) return
    const rooms = loadPersistedRooms()
    const entry = rooms.find((e) => e.type === 'dm' && e.friendKey === key)
    if (!entry) return
    if (peerName) entry.peerName = peerName
    if (peerAvatar !== undefined) entry.peerAvatar = peerAvatar
    savePersistedRooms(rooms)
  }

  /** Removes a room entry from disk. Matches on roomKey or invite link - either is sufficient. */
  function unpersistRoom (roomKey: string, link: string | null = null) {
    const key = String(roomKey || '').trim()
    const invite = String(link || '').trim()
    if (!key && !invite) return

    const rooms = loadPersistedRooms().filter((entry: { roomKey: string; link: string }) => {
      if (key && entry.roomKey === key) return false
      if (invite && entry.link === invite) return false
      return true
    })
    savePersistedRooms(rooms)
  }

  /** Re-joins all persisted rooms on startup. Skips entries that fail to reconnect. */
  async function restorePersistedRooms () {
    const persisted = loadPersistedRooms()
    if (persisted.length === 0) return

    const restored = []
    for (const entry of persisted) {
      try {
        const encryptionKey = entry.encryptionKey ? b4a.from(entry.encryptionKey, 'hex') : null
        const room = (await quibble.joinRoom(entry.link, { encryptionKey }))!
        const roomKey = b4a.toString(room.key!, 'hex')
        restored.push({ ...entry, roomKey, link: room.inviteLink!, encryptionKey: entry.encryptionKey ?? null, addedAt: entry.addedAt || Date.now(), type: entry.type ?? 'room' })
      } catch (err) {
        console.warn(`Skipping persisted room ${entry.roomKey}: ${(err as Error).message}`)
      }
    }

    savePersistedRooms(restored)
  }

  function getRoomType (roomKey: string): 'room' | 'dm' {
    const rooms = loadPersistedRooms()
    return rooms.find((e: { roomKey: string; type: 'room' | 'dm' }) => e.roomKey === roomKey)?.type ?? 'room'
  }

  return { persistRoom, unpersistRoom, restorePersistedRooms, getRoomType, loadPersistedRooms, getDmRoomForFriend, updateDmPeerProfile }
}
