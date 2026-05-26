import type { Room } from '../../lib/room.js'
import { ROOM_ICON_EMOJIS } from '../../lib/messages.js'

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
