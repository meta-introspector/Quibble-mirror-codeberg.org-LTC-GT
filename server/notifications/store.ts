/**
 * Persists the local notification queue to a JSON file inside the identity directory.
 * Notifications are queued when P2P events arrive while no browser tab is open,
 * then drained to the client on the next WebSocket connect.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { NotificationEntry } from '../context.js'

export function createNotificationsStore (identity: Identity) {
  const notificationsPath = join(identity.dir!, 'notifications.json')

  /** Reads all notifications from disk. Returns an empty array if the file is missing or unreadable. */
  function loadNotifications (): NotificationEntry[] {
    try {
      if (existsSync(notificationsPath)) {
        const parsed = JSON.parse(readFileSync(notificationsPath, 'utf-8'))
        if (Array.isArray(parsed)) return parsed
      }
    } catch {}
    return []
  }

  /** Writes the full notification list to disk. */
  function saveNotifications (entries: NotificationEntry[]) {
    writeFileSync(notificationsPath, JSON.stringify(entries, null, 2))
  }

  /** Creates a new unread notification, appends it to disk, and returns the entry. */
  function pushNotification (type: NotificationEntry['type'], payload: Record<string, unknown>): NotificationEntry {
    const entry: NotificationEntry = {
      id: randomBytes(8).toString('hex'),
      type,
      payload,
      timestamp: Date.now(),
      read: false
    }
    const entries = loadNotifications()
    entries.push(entry)
    saveNotifications(entries)
    return entry
  }

  /** Marks a single notification as read without removing it. */
  function markNotificationRead (id: string) {
    const entries = loadNotifications()
    const entry = entries.find(e => e.id === id)
    if (!entry) return
    entry.read = true
    saveNotifications(entries)
  }

  /** Permanently removes a notification by id. No-op if the id is not found. */
  function dismissNotification (id: string) {
    const entries = loadNotifications()
    const filtered = entries.filter(e => e.id !== id)
    if (filtered.length === entries.length) return
    saveNotifications(filtered)
  }

  /** Marks all unread notifications as read. No-op if all are already read. */
  function markAllNotificationsRead () {
    const entries = loadNotifications()
    if (entries.every(e => e.read)) return
    for (const e of entries) e.read = true
    saveNotifications(entries)
  }

  return {
    notificationsPath,
    loadNotifications,
    pushNotification,
    markNotificationRead,
    dismissNotification,
    markAllNotificationsRead
  }
}
