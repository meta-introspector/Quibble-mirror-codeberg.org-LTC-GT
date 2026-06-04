/**
 * WebSocket handlers for the notification system.
 * Covers marking notifications read and dismissing them.
 */

import type { PipelineContext } from '../context.js'

/** Marks a single notification as read by id. */
export function handleMarkNotificationRead (ctx: PipelineContext) {
  const { ws, msg, markNotificationRead } = ctx
  const id = String(msg.id || '').trim()
  if (!id) return
  markNotificationRead(id)
  ws.send(JSON.stringify({ type: 'notification-read', id }))
}

/** Removes a single notification by id. */
export function handleDismissNotification (ctx: PipelineContext) {
  const { ws, msg, dismissNotification } = ctx
  const id = String(msg.id || '').trim()
  if (!id) return
  dismissNotification(id)
  ws.send(JSON.stringify({ type: 'notification-dismissed', id }))
}

/** Marks all notifications as read. */
export function handleMarkAllNotificationsRead (ctx: PipelineContext) {
  const { ws, markAllNotificationsRead } = ctx
  markAllNotificationsRead()
  ws.send(JSON.stringify({ type: 'notifications-all-read' }))
}
