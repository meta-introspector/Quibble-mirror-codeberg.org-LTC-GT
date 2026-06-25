/**
 * Subscribes WebSocket connections to live room updates.
 * Pushes incoming room messages and permission changes to connected clients.
 */

import type { WebSocket } from 'ws'
import type { Room } from '../../lib/room.js'
import type { NotificationEntry } from '../context.js'

type MentionWatcherOpts = {
  getSenderHex: () => string
  getMentionName: () => string
  isRoomMuted: (roomKey: string) => boolean
  isUserMuted: (key: string) => boolean
  loadNotifications: () => NotificationEntry[]
  pushNotification: (type: NotificationEntry['type'], payload: Record<string, unknown>) => NotificationEntry
}

function escapeRegExp (value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function messageMentionsName (text: string, mentionName: string) {
  const name = String(mentionName || '').trim()
  if (!name) return false
  const pattern = new RegExp(`(^|[^\\w])@${escapeRegExp(name)}(?=$|[^\\w])`, 'i')
  return pattern.test(String(text || ''))
}

function hasMentionNotification (notifications: NotificationEntry[], messageId: string) {
  return notifications.some((entry) => entry.type === 'mention' && String(entry.payload?.messageId || '') === messageId)
}

export function createRoomWatcher () {
  const roomWatchers = new Map<string, Set<{ ws: WebSocket | null; unsub: (() => void) | null }>>()

  function startWatching (room: Room, keyHex: string, ws: WebSocket, opts?: MentionWatcherOpts) {
    if (!roomWatchers.has(keyHex)) roomWatchers.set(keyHex, new Set())
    const watchers = roomWatchers.get(keyHex)!

    for (const w of watchers) {
      if (w.ws === ws) return
    }

    const entry: { ws: WebSocket | null; unsub: (() => void) | null } = { ws: null, unsub: null }

    const unsub = room.watch((msg: RoomMessage, seq: number) => {
      if (ws.readyState !== 1) {
        if (entry.unsub) entry.unsub()
        watchers.delete(entry)
        if (watchers.size === 0) roomWatchers.delete(keyHex)
        return
      }

      if (msg?.type === 'system' && msg?.action === 'add-writer') {
        try {
          ws.send(JSON.stringify({
            type: 'room-permission',
            roomKey: keyHex,
            writable: Boolean(room.writable)
          }))
        } catch {}
      }

      try {
        ws.send(JSON.stringify({
          type: 'message',
          roomKey: keyHex,
          msg: { ...msg, _seq: seq }
        }))
      } catch {}

      if (!opts) return
      if (msg?.type !== 'text') return
      if (!msg?.id || !msg?.text || !msg?.sender) return
      if (opts.isRoomMuted(keyHex)) return

      const senderHex = String(msg.sender)
      if (senderHex === opts.getSenderHex()) return
      if (opts.isUserMuted(senderHex)) return

      const mentionName = opts.getMentionName()
      if (!messageMentionsName(String(msg.text || ''), mentionName)) return

      const messageId = String(msg.id)
      const notifications = opts.loadNotifications()
      if (hasMentionNotification(notifications, messageId)) return

      const mentionNotification = opts.pushNotification('mention', {
        roomKey: keyHex,
        messageId,
        senderKey: senderHex,
        senderName: String(msg.senderName || senderHex.slice(0, 8)),
        text: String(msg.text || '').slice(0, 240),
        timestamp: Number(msg.timestamp) || Date.now(),
        mentionName
      })

      try {
        ws.send(JSON.stringify({ type: 'notifications', notifications: [mentionNotification] }))
      } catch {}
    })

    entry.ws = ws
    entry.unsub = unsub
    watchers.add(entry)
  }

  function stopWatching (keyHex: string, ws: WebSocket) {
    const watchers = roomWatchers.get(keyHex)
    if (!watchers) return
    for (const w of watchers) {
      if (w.ws === ws) {
        if (w.unsub) w.unsub()
        watchers.delete(w)
      }
    }
  }

  function cleanupConnection (ws: WebSocket) {
    for (const [keyHex, watchers] of roomWatchers) {
      for (const w of watchers) {
        if (w.ws === ws) {
          if (w.unsub) w.unsub()
          watchers.delete(w)
        }
      }
      if (watchers.size === 0) roomWatchers.delete(keyHex)
    }
  }

  return { startWatching, stopWatching, cleanupConnection }
}
