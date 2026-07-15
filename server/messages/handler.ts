/**
 * WebSocket handlers for chat message operations.
 * Covers sending, editing, reacting, pinning, file transfers, channels, and custom emoji.
 */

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
} from '../room/utils.js'
import { waitForRoomWritable, findMessageById, getLatestUserReactionState } from '../room/utils.js'
import type { PipelineContext } from '../context.js'

/** Appends a text message to the room log, blocked on moderation and write-access checks. */
export async function handleSendMessage (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room) return

  if (!room.writable) {
    // Writer access propagates asynchronously over the P2P network after joining;
    // wait a moment rather than immediately rejecting the send.
    const became = await waitForRoomWritable(room)
    if (!became) {
      ws.send(JSON.stringify({ type: 'room-permission', roomKey: msg.roomKey, writable: false }))
      ws.send(JSON.stringify({ type: 'error', code: 'room-not-writable', roomKey: msg.roomKey, message: 'This room is read-only on this device. Writer access has not propagated yet - please try again in a moment.' }))
      return
    }
    ws.send(JSON.stringify({ type: 'room-permission', roomKey: msg.roomKey, writable: true }))
  }

  const channelId = String(msg.channelId || 'general')
  const senderHex = b4a.toString(identity.publicKey, 'hex')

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

  const chatMsg: TextMessage & { channelId?: string; threadRootId?: string } = { ...textMsg(String(msg.text || ''), identity), channelId }
  if (msg.threadRootId) chatMsg.threadRootId = String(msg.threadRootId)
  if (msg.replyToId) chatMsg.replyToId = String(msg.replyToId)
  await room.append(chatMsg)
}

/** Appends a message-edit system event; only the original sender or a room admin may edit. */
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

export async function handleDeleteMessage(ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx;

  const room = quibble.rooms.get(String(msg.roomKey || ""));
  if (!room || !msg.messageId) return;

  const target = await findMessageById(room, String(msg.messageId));
  if (!target || target.type !== "text" && target.type !== 'file') {
    ws.send(
      JSON.stringify({
        type: "error",
        message: "Message not found or can't detele.",
      }),
    );
    return;
  }

  const senderHex = b4a.toString(identity.publicKey, "hex");
  const canDelete =
    target.sender === senderHex || (await isRoomAdmin(room, senderHex));
  if (!canDelete) {
    ws.send(
      JSON.stringify({
        type: "error",
        message:
          "Only the original sender or a room admin can delete this message.",
      }),
    );
    return;
  }

  const targetRecord = target as unknown as Record<string, unknown>;
  await room.append(
    systemMsg(
      "message-delete",
      {
        messageId: String(msg.messageId),
        channelId: String(targetRecord.channelId || "general"),
        dmKey: targetRecord.dmKey ? String(targetRecord.dmKey) : null,
        threadRootId: targetRecord.threadRootId
          ? String(targetRecord.threadRootId)
          : null,
      },
      identity,
    ),
  );
}


/** Toggles an emoji reaction on a message - adds if not present, removes if already set. */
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
    // Older messages may not have dmParticipants populated; fall back to parsing the
    // compound dmKey (formatted as "key1:key2") to derive the participant set.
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

/** Creates a new text or voice channel in the room; only admins may create mod-only channels. */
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

const PREVIEW_MAX_CHARS = 128 * 1024
const PREVIEW_DATA_URL_RE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/

/** Decodes a base64 file payload, stores it in a Hypercore, and appends a file message to the room. */
export async function handleUploadFile (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.fileName || !msg.dataBase64) return

  const channelId = String(msg.channelId || 'general')
  const senderHex = b4a.toString(identity.publicKey, 'hex')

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

  let preview: string | null = null
  if (msg.preview != null) {
    const candidate = String(msg.preview)
    if (candidate.length > PREVIEW_MAX_CHARS) {
      ws.send(JSON.stringify({ type: 'error', message: 'Image preview is too large.' }))
      return
    }
    if (PREVIEW_DATA_URL_RE.test(candidate)) preview = candidate
  }

  const safeName = String(msg.fileName).replace(/[^a-zA-Z0-9._-]/g, '_')
  // sendFile expects a path on disk; write to a temp file then clean up in finally.
  const tempPath = join(os.tmpdir(), `quibble-upload-${Date.now()}-${Math.random().toString(16).slice(2)}-${safeName}`)
  const fileBuf = b4a.from(String(msg.dataBase64), 'base64')

  writeFileSync(tempPath, fileBuf)
  try {
    await sendFile(tempPath, quibble.store, room, identity, {
      channelId,
      threadRootId: msg.threadRootId ? String(msg.threadRootId) : undefined,
      preview,
      fileName: safeName
    })
  } finally {
    try { unlinkSync(tempPath) } catch {}
  }
}

/** Appends a message-pin event to the room log; any non-banned member may pin. */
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



/** Appends a message-unpin event to the room log; any non-banned member may unpin. */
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

/** Returns a paginated slice of room history, newest-first, capped at 500 messages per page. */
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

/** Reads a file from a Hypercore by its key and sends the raw bytes back as base64. */
export async function handleDownloadFile (ctx: PipelineContext) {
  const { ws, quibble, msg } = ctx

  if (!msg.coreKey || !msg.fileName) return

  const key = b4a.from(String(msg.coreKey), 'hex')
  const core = quibble.store.get(key)
  await core.ready()
  // If the core has no local blocks yet, wait for at least one block to replicate
  // from the peer before trying to read - the file may have been uploaded by someone else.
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

/** Registers a custom emoji for the room; admin-only. */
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

/** Removes a custom emoji from the room; admin-only. */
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
