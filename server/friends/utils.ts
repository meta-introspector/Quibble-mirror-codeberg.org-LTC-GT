/**
 * Pure utility functions for querying a friends list.
 */

import type { FriendEntry } from './store.js'

export function getFriend (friends: FriendEntry[], key: string): FriendEntry | null {
  return friends.find(f => f.key === key) ?? null
}

export function hasFriend (friends: FriendEntry[], key: string): boolean {
  return friends.some(f => f.key === key)
}
