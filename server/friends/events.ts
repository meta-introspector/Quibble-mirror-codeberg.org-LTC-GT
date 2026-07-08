/**
 * P2P event handler for incoming friend messages from the Quibble network.
 * Called by quibble.on('friend-message', ...) - not a WebSocket message handler.
 */

import b4a from 'b4a'
import type { Quibble } from '../../lib/quibble.js'
import type { NotificationEntry } from '../context.js'
import type { FriendEntry } from './store.js'
import { hasFriend } from './utils.js'

/** Handles incoming P2P friend events - joins the DM room on accept, or broadcasts the request to the UI. */
export async function handleFriendMessageEvent (
  msg: Record<string, unknown>,
  opts: {
    quibble: Quibble
    persistRoom: (roomKey: string, link: string, encryptionKey?: string | null, type?: 'room' | 'dm') => void
    saveFriend: (key: string, name: string, dmRoomKey?: string, avatar?: string | null) => void
    loadFriends: () => FriendEntry[]
    broadcast: (msg: Record<string, unknown>) => void
    pushNotification: (type: NotificationEntry['type'], payload: Record<string, unknown>) => NotificationEntry
    loadNotifications: () => NotificationEntry[]
  }
) {
  const { quibble, persistRoom, saveFriend, loadFriends, broadcast, pushNotification, loadNotifications } = opts

  if (msg.type === 'friend-decline') {
    broadcast({ type: 'friend-request-declined', fromKey: msg.fromKey })
    return
  }

  if (msg.type === 'friend-profile-update') {
    const key = String(msg.fromKey || '')
    if (!key) return
    // A profile update may only mutate an existing friend. Without this guard
    // saveFriend() inserts unknown keys as brand-new friends, letting any stranger
    // add themselves to the friends list by sending an unsolicited update.
    if (!hasFriend(loadFriends(), key)) return
    const name = String(msg.fromName || '')
    const avatar = msg.fromAvatar ? String(msg.fromAvatar) : null
    saveFriend(key, name, undefined, avatar)
    broadcast({ type: 'friend-profile-updated', key, name: name || key.slice(0, 8), avatar })
    return
  }

  if (msg.type === 'friend-accept') {
    const key = String(msg.fromKey)
    const name = String(msg.fromName || '')
    const avatar = msg.fromAvatar ? String(msg.fromAvatar) : null
    const dmRoomLink = msg.dmRoomLink ? String(msg.dmRoomLink) : null
    const dmEncryptionKey = msg._derivedEncKey ? String(msg._derivedEncKey) : null

    let dmRoomKey: string | undefined
    if (dmRoomLink) {
      try {
        const encryptionKey = dmEncryptionKey ? b4a.from(dmEncryptionKey, 'hex') : null
        const dmRoom = await quibble.joinRoom(dmRoomLink, { encryptionKey })
        dmRoomKey = b4a.toString(dmRoom!.key!, 'hex')
        persistRoom(dmRoomKey, dmRoomLink, dmEncryptionKey, 'dm')
        quibble.registerDmRoom(dmRoomKey, key)
      } catch (err) {
        console.error('friend-accept joinRoom failed:', (err as Error).message)
      }
    }

    saveFriend(key, name, dmRoomKey, avatar)
    broadcast({ type: 'friend-saved', key, name: name || key.slice(0, 8), avatar, dmRoomKey: dmRoomKey ?? null, dmRoomLink: dmRoomLink ?? null })
  } else {
    const alreadyQueued = loadNotifications().some(
      n => n.type === 'friend-request' && n.payload.fromKey === msg.fromKey
    )
    if (!alreadyQueued) {
      pushNotification('friend-request', {
        fromKey: msg.fromKey,
        fromName: msg.fromName,
        dmKey: msg.dmKey,
        fromAvatar: msg.fromAvatar,
        timestamp: msg.timestamp
      })
    }
    broadcast({
      type: 'friend-request-received',
      fromKey: msg.fromKey,
      fromName: msg.fromName,
      dmKey: msg.dmKey,
      fromAvatar: msg.fromAvatar,
      timestamp: msg.timestamp
    })
  }
}
