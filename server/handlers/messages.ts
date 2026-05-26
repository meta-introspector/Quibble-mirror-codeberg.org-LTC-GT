import b4a from 'b4a'
import { join } from 'node:path'
import { writeFileSync, unlinkSync } from 'node:fs'
import os from 'node:os'
import { textMsg, systemMsg } from '../../lib/messages.js'
import { sendFile } from '../../lib/file-transfer.js'
import {
  isRoomAdmin,
  getModerationError,
  channelIsModOnly
} from '../server-room-helpers.js'
import { waitForRoomWritable, findMessageById, getLatestUserReactionState } from './utils.js'
import type { PipelineContext } from './context.js'

export async function handleSendMessage (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room) return

  if (!room.writable) {
    const became = await waitForRoomWritable(room)
    if (!became) {
      ws.send(JSON.stringify({ type: 'room-permission', roomKey: msg.roomKey, writable: false }))
      ws.send(JSON.stringify({ type: 'error', code: 'room-not-writable', roomKey: msg.roomKey, message: 'This room is read-only on this device. Writer access has not propagated yet — please try again in a moment.' }))
      return
    }
    ws.send(JSON.stringify({ type: 'room-permission', roomKey: msg.roomKey, writable: true }))
  }

  const channelId = String(msg.channelId || 'general')
  const dmKey = msg.dmKey ? String(msg.dmKey) : null
  const senderHex = b4a.toString(identity.publicKey, 'hex')

  const moderationError = await getModerationError(room, senderHex, dmKey ? null : channelId)
  if (moderationError) {
    ws.send(JSON.stringify({ type: 'error', message: moderationError }))
    return
  }

  const modOnly = await channelIsModOnly(room, channelId)
  if (modOnly && !(await isRoomAdmin(room, senderHex))) {
    ws.send(JSON.stringify({ type: 'error', message: 'This channel is restricted to moderators/admins.' }))
    return
  }

  const chatMsg: TextMessage & { channelId?: string; threadRootId?: string; dmKey?: string; dmParticipants?: string[] } = { ...textMsg(String(msg.text || ''), identity), channelId }
  if (msg.threadRootId) chatMsg.threadRootId = String(msg.threadRootId)
  if (msg.dmKey) chatMsg.dmKey = String(msg.dmKey)
  if (msg.dmParticipants && Array.isArray(msg.dmParticipants)) {
    chatMsg.dmParticipants = (msg.dmParticipants as unknown[]).map((v: unknown) => String(v)).filter(Boolean)
  }
  await room.append(chatMsg)
}

export async function handleEditMessage (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.messageId) return

  const nextText = String(msg.text || '').trim()
  if (!nextText) return

  const target = await findMessageById(room, String(msg.messageId))
  if (!target || target.type !== 'text') {
    ws.send(JSON.stringify({ type: 'error', message: 'Message not found or not editable.' }))
    return
  }

  const senderHex = b4a.toString(identity.publicKey, 'hex')
  const canEdit = target.sender === senderHex || await isRoomAdmin(room, senderHex)
  if (!canEdit) {
    ws.send(JSON.stringify({ type: 'error', message: 'Only the original sender or a room admin can edit this message.' }))
    return
  }

  const targetRecord = target as unknown as Record<string, unknown>
  await room.append(systemMsg('message-edit', {
    messageId: String(msg.messageId),
    text: nextText,
    channelId: String(targetRecord.channelId || 'general'),
    dmKey: targetRecord.dmKey ? String(targetRecord.dmKey) : null,
    threadRootId: targetRecord.threadRootId ? String(targetRecord.threadRootId) : null
  }, identity))
}

