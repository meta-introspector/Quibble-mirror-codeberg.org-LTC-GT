/**
 * Pure utility functions for querying room state from Autobase history.
 * Covers ownership, admin rights, moderation state, and message lookups.
 */

import type { Room } from '../../lib/room.js'

export const ROOM_ICON_EMOJIS = ['😀', '😎', '🚀', '🎯', '🎮', '🧠', '🛸', '🐳', '🦄', '🌈', '⚡', '🔥', '🫧', '🍀', '🐙', '🦊', '🌙', '⭐']

export function randomRoomIconEmoji () {
  return ROOM_ICON_EMOJIS[Math.floor(Math.random() * ROOM_ICON_EMOJIS.length)]
}

interface HistoryMessage {
  type?: string
  action?: string
  sender?: string
  senderName?: string
  data?: Record<string, unknown>
}

export async function getRoomOwner (room: Room) {
  const history = await room.history(1000)
  let owner = null

  for (const msg of history) {
    if (msg?.type === 'system' && msg?.action === 'room-owner-set' && msg?.data?.owner) {
      owner = String(msg.data.owner)
    }
  }

  if (!owner) {
    const firstSender = (history as HistoryMessage[]).find((msg: HistoryMessage) => msg?.sender)?.sender
    if (firstSender) owner = String(firstSender)
  }

  return owner
}

export async function getRoomAdmins (room: Room) {
  const history = await room.history(1000)
  let admins = null
  const owner = await getRoomOwner(room)

  for (const msg of history) {
    if (msg?.type === 'system' && msg?.action === 'room-admin-set' && Array.isArray(msg?.data?.admins)) {
      admins = new Set((msg.data.admins as unknown[]).map((v: unknown) => String(v)))
    }
  }

  if (!admins) {
    admins = new Set()
    if (owner) admins.add(owner)
  }

  if (owner) admins.add(owner)
  return admins
}

export async function isRoomAdmin (room: Room, publicKeyHex: string) {
  const admins = await getRoomAdmins(room)
  if (admins.size === 0) {
    return Boolean(room.writable)
  }

  return admins.has(publicKeyHex)
}

export async function getRoomModerationState (room: Room) {
  const history = await room.history(2000)
  const bans = new Set()
  const banNames = new Map()
  const kickedFromRoom = new Set()
  const roomKickNames = new Map()
  const kickedByChannel = new Map()

  for (const msg of history) {
    if (msg?.type !== 'system') continue

    if (msg.action === 'room-ban' && msg.data?.targetKey) {
      const key = String(msg.data.targetKey)
      bans.add(key)
      banNames.set(key, String(msg.data.targetName || key))
    }
    if (msg.action === 'room-unban' && msg.data?.targetKey) {
      const key = String(msg.data.targetKey)
      bans.delete(key)
      banNames.delete(key)
    }
    if (msg.action === 'room-kick' && msg.data?.targetKey) {
      const key = String(msg.data.targetKey)
      kickedFromRoom.add(key)
      roomKickNames.set(key, String(msg.data.targetName || key))
    }
    if (msg.action === 'room-unkick' && msg.data?.targetKey) {
      const key = String(msg.data.targetKey)
      kickedFromRoom.delete(key)
      roomKickNames.delete(key)
    }
    if (msg.action === 'channel-kick' && msg.data?.targetKey && msg.data?.channelId) {
      const channelId = String(msg.data.channelId)
      if (!kickedByChannel.has(channelId)) kickedByChannel.set(channelId, new Set())
      kickedByChannel.get(channelId).add(String(msg.data.targetKey))
    }
    if (msg.action === 'channel-unkick' && msg.data?.targetKey && msg.data?.channelId) {
      const channelId = String(msg.data.channelId)
      kickedByChannel.get(channelId)?.delete(String(msg.data.targetKey))
    }
  }

  return { bans, banNames, kickedFromRoom, roomKickNames, kickedByChannel }
}

