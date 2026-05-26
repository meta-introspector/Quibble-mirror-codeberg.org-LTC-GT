import b4a from 'b4a'
import { systemMsg } from '../../lib/messages.js'
import { getModerationError } from '../server-room-helpers.js'
import type { PipelineContext } from './context.js'

export async function handleFriendRequest (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.targetKey) return

  const senderHex = b4a.toString(identity.publicKey, 'hex')
  const moderationError = await getModerationError(room, senderHex)
  if (moderationError) {
    ws.send(JSON.stringify({ type: 'error', message: moderationError }))
    return
  }

  await room.append(systemMsg('friend-request', {
    targetKey: String(msg.targetKey),
    targetName: String(msg.targetName || ''),
    fromKey: senderHex
  }, identity))
}

export async function handleFriendAccept (ctx: PipelineContext) {
  const { ws, quibble, identity, msg } = ctx

  const room = quibble.rooms.get(String(msg.roomKey || ''))
  if (!room || !msg.targetKey) return

  const senderHex = b4a.toString(identity.publicKey, 'hex')
  const moderationError = await getModerationError(room, senderHex)
  if (moderationError) {
    ws.send(JSON.stringify({ type: 'error', message: moderationError }))
    return
  }

  await room.append(systemMsg('friend-accept', {
    targetKey: String(msg.targetKey),
    fromKey: senderHex
  }, identity))
}

export function handleGetFriendLink (ctx: PipelineContext) {
  const { ws, friendRoomLink } = ctx

  if (friendRoomLink) {
    ws.send(JSON.stringify({ type: 'friend-link', link: friendRoomLink }))
  } else {
    ws.send(JSON.stringify({ type: 'error', message: 'Friend link not available yet.' }))
  }
}

export async function handleJoinFriendRoom (ctx: PipelineContext) {
  const { ws, quibble, identity, persistRoom, startWatching, msg } = ctx

  if (!msg.link) return

  try {
    const room = (await quibble.joinRoom(String(msg.link)))!
    const keyHex = b4a.toString(room.key!, 'hex')
    persistRoom(keyHex, room.inviteLink!)

    ws.send(JSON.stringify({
      type: 'friend-room-joined',
      roomKey: keyHex,
      link: room.inviteLink!,
      writable: room.writable
    }))

    try {
      await room.append(systemMsg('join', { name: identity.name }, identity))
    } catch {}

    if (msg.targetKey) {
      try {
        await room.append(systemMsg('friend-request', {
          targetKey: String(msg.targetKey),
          targetName: '',
          fromKey: b4a.toString(identity.publicKey, 'hex')
        }, identity))
      } catch {}
    }

    ws.send(JSON.stringify({
      type: 'room-permission',
      roomKey: keyHex,
      writable: room.writable
    }))

    startWatching(room, keyHex)
  } catch (err) {
    ws.send(JSON.stringify({ type: 'error', message: `Failed to join friend room: ${(err as Error).message}` }))
  }
}
