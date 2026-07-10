/**
 * P2P event handler for incoming friend messages from the Quibble network.
 * Called by quibble.on('friend-message', ...) - not a WebSocket message handler.
 */

import b4a from 'b4a'
import type { Quibble } from '../../lib/quibble.js'
import type { NotificationEntry } from '../context.js'
import type { DmPeer } from '../room/store.js'

/** Handles incoming P2P friend events - joins the DM room on accept, or broadcasts the request to the UI. */
export async function handleFriendMessageEvent (
  msg: Record<string, unknown>,
  opts: {
    quibble: Quibble
    persistRoom: (roomKey: string, link: string, encryptionKey?: string | null, type?: 'room' | 'dm', dmPeer?: DmPeer) => void
    saveFriend: (key: string, name: string, avatar?: string | null) => void
    removeFriend: (key: string) => unknown
    updateDmPeerProfile: (friendKey: string, peerName?: string | null, peerAvatar?: string | null) => void
    broadcast: (msg: Record<string, unknown>) => void
    pushNotification: (type: NotificationEntry['type'], payload: Record<string, unknown>) => NotificationEntry
    loadNotifications: () => NotificationEntry[]
  }
) {
  const { quibble, persistRoom, saveFriend, removeFriend, updateDmPeerProfile, broadcast, pushNotification, loadNotifications } = opts

  if (msg.type === 'friend-decline') {
    broadcast({ type: 'friend-request-declined', fromKey: msg.fromKey })
    return
  }

  if (msg.type === 'friend-removed') {
    // The peer unfriended us. Drop the friendship on our side too; the shared
    // DM room and its history stay (the room record owns the peer link).
    const key = String(msg.fromKey || '')
    if (!key) return
    removeFriend(key)
    broadcast({ type: 'friend-removed', key })
    return
  }

  if (msg.type === 'friend-profile-update') {
    const key = String(msg.fromKey || '')
    if (!key) return
    const name = String(msg.fromName || '')
    const avatar = msg.fromAvatar ? String(msg.fromAvatar) : null
    saveFriend(key, name, avatar)
    // Keep the DM room's cached peer name/avatar in sync so the conversation
    // still renders correctly after a future unfriend.
    updateDmPeerProfile(key, name || null, avatar)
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
        persistRoom(dmRoomKey, dmRoomLink, dmEncryptionKey, 'dm', {
          friendKey: key,
          peerName: name || key.slice(0, 8),
          peerAvatar: avatar
        })
        quibble.registerDmRoom(dmRoomKey, key)
      } catch (err) {
        console.error('friend-accept joinRoom failed:', (err as Error).message)
      }
    }

    saveFriend(key, name, avatar)
    // Acknowledge the accept so the accepter can drop it from their pending
    // queue (otherwise their buffered accept lingers, re-sent on every connect).
    quibble.sendFriendAck(key)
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
