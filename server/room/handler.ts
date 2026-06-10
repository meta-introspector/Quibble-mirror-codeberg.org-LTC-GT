/**
 * WebSocket handlers for room lifecycle and moderation.
 * Covers creating, joining, leaving, watching, and admin operations.
 */

import b4a from 'b4a'
import { parseLink } from '../../lib/room.js'
import { systemMsg } from '../../lib/messages.js'
import {
  isRoomAdmin,
  getRoomOwner,
  getRoomAdmins,
  getRoomModerationState,
  resolveUserByUsername
} from './utils.js'
import { deterministicRoomEmoji } from './utils.js'
import type { PipelineContext } from '../context.js'

/** Creates a new room, sets up default channels, and starts watching it for live updates. */
export async function handleCreateRoom (ctx: PipelineContext) {
  const { ws, quibble, identity, persistRoom, startWatching, msg } = ctx

  const room = (await quibble.createRoom())!
  const keyHex = b4a.toString(room.key!, 'hex')
  persistRoom(keyHex, room.inviteLink!)

  const name = String(msg.name || '').replace(/\s+/g, ' ').trim().slice(0, 48)
  const emoji = String(msg.emoji || '').trim() || deterministicRoomEmoji(keyHex)
  const imageData = typeof msg.imageData === 'string' && msg.imageData.startsWith('data:image/')
    ? msg.imageData.slice(0, 2_000_000)
    : null

  if (name) await room.append(systemMsg('room-name-set', { name }, identity))

  const roomProfileMsg = systemMsg('room-profile-set', {
    emoji,
    imageData,
    mimeType: imageData ? String(msg.mimeType || 'image/webp') : null
  }, identity)
  await room.append(roomProfileMsg)

  const ownerKey = b4a.toString(identity.publicKey, 'hex')
  await room.append(systemMsg('room-owner-set', { owner: ownerKey, initial: true }, identity))
  await room.append(systemMsg('room-admin-set', { admins: [ownerKey] }, identity))
  await room.append(systemMsg('channel-add', { kind: 'text', id: 'general', name: 'general', modOnly: false }, identity))
  await room.append(systemMsg('channel-add', { kind: 'voice', id: 'voice-general', name: 'General', modOnly: false }, identity))
  await room.append(systemMsg('join', { name: identity.name }, identity))

  ws.send(JSON.stringify({
    type: 'room-created',
    roomKey: keyHex,
    link: room.inviteLink,
    writable: room.writable,
    roomType: 'room'
  }))

  startWatching(room, keyHex)
}

/** Updates the room's emoji and image. Admin only. */
export async function handleSetRoomProfile (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room) return

  const requesterHex = b4a.toString(identity.publicKey, 'hex')
  if (!(await isRoomAdmin(room, requesterHex))) {
    ws.send(JSON.stringify({ type: 'error', message: 'Only room admins can update server profile.' }))
    return
  }

  const emoji = String(msg.emoji || '').trim()
  const imageData = typeof msg.imageData === 'string' && msg.imageData.startsWith('data:image/')
    ? msg.imageData.slice(0, 2_000_000)
    : null

  await room.append(systemMsg('room-profile-set', {
    emoji,
    imageData,
    mimeType: imageData ? String(msg.mimeType || 'image/webp') : null
  }, identity))
}

/** Updates the room's display name. Admin only. */
export async function handleSetRoomName (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room) return

  const requesterHex = b4a.toString(identity.publicKey, 'hex')
  if (!(await isRoomAdmin(room, requesterHex))) {
    ws.send(JSON.stringify({ type: 'error', message: 'Only room admins can update server name.' }))
    return
  }

  const name = String(msg.name || '').replace(/\s+/g, ' ').trim().slice(0, 48)
  if (!name) return

  await room.append(systemMsg('room-name-set', { name }, identity))
}

/** Joins a room by invite link, persists it, and starts watching for live updates. */
export async function handleJoinRoom (ctx: PipelineContext) {
  const { ws, quibble, identity, persistRoom, startWatching, msg } = ctx

  const link = String(msg.link || '')
  let keyHex: string
  try {
    keyHex = b4a.toString(parseLink(link), 'hex')
  } catch {
    ws.send(JSON.stringify({ type: 'error', message: 'Invalid room link.' }))
    return
  }

  const alreadyMember = quibble.rooms.has(keyHex)
  const room = (await quibble.joinRoom(link))!
  persistRoom(keyHex, room.inviteLink!)

  ws.send(JSON.stringify({
    type: 'room-joined',
    roomKey: keyHex,
    link: room.inviteLink!,
    writable: room.writable,
    roomType: 'room'
  }))

  if (!alreadyMember) {
    try {
      await room.append(systemMsg('join', { name: identity.name }, identity))
    } catch {}
  }

  ws.send(JSON.stringify({
    type: 'room-permission',
    roomKey: keyHex,
    writable: room.writable
  }))

  startWatching(room, keyHex)
}

/** Kicks a user from a specific channel or the entire room. Admin only. */
export async function handleKickUserChannel (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.username || !msg.channelId) return

  const requesterHex = b4a.toString(identity.publicKey, 'hex')
  if (!(await isRoomAdmin(room, requesterHex))) {
    ws.send(JSON.stringify({ type: 'error', message: 'Only room admins can kick users.' }))
    return
  }

  const target = await resolveUserByUsername(room, String(msg.username))
  if (!target) {
    ws.send(JSON.stringify({ type: 'error', message: 'User not found for that username.' }))
    return
  }

  const targetChannel = String(msg.channelId)
  if (targetChannel === '__server__') {
    await room.append(systemMsg('room-kick', { targetKey: target.key, targetName: target.name }, identity))
    return
  }

  await room.append(systemMsg('channel-kick', { channelId: targetChannel, targetKey: target.key, targetName: target.name }, identity))
}