export async function handleToggleMessageReaction (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.messageId) return

  const emoji = String(msg.emoji || '').trim().slice(0, 64)
  if (!emoji) return

  const target = await findMessageById(room, String(msg.messageId))
  if (!target || (target.type !== 'text' && target.type !== 'file')) {
    ws.send(JSON.stringify({ type: 'error', message: 'Message not found or not reactable.' }))
    return
  }

  const senderHex = b4a.toString(identity.publicKey, 'hex')
  const targetRecord = target as unknown as Record<string, unknown>
  const channelId = String(targetRecord.channelId || 'general')
  const dmKey = targetRecord.dmKey ? String(targetRecord.dmKey) : null

  if (dmKey) {
    const participants = new Set((Array.isArray(targetRecord.dmParticipants) ? (targetRecord.dmParticipants as unknown[]) : [])
      .map((value: unknown) => String(value))
      .filter(Boolean))
    if (target.sender) participants.add(String(target.sender))
    if (participants.size === 0 && dmKey.includes(':')) {
      for (const key of dmKey.split(':').map((value) => String(value).trim()).filter(Boolean)) {
        participants.add(key)
      }
    }
    if (!participants.has(senderHex)) {
      ws.send(JSON.stringify({ type: 'error', message: 'Only DM participants can react in this DM.' }))
      return
    }
  } else {
    const moderationError = await getModerationError(room, senderHex, channelId)
    if (moderationError) {
      ws.send(JSON.stringify({ type: 'error', message: moderationError }))
      return
    }
    const modOnly = await channelIsModOnly(room, channelId)
    if (modOnly && !(await isRoomAdmin(room, senderHex))) {
      ws.send(JSON.stringify({ type: 'error', message: 'This channel is restricted to moderators/admins.' }))
      return
    }
  }

  const active = await getLatestUserReactionState(room, {
    messageId: String(msg.messageId),
    emoji,
    senderKey: senderHex
  })

  await room.append(systemMsg('message-reaction', {
    messageId: String(msg.messageId),
    emoji,
    on: !active,
    channelId,
    dmKey,
    threadRootId: targetRecord.threadRootId ? String(targetRecord.threadRootId) : null
  }, identity))
}

export async function handleAddChannel (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.kind || !msg.name) return

  const kind = msg.kind === 'voice' ? 'voice' : 'text'
  const requesterHex = b4a.toString(identity.publicKey, 'hex')
  const moderationError = await getModerationError(room, requesterHex)
  if (moderationError) {
    ws.send(JSON.stringify({ type: 'error', message: moderationError }))
    return
  }

  const modOnly = Boolean(msg.modOnly)
  if (modOnly && !(await isRoomAdmin(room, requesterHex))) {
    ws.send(JSON.stringify({ type: 'error', message: 'Only admins can create moderator-only channels.' }))
    return
  }

  const cleanName = String(msg.name).trim().toLowerCase().replace(/[^a-z0-9-_ ]/g, '').slice(0, 24)
  if (!cleanName) return

  const id = `${kind}-${cleanName.replace(/\s+/g, '-')}-${Date.now().toString(36)}`
  await room.append(systemMsg('channel-add', { kind, id, name: cleanName, modOnly }, identity))
}

export async function handleUploadFile (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.fileName || !msg.dataBase64) return

  const channelId = String(msg.channelId || 'general')
  const dmKey = msg.dmKey ? String(msg.dmKey) : null
  const senderHex = b4a.toString(identity.publicKey, 'hex')

  const moderationError = await getModerationError(room, senderHex, dmKey ? null : channelId)
  if (moderationError) {
    ws.send(JSON.stringify({ type: 'error', message: moderationError }))
    return
  }

  const modOnly = await channelIsModOnly(room, channelId)
  if (modOnly && !(await isRoomAdmin(room, senderHex))) {
    ws.send(JSON.stringify({ type: 'error', message: 'This channel is restricted to moderators/admins.' }))
    return
  }

  const safeName = String(msg.fileName).replace(/[^a-zA-Z0-9._-]/g, '_')
  const tempPath = join(os.tmpdir(), `quibble-upload-${Date.now()}-${Math.random().toString(16).slice(2)}-${safeName}`)
  const fileBuf = b4a.from(String(msg.dataBase64), 'base64')

  writeFileSync(tempPath, fileBuf)
  try {
    await sendFile(tempPath, quibble.store, room, identity, {
      channelId,
      threadRootId: msg.threadRootId ? String(msg.threadRootId) : undefined,
      dmKey: msg.dmKey ? String(msg.dmKey) : undefined,
      dmParticipants: Array.isArray(msg.dmParticipants) ? (msg.dmParticipants as unknown[]).map((v: unknown) => String(v)).filter(Boolean) : undefined
    })
  } finally {
    try { unlinkSync(tempPath) } catch {}
  }
}

