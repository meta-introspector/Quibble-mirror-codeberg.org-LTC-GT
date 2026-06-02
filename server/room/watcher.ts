/**
 * Subscribes WebSocket connections to live room updates.
 * Pushes incoming room messages and permission changes to connected clients.
 */

import type { WebSocket } from 'ws'
import type { Room } from '../../lib/room.js'

export function createRoomWatcher () {
  const roomWatchers = new Map<string, Set<{ ws: WebSocket | null; unsub: (() => void) | null }>>()

  function startWatching (room: Room, keyHex: string, ws: WebSocket) {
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
