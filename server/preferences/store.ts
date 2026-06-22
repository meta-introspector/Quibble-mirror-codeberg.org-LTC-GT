/**
 * Persists local notification preferences to a JSON file inside the identity directory.
 * Preferences control notification behavior such as muted rooms and muted users.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { NotificationPreferences } from '../context.js'

export function createPreferencesStore (identity: Identity) {
  const preferencesPath = join(identity.dir!, 'preferences.json')

  /** Reads notification preferences from disk. Returns defaults if the file is missing or unreadable. */
  function loadPreferences (): NotificationPreferences {
    try {
      if (existsSync(preferencesPath)) {
        const parsed = JSON.parse(readFileSync(preferencesPath, 'utf-8'))

        return {
          mutedRooms: Array.isArray(parsed?.mutedRooms) ? parsed.mutedRooms : [],
          mutedUsers: Array.isArray(parsed?.mutedUsers) ? parsed.mutedUsers : []
        }
      }
    } catch {}

    return {
      mutedRooms: [],
      mutedUsers: []
    }
  }

  /** Writes the full notification preferences object to disk. */
  function savePreferences (preferences: NotificationPreferences) {
    writeFileSync(preferencesPath, JSON.stringify(preferences, null, 2))
  }

  /** Adds a room key to the muted rooms list. No-op if the room is already muted. */
  function muteRoom (roomKey: string): NotificationPreferences {
    const preferences = loadPreferences()

    if (!preferences.mutedRooms.includes(roomKey)) {
      preferences.mutedRooms.push(roomKey)
      savePreferences(preferences)
    }

    return preferences
  }

  /** Removes a room key from the muted rooms list. No-op if the room is not muted. */
  function unmuteRoom (roomKey: string): NotificationPreferences {
    const preferences = loadPreferences()
    const filtered = preferences.mutedRooms.filter(key => key !== roomKey)

    if (filtered.length === preferences.mutedRooms.length) return preferences

    preferences.mutedRooms = filtered
    savePreferences(preferences)
    return preferences
  }

  /** Adds a peer key to the muted users list. No-op if the user is already muted. */
  function muteUser (peerKey: string): NotificationPreferences {
    const preferences = loadPreferences()

    if (!preferences.mutedUsers.includes(peerKey)) {
      preferences.mutedUsers.push(peerKey)
      savePreferences(preferences)
    }

    return preferences
  }

  /** Removes a peer key from the muted users list. No-op if the user is not muted. */
  function unmuteUser (peerKey: string): NotificationPreferences {
    const preferences = loadPreferences()
    const filtered = preferences.mutedUsers.filter(key => key !== peerKey)

    if (filtered.length === preferences.mutedUsers.length) return preferences

    preferences.mutedUsers = filtered
    savePreferences(preferences)
    return preferences
  }

  /** Returns true if the room key is muted. */
  function isRoomMuted (roomKey: string): boolean {
    return loadPreferences().mutedRooms.includes(roomKey)
  }

  /** Returns true if the peer key is muted. */
  function isUserMuted (peerKey: string): boolean {
    return loadPreferences().mutedUsers.includes(peerKey)
  }

  return {
    preferencesPath,
    loadPreferences,
    savePreferences,
    muteRoom,
    unmuteRoom,
    muteUser,
    unmuteUser,
    isRoomMuted,
    isUserMuted
  }
}