export async function handlePinMessage (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.messageId) return

  const senderHex = b4a.toString(identity.publicKey, 'hex')
  const moderationError = await getModerationError(room, senderHex, String(msg.channelId || 'general'))
  if (moderationError) {
    ws.send(JSON.stringify({ type: 'error', message: moderationError }))
    return
  }

  await room.append(systemMsg('message-pin', {
    messageId: String(msg.messageId),
    channelId: String(msg.channelId || 'general')
  }, identity))
}

export async function handleUnpinMessage (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.messageId) return

  const senderHex = b4a.toString(identity.publicKey, 'hex')
  const moderationError = await getModerationError(room, senderHex, String(msg.channelId || 'general'))
  if (moderationError) {
    ws.send(JSON.stringify({ type: 'error', message: moderationError }))
    return
  }

  await room.append(systemMsg('message-unpin', {
    messageId: String(msg.messageId),
    channelId: String(msg.channelId || 'general')
  }, identity))
}

export async function handleGetHistory (ctx: PipelineContext) {
  const { ws, quibble, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room) return

  const limit = Math.max(1, Math.min(500, Number(msg.count) || 100))
  const beforeSeq = Number.isInteger(msg.beforeSeq) ? msg.beforeSeq as number : null
  const page = await room.historyPage({ limit, beforeSeq })

  ws.send(JSON.stringify({
    type: 'history',
    roomKey: msg.roomKey,
    messages: page.messages,
    total: page.total,
    nextBeforeSeq: page.nextBeforeSeq
  }))
}

export async function handleDownloadFile (ctx: PipelineContext) {
  const { ws, quibble, msg } = ctx

  if (!msg.coreKey || !msg.fileName) return

  const key = b4a.from(String(msg.coreKey), 'hex')
  const core = quibble.store.get(key)
  await core.ready()
  if (core.length === 0) await core.update({ wait: true })

  const chunks: (Buffer | Uint8Array)[] = []
  for (let i = 0; i < core.length; i++) {
    chunks.push(await core.get(i) as Buffer)
  }
  const buf = b4a.concat(chunks)

  ws.send(JSON.stringify({
    type: 'file-data',
    roomKey: msg.roomKey,
    fileName: msg.fileName,
    mimeType: msg.mimeType || 'application/octet-stream',
    dataBase64: b4a.toString(buf, 'base64')
  }))
}

export async function handleAddCustomEmoji (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.name || !msg.imageData) return

  const requesterHex = b4a.toString(identity.publicKey, 'hex')
  if (!(await isRoomAdmin(room, requesterHex))) {
    ws.send(JSON.stringify({ type: 'error', message: 'Only room admins can manage custom emojis.' }))
    return
  }

  await room.append(systemMsg('custom-emoji-add', {
    name: String(msg.name).toLowerCase(),
    imageData: msg.imageData,
    mimeType: msg.mimeType || 'image/png'
  }, identity))
}

export async function handleRemoveCustomEmoji (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.name) return

  const requesterHex = b4a.toString(identity.publicKey, 'hex')
  if (!(await isRoomAdmin(room, requesterHex))) {
    ws.send(JSON.stringify({ type: 'error', message: 'Only room admins can manage custom emojis.' }))
    return
  }

  await room.append(systemMsg('custom-emoji-remove', {
    name: String(msg.name).toLowerCase()
  }, identity))
}
