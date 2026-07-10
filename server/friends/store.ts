/**
 * Persists the local friends list to a JSON file inside the identity directory.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// The DM room link lives on the room record (rooms.json `friendKey`), not
// here: the room outlives the friendship, so removal can be a real delete.
export type FriendEntry = { key: string; name: string; avatar?: string | null }

export function createFriendsStore (identity: Identity) {
  const friendsPath = join(identity.dir!, 'friends.json')

  function loadFriends (): FriendEntry[] {
    try {
      if (existsSync(friendsPath)) {
        const parsed = JSON.parse(readFileSync(friendsPath, 'utf-8'))
        if (Array.isArray(parsed)) return parsed.filter(e => e?.key && e?.name)
      }
    } catch {}
    return []
  }

  function saveFriend (key: string, name: string, avatar?: string | null) {
    const friends = loadFriends()
    const idx = friends.findIndex(f => f.key === key)
    if (idx >= 0) {
      friends[idx] = {
        ...friends[idx],
        key,
        name: name || friends[idx].name,
        ...(avatar !== undefined ? { avatar: avatar || null } : {})
      }
    } else {
      friends.push({
        key,
        name: name || key.slice(0, 8),
        ...(avatar !== undefined ? { avatar: avatar || null } : {})
      })
    }
    writeFileSync(friendsPath, JSON.stringify(friends, null, 2))
  }

  function removeFriend (key: string): FriendEntry | null {
    const friends = loadFriends()
    const idx = friends.findIndex(f => f.key === key)
    if (idx < 0) return null
    const [removed] = friends.splice(idx, 1)
    writeFileSync(friendsPath, JSON.stringify(friends, null, 2))
    return removed
  }

  const outgoingPath = join(identity.dir!, 'outgoing-friend-requests.json')

  /** Keys we have sent a friend-request to; authorizes inbound friend-accepts. */
  function loadOutgoingFriendRequests (): string[] {
    try {
      if (existsSync(outgoingPath)) {
        const parsed = JSON.parse(readFileSync(outgoingPath, 'utf-8'))
        if (Array.isArray(parsed)) return parsed.filter(k => typeof k === 'string')
      }
    } catch {}
    return []
  }

  function saveOutgoingFriendRequests (keys: Iterable<string>) {
    writeFileSync(outgoingPath, JSON.stringify([...keys], null, 2))
  }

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

  return { friendsPath, loadFriends, saveFriend, removeFriend, loadPendingFriendMessages, savePendingFriendMessages, loadOutgoingFriendRequests, saveOutgoingFriendRequests }
}
