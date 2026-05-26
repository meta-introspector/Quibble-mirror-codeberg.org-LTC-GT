import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type FriendEntry = { key: string; name: string }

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

  function saveFriend (key: string, name: string) {
    const friends = loadFriends()
    const idx = friends.findIndex(f => f.key === key)
    if (idx >= 0) {
      friends[idx] = { key, name: name || friends[idx].name }
    } else {
      friends.push({ key, name: name || key.slice(0, 8) })
    }
    writeFileSync(friendsPath, JSON.stringify(friends, null, 2))
  }

  return { friendsPath, loadFriends, saveFriend }
}
