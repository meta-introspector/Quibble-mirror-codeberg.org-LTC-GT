import type { WebSocket } from 'ws'
import type { Room } from '../../lib/room.js'
import type { Quibble } from '../../lib/quibble.js'

export type Profile = {
  fullName?: string
  username?: string
  avatar?: string | null
  presenceStatus?: string
  setupDone?: boolean
}

export function normalizePresenceStatus (value: unknown): string {
  const status = String(value || 'active').toLowerCase()
  if (status === 'active' || status === 'away') return status
  if (status === 'online') return 'active'
  return 'away'
}

// Per-connection state — one instance per WebSocket, lives for the connection lifetime.
export interface SessionContext {
  ws: WebSocket
  quibble: Quibble
  identity: Identity
  profile: Profile
  senderHex: string
  saveProfile: (data: Partial<Profile> | null) => Profile
  saveFriend: (key: string, name: string, dmRoomKey?: string) => void
  removeFriend: (key: string) => { key: string; name: string; dmRoomKey?: string } | null
  persistRoom: (roomKey: string, link: string, encryptionKey?: string | null) => void
  unpersistRoom: (roomKey: string, link?: string | null) => void
  startWatching: (room: Room, keyHex: string) => void
  stopWatching: (keyHex: string) => void
  getActiveCall: (roomKey: string, scope?: string | null, channelId?: string | null, dmKey?: string | null) => { callId: string; startedBy: string; startedAt: number } | null
  setActiveCall: (roomKey: string, scope: string | null | undefined, channelId: string | null | undefined, dmKey: string | null | undefined, payload: { callId: string; startedBy: string; startedAt: number }) => void
  clearActiveCallByRoomCallId: (roomKey: string, callId: string) => void
  clearActiveCallsForRoom: (roomKey: string) => void
  scheduleLocalReset: () => void
  scheduleIdentityReload: () => void
}

// Per-message state — SessionContext plus the parsed incoming message
export interface PipelineContext extends SessionContext {
  msg: Record<string, unknown>
}