/** Permanently bans a user from the room. Admin only. */
export async function handleBanUser (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.username) return

  const requesterHex = b4a.toString(identity.publicKey, 'hex')
  if (!(await isRoomAdmin(room, requesterHex))) {
    ws.send(JSON.stringify({ type: 'error', message: 'Only room admins can ban users.' }))
    return
  }

  const target = await resolveUserByUsername(room, String(msg.username))
  if (!target) {
    ws.send(JSON.stringify({ type: 'error', message: 'User not found for that username.' }))
    return
  }

  await room.append(systemMsg('room-ban', { targetKey: target.key, targetName: target.name }, identity))
}

/** Removes a ban or server kick for a user. Admin only. */
export async function handleUnbanUser (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.username) return

  const requesterHex = b4a.toString(identity.publicKey, 'hex')
  if (!(await isRoomAdmin(room, requesterHex))) {
    ws.send(JSON.stringify({ type: 'error', message: 'Only room admins can unban users.' }))
    return
  }

  const bans = await getRoomModerationState(room)
  const username = String(msg.username).trim().toLowerCase()
  const bannedEntry = [...bans.banNames.entries()].find(([, value]) => value.toLowerCase() === username)
  const kickedEntry = [...(bans.roomKickNames || new Map()).entries()].find(([, value]) => value.toLowerCase() === username)

  if (!bannedEntry && !kickedEntry) {
    ws.send(JSON.stringify({ type: 'error', message: 'No banned or server-kicked user found for that username.' }))
    return
  }

  if (bannedEntry) {
    const [targetKey, targetName] = bannedEntry
    await room.append(systemMsg('room-unban', { targetKey, targetName }, identity))
  }

  if (kickedEntry) {
    const [targetKey, targetName] = kickedEntry
    await room.append(systemMsg('room-unkick', { targetKey, targetName }, identity))
  }
}

/** Updates the admin list for a room. Only the owner can remove existing admins. */
export async function handleSetRoomAdmins (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !Array.isArray(msg.admins)) return

  const requesterHex = b4a.toString(identity.publicKey, 'hex')
  if (!(await isRoomAdmin(room, requesterHex))) {
    ws.send(JSON.stringify({ type: 'error', message: 'Only room admins can update room admins.' }))
    return
  }

  const ownerHex = await getRoomOwner(room)
  const currentAdmins = await getRoomAdmins(room)
  const requesterIsOwner = ownerHex && requesterHex === ownerHex

  let cleanAdmins: string[] | null = [...new Set((msg.admins as unknown[]).map((v: unknown) => String(v).trim()).filter(Boolean) as string[])]
  if (cleanAdmins.length === 0) return

  cleanAdmins = [...new Set([...cleanAdmins, ownerHex].filter((v): v is string => typeof v === 'string' && v.length > 0))]

  if (!requesterIsOwner) {
    for (const admin of currentAdmins) {
      if (!cleanAdmins!.includes(String(admin))) {
        ws.send(JSON.stringify({ type: 'error', message: 'Only the owner can remove existing admins.' }))
        cleanAdmins = null
        break
      }
    }
  }

  if (!cleanAdmins) return

  await room.append(systemMsg('room-admin-set', { admins: cleanAdmins }, identity))
}

/** Transfers room ownership to another member. Owner only. */
export async function handleSetRoomOwner (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.owner) return

  const requesterHex = b4a.toString(identity.publicKey, 'hex')
  const ownerHex = await getRoomOwner(room)
  if (!ownerHex || requesterHex !== ownerHex) {
    ws.send(JSON.stringify({ type: 'error', message: 'Only the owner can transfer ownership.' }))
    return
  }

  const nextOwner = String(msg.owner).trim()
  if (!nextOwner) return

  await room.append(systemMsg('room-owner-set', { owner: nextOwner }, identity))

  const admins = await getRoomAdmins(room)
  admins.add(nextOwner)
  await room.append(systemMsg('room-admin-set', { admins: [...admins] }, identity))
}

/** Disbands a room, appending a disband event and clearing active calls. Owner only. */
export async function handleDisbandRoom (ctx: PipelineContext) {
  const { ws, quibble, identity, clearActiveCallsForRoom, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room) return

  const requesterHex = b4a.toString(identity.publicKey, 'hex')
  const ownerHex = await getRoomOwner(room)
  if (!ownerHex || requesterHex !== ownerHex) {
    ws.send(JSON.stringify({ type: 'error', message: 'Only the owner can disband this room.' }))
    return
  }

  await room.append(systemMsg('room-disband', { by: requesterHex }, identity))
  clearActiveCallsForRoom(String(msg.roomKey))
}

/** Subscribes the current WebSocket connection to live updates from a room. */
export function handleWatchRoom (ctx: PipelineContext) {
  const { quibble, startWatching, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room) return
  startWatching(room, String(msg.roomKey))
}

/** Leaves a room, appends a leave event, unpersists it, and stops watching for updates. */
export async function handleLeaveRoom (ctx: PipelineContext) {
  const { quibble, identity, unpersistRoom, stopWatching, msg } = ctx

  const roomKey = String(msg.roomKey || '')
  const room = quibble.rooms.get(roomKey)

  if (room) {
    try {
      await room.append(systemMsg('leave', { name: identity.name }, identity))
    } catch {}
    unpersistRoom(roomKey, room.inviteLink ?? null)
  } else {
    unpersistRoom(roomKey)
  }

  await quibble.leaveRoom(roomKey)
  stopWatching(roomKey)
}
