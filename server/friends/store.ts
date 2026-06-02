/**
 * Persists the local friends list to a JSON file inside the identity directory.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type FriendEntry = { key: string; name: string; dmRoomKey?: string }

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

  function saveFriend (key: string, name: string, dmRoomKey?: string) {
    const friends = loadFriends()
    const idx = friends.findIndex(f => f.key === key)
    if (idx >= 0) {
      friends[idx] = {
        ...friends[idx],
        key,
        name: name || friends[idx].name,
        ...(dmRoomKey ? { dmRoomKey } : {})
      }
    } else {
      friends.push({ key, name: name || key.slice(0, 8), ...(dmRoomKey ? { dmRoomKey } : {}) })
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

  return { friendsPath, loadFriends, saveFriend, removeFriend }
}
