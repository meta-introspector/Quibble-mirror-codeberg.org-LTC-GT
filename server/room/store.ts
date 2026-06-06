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

export function createRoomStore (roomsPath: string, quibble: Quibble) {
  function loadPersistedRooms () {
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
          type: (entry?.type === 'dm' ? 'dm' : 'room') as 'room' | 'dm'
        }))
        .filter((entry: { roomKey: string; link: string }) => entry.roomKey && entry.link)
    } catch {
      return []
    }
  }

  function savePersistedRooms (rooms: { roomKey?: string; link?: string; encryptionKey?: string | null; addedAt?: number; type?: 'room' | 'dm' }[]) {
    const clean: { roomKey: string; link: string; encryptionKey: string | null; addedAt: number; type: 'room' | 'dm' }[] = []
    const seen = new Set<string>()
    for (const entry of rooms) {
      const roomKey = String(entry?.roomKey || '').trim()
      const link = String(entry?.link || '').trim()
      if (!roomKey || !link) continue
      const dedupeKey = `${roomKey}:${link}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      clean.push({ roomKey, link, encryptionKey: entry.encryptionKey ?? null, addedAt: Number(entry?.addedAt) || Date.now(), type: entry.type === 'dm' ? 'dm' : 'room' })
    }
    writeFileSync(roomsPath, JSON.stringify({ rooms: clean }, null, 2))
  }

  /** Adds or updates a room entry on disk. Matches on roomKey or invite link. */
  function persistRoom (roomKey: string, link: string, encryptionKey?: string | null, type?: 'room' | 'dm') {
    const key = String(roomKey || '').trim()
    const invite = String(link || '').trim()
    if (!key || !invite) return

    const rooms = loadPersistedRooms()
    const idx = rooms.findIndex((entry: { roomKey: string; link: string }) => entry.roomKey === key || entry.link === invite)
    if (idx >= 0) {
      rooms[idx] = { ...rooms[idx], roomKey: key, link: invite, encryptionKey: encryptionKey ?? rooms[idx].encryptionKey ?? null, addedAt: rooms[idx].addedAt || Date.now(), type: type ?? rooms[idx].type ?? 'room' }
    } else {
      rooms.push({ roomKey: key, link: invite, encryptionKey: encryptionKey ?? null, addedAt: Date.now(), type: type ?? 'room' })
    }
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
        restored.push({ roomKey, link: room.inviteLink!, encryptionKey: entry.encryptionKey ?? null, addedAt: entry.addedAt || Date.now(), type: entry.type ?? 'room' })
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

  return { persistRoom, unpersistRoom, restorePersistedRooms, getRoomType }
}
