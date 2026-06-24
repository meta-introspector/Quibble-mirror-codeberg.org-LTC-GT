/**
 * WebSocket handlers for notification preferences.
 * Covers muting and unmuting rooms and users.
 */

import type { PipelineContext } from '../context.js'

/** Sends the current notification preferences to the client. */
export function handleGetPreferences (ctx: PipelineContext) {
  const { ws, loadPreferences } = ctx
  const preferences = loadPreferences()
  ws.send(JSON.stringify({ type: 'preferences', preferences }))
}

/** Adds a room key to the muted rooms list. */
export function handleMuteRoom (ctx: PipelineContext) {
  const { ws, msg, muteRoom } = ctx
  const roomKey = String(msg.roomKey || '').trim()
  if (!roomKey) return
  const preferences = muteRoom(roomKey)
  ws.send(JSON.stringify({ type: 'preferences-updated', preferences }))
}

/** Removes a room key from the muted rooms list. */
export function handleUnmuteRoom (ctx: PipelineContext) {
  const { ws, msg, unmuteRoom } = ctx
  const roomKey = String(msg.roomKey || '').trim()
  if (!roomKey) return
  const preferences = unmuteRoom(roomKey)
  ws.send(JSON.stringify({ type: 'preferences-updated', preferences }))
}

/** Adds a peer key to the muted users list. */
export function handleMuteUser (ctx: PipelineContext) {
  const { ws, msg, muteUser } = ctx
  const peerKey = String(msg.peerKey || '').trim()
  if (!peerKey) return
  const preferences = muteUser(peerKey)
  ws.send(JSON.stringify({ type: 'preferences-updated', preferences }))
}

/** Removes a peer key from the muted users list. */
export function handleUnmuteUser (ctx: PipelineContext) {
  const { ws, msg, unmuteUser } = ctx
  const peerKey = String(msg.peerKey || '').trim()
  if (!peerKey) return
  const preferences = unmuteUser(peerKey)
  ws.send(JSON.stringify({ type: 'preferences-updated', preferences }))
}