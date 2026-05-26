import b4a from 'b4a'
import type { Room } from '../../lib/room.js'
import { systemMsg } from '../../lib/messages.js'
import { isRoomAdmin, getModerationError, channelIsModOnly } from '../server-room-helpers.js'
import { waitForRoomWritable } from './utils.js'
import type { PipelineContext } from './context.js'

async function ensureWritable (ctx: PipelineContext, room: Room, roomKey: unknown): Promise<boolean> {
  const { ws } = ctx
  if (!room.writable) {
    const became = await waitForRoomWritable(room as Parameters<typeof waitForRoomWritable>[0])
    if (!became) {
      ws.send(JSON.stringify({ type: 'room-permission', roomKey, writable: false }))
      ws.send(JSON.stringify({ type: 'error', code: 'room-not-writable', roomKey, message: 'Writer access has not propagated yet. Please try again in a moment.' }))
      return false
    }
    ws.send(JSON.stringify({ type: 'room-permission', roomKey, writable: true }))
  }
  return true
}

export async function handleStartCall (ctx: PipelineContext) {
  const { ws, quibble, identity, getActiveCall, setActiveCall, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.callId || !msg.mode) return

  if (!(await ensureWritable(ctx, room, msg.roomKey))) return

  const channelId = String(msg.channelId || 'general')
  const dmKey = msg.dmKey ? String(msg.dmKey) : null
  const scope = String(msg.scope || (dmKey ? 'dm' : 'text'))
  const senderHex = b4a.toString(identity.publicKey, 'hex')

  const moderationError = await getModerationError(room, senderHex, channelId)
  if (moderationError) {
    ws.send(JSON.stringify({ type: 'error', message: moderationError }))
    return
  }

  if (!dmKey) {
    const modOnly = await channelIsModOnly(room, channelId)
    if (modOnly && !(await isRoomAdmin(room, senderHex))) {
      ws.send(JSON.stringify({ type: 'error', message: 'This channel is restricted to moderators/admins.' }))
      return
    }
  }

  const activeCall = getActiveCall(String(msg.roomKey), scope, channelId, dmKey)
  if (activeCall && String(activeCall.startedBy || '') !== senderHex) {
    const alreadyMsg = dmKey
      ? 'Call already in progress — this user is already calling you.'
      : 'Call already in progress in this channel.'
    ws.send(JSON.stringify({ type: 'error', message: alreadyMsg }))
    return
  }

  await room.append(systemMsg('call-start', {
    callId: msg.callId,
    mode: msg.mode,
    scope,
    channelId,
    dmKey,
    dmParticipants: Array.isArray(msg.dmParticipants) ? (msg.dmParticipants as unknown[]).map((v: unknown) => String(v)).filter(Boolean) : null,
    peerId: msg.peerId || null
  }, identity))

  setActiveCall(String(msg.roomKey), scope, channelId, dmKey, {
    callId: String(msg.callId),
    startedBy: senderHex,
    startedAt: Date.now()
  })
}

export async function handleJoinCall (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.callId) return

  if (!(await ensureWritable(ctx, room, msg.roomKey))) return

  const channelId = String(msg.channelId || 'general')
  const dmKey = msg.dmKey ? String(msg.dmKey) : null
  const scope = String(msg.scope || (dmKey ? 'dm' : 'text'))
  const senderHex = b4a.toString(identity.publicKey, 'hex')

  const moderationError = await getModerationError(room, senderHex, channelId)
  if (moderationError) {
    ws.send(JSON.stringify({ type: 'error', message: moderationError }))
    return
  }

  if (!dmKey) {
    const modOnly = await channelIsModOnly(room, channelId)
    if (modOnly && !(await isRoomAdmin(room, senderHex))) {
      ws.send(JSON.stringify({ type: 'error', message: 'This channel is restricted to moderators/admins.' }))
      return
    }
  }

  await room.append(systemMsg('call-join', {
    callId: msg.callId,
    mode: msg.mode || 'voice',
    scope,
    channelId,
    dmKey,
    dmParticipants: Array.isArray(msg.dmParticipants) ? (msg.dmParticipants as unknown[]).map((v: unknown) => String(v)).filter(Boolean) : null,
    peerId: msg.peerId || null
  }, identity))
}

export async function handleCallSignal (ctx: PipelineContext) {
  const { quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.callId || !msg.signal) return

  await room.append(systemMsg('call-signal', {
    callId: msg.callId,
    target: msg.target || null,
    signal: msg.signal,
    channelId: msg.channelId || 'general',
    dmKey: msg.dmKey ? String(msg.dmKey) : null
  }, identity))
}

export async function handleEndCall (ctx: PipelineContext) {
  const { quibble, identity, clearActiveCallByRoomCallId, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.callId) return

  await room.append(systemMsg('call-end', {
    callId: msg.callId,
    channelId: msg.channelId || 'general',
    dmKey: msg.dmKey ? String(msg.dmKey) : null
  }, identity))

  clearActiveCallByRoomCallId(String(msg.roomKey), String(msg.callId))
}
