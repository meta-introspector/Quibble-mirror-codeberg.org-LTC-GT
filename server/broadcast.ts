/**
 * Broadcast utilities for pushing messages to all connected WebSocket clients.
 *
 * broadcast — sends any message to every open connection.
 * broadcastSwarmStats — sends a snapshot of current P2P connection and room state.
 */

import type { WebSocketServer } from 'ws'
import type { Quibble } from '../lib/quibble.js'

export function createBroadcaster (wss: WebSocketServer, quibble: Quibble) {
  /** Serialises msg to JSON and sends it to every currently open WebSocket connection. */
  function broadcast (msg: Record<string, unknown>) {
    const data = JSON.stringify(msg)
    for (const ws of wss.clients) {
      try { ws.send(data) } catch {}
    }
  }

  /** Sends a swarm-stats snapshot — peer connection count, room count, and active writers per room. */
  function broadcastSwarmStats () {
    const connections = quibble.swarm.connections?.size ?? 0
    const rooms = quibble.rooms.size
    const writers = new Map()
    for (const [key, room] of quibble.rooms) {
      writers.set(key, room.base?.activeWriters ?? 0)
    }
    broadcast({ type: 'swarm-stats', connections, rooms, writers: Object.fromEntries(writers) })
  }

  return { broadcast, broadcastSwarmStats }
}
