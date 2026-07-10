/**
 * Shared context types for the WebSocket message pipeline.
 *
 * SessionContext: created once per WebSocket connection. Holds references to
 * the P2P node, identity, profile, and all store/service functions the
 * handlers need. Lives for the lifetime of the connection.
 *
 * PipelineContext: created once per incoming message. Extends SessionContext
 * with the parsed message payload. Passed directly to every handler.
 */

import type { WebSocket } from 'ws'
import type { Room } from '../lib/room.js'
import type { Quibble } from '../lib/quibble.js'
import type { FriendEntry } from './friends/store.js'
import type { DmPeer, PersistedRoom } from './room/store.js'

/** A queued notification, persisted until the browser drains it. */
export type NotificationEntry = {
  id: string
  type: 'friend-request' | 'mention' | 'call'
  payload: Record<string, unknown>
  timestamp: number
  read: boolean
}

/** The local user's persisted muted users/rooms preferences. */
export type NotificationPreferences = {
  mutedRooms: string[]
  mutedUsers: string[]
}

/** The local user's persisted profile data. */
export type Profile = {
  fullName?: string
  username?: string
  avatar?: string | null
  presenceStatus?: string
  setupDone?: boolean
}

/** Per-connection state, one instance per WebSocket, 
 * it exists from the moment the browser connects until the connection it's gone */
export interface SessionContext {
  ws: WebSocket
  quibble: Quibble
  identity: Identity
  profile: Profile
  senderHex: string
  saveProfile: (data: Partial<Profile> | null) => Profile
  loadFriends: () => FriendEntry[]
  saveFriend: (key: string, name: string, avatar?: string | null) => void
  removeFriend: (key: string) => FriendEntry | null
  getFriend: (key: string) => FriendEntry | null
  hasFriend: (key: string) => boolean
  persistRoom: (roomKey: string, link: string, encryptionKey?: string | null, type?: 'room' | 'dm', dmPeer?: DmPeer) => void
  unpersistRoom: (roomKey: string, link?: string | null) => void
  getDmRoomForFriend: (friendKey: string) => PersistedRoom | null
  updateDmPeerProfile: (friendKey: string, peerName?: string | null, peerAvatar?: string | null) => void
  startWatching: (room: Room, keyHex: string) => void
  stopWatching: (keyHex: string) => void
  getActiveCall: (roomKey: string, scope?: string | null, channelId?: string | null, dmKey?: string | null) => { callId: string; startedBy: string; startedAt: number } | null
  setActiveCall: (roomKey: string, scope: string | null | undefined, channelId: string | null | undefined, dmKey: string | null | undefined, payload: { callId: string; startedBy: string; startedAt: number }) => void
  clearActiveCallByRoomCallId: (roomKey: string, callId: string) => void
  clearActiveCallsForRoom: (roomKey: string) => void
  loadNotifications: () => NotificationEntry[]
  pushNotification: (type: NotificationEntry['type'], payload: Record<string, unknown>) => NotificationEntry
  markNotificationRead: (id: string) => void
  dismissNotification: (id: string) => void
  markAllNotificationsRead: () => void
  loadPreferences: () => NotificationPreferences
  savePreferences: (preferences: NotificationPreferences) => void
  muteRoom: (roomKey: string) => NotificationPreferences
  unmuteRoom: (roomKey: string) => NotificationPreferences
  muteUser: (key: string) => NotificationPreferences
  unmuteUser: (key: string) => NotificationPreferences
  isRoomMuted: (roomKey: string) => boolean
  isUserMuted: (key: string) => boolean
  scheduleLocalReset: () => void
  scheduleIdentityReload: () => void
}

/** Per-message state:  SessionContext plus the parsed incoming WebSocket message. */
export interface PipelineContext extends SessionContext {
  msg: Record<string, unknown>
}