export async function getModerationError (room: Room, publicKeyHex: string, channelId: string | null = null) {
  const moderationState = await getRoomModerationState(room)
  if (moderationState.bans.has(publicKeyHex)) return 'You are banned from this room.'
  if (moderationState.kickedFromRoom.has(publicKeyHex)) return 'You have been kicked from this server.'
  if (channelId && moderationState.kickedByChannel.get(String(channelId))?.has(publicKeyHex)) {
    return 'You have been kicked from this channel.'
  }
  return null
}

export async function resolveUserByUsername (room: Room, username: string) {
  const target = String(username || '').trim().toLowerCase()
  if (!target) return null

  const history = await room.history(2000)
  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i]
    if (!msg?.sender || !msg?.senderName) continue
    if (String(msg.senderName).trim().toLowerCase() !== target) continue
    return { key: String(msg.sender), name: String(msg.senderName) }
  }

  return null
}

export async function channelIsModOnly (room: Room, channelId: string) {
  const history = await room.history(1000)
  const channelFlags = new Map()

  for (const msg of history) {
    if (msg?.type !== 'system' || msg?.action !== 'channel-add' || !msg?.data?.id) continue
    channelFlags.set(String(msg.data.id), Boolean(msg.data.modOnly))
  }

  return Boolean(channelFlags.get(String(channelId)))
}

export async function waitForRoomWritable (room: Room, { maxAttempts = 12, intervalMs = 500 } = {}): Promise<boolean> {
  for (let i = 0; i < maxAttempts; i++) {
    if (room.writable) return true
    try { await room.base?.update() } catch {}
    if (room.writable) return true
    await new Promise(r => setTimeout(r, intervalMs))
  }
  return Boolean(room.writable)
}

export function deterministicRoomEmoji (roomKeyHex: string) {
  let hash = 0
  for (let i = 0; i < roomKeyHex.length; i++) {
    hash = (hash * 31 + roomKeyHex.charCodeAt(i)) >>> 0
  }
  return ROOM_ICON_EMOJIS[hash % ROOM_ICON_EMOJIS.length]
}

export async function findMessageById (room: Room, messageId: string): Promise<RoomMessageWithSeq | null> {
  let beforeSeq: number | null = null

  while (true) {
    const page: { messages: RoomMessageWithSeq[]; total: number; nextBeforeSeq: number | null } = await room.historyPage({ limit: 500, beforeSeq })
    for (let i = page.messages.length - 1; i >= 0; i--) {
      const candidate = page.messages[i]
      if (candidate?.id === messageId) return candidate
    }
    if (page.nextBeforeSeq == null) return null
    beforeSeq = page.nextBeforeSeq
  }
}

export async function getLatestUserReactionState (room: Room, { messageId, emoji, senderKey }: { messageId: string; emoji: string; senderKey: string }) {
  let beforeSeq: number | null = null
  let active = false
  let bestSeq = -1
  let bestTimestamp = -1

  while (true) {
    const page: { messages: RoomMessageWithSeq[]; total: number; nextBeforeSeq: number | null } = await room.historyPage({ limit: 500, beforeSeq })

    for (const candidate of page.messages) {
      if (!candidate || String(candidate.sender || '') !== senderKey) continue

      let targetId = null
      let reactionEmoji = null
      let on = false

      if (candidate.type === 'reaction') {
        targetId = String(candidate.targetId || '')
        reactionEmoji = String(candidate.emoji || '')
        on = true
      } else if (candidate.type === 'system' && candidate.action === 'message-reaction') {
        targetId = String(candidate.data?.messageId || '')
        reactionEmoji = String(candidate.data?.emoji || '')
        on = candidate.data?.on !== false
      } else {
        continue
      }

      if (targetId !== messageId || reactionEmoji !== emoji) continue

      const seq = Number.isInteger(candidate._seq) ? candidate._seq : null
      const timestamp = Number(candidate.timestamp) || 0

      if (seq != null) {
        if (seq >= bestSeq) {
          bestSeq = seq
          bestTimestamp = timestamp
          active = Boolean(on)
        }
      } else if (bestSeq < 0 && timestamp >= bestTimestamp) {
        bestTimestamp = timestamp
        active = Boolean(on)
      }
    }

    if (page.nextBeforeSeq == null) return active
    beforeSeq = page.nextBeforeSeq
  }
}
