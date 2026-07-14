/**
 * P2P event handler for incoming friend messages from the Quibble network.
 * Called by quibble.on('friend-message', ...) - not a WebSocket message handler.
 */

import b4a from 'b4a'
import type { Quibble } from '../../lib/quibble.js'
import type { Profile } from '../context.js'
import type { FriendsStore } from './store.js'
import { establishFriendDm, type EstablishDmDeps } from './handler.js'
import type { PersistedRoom, DmPeer } from '../room/store.js'

export type FriendEventOpts = {
  quibble: Quibble
  identity: Identity
  friends: FriendsStore
  getDmRoomForFriend: (friendKey: string) => PersistedRoom | null
  persistRoom: (roomKey: string, link: string, encryptionKey?: string | null, type?: 'room' | 'dm', dmPeer?: DmPeer) => void
  updateDmPeerProfile: (friendKey: string, peerName?: string | null, peerAvatar?: string | null) => void
  loadProfile: () => Profile
  broadcast: (msg: Record<string, unknown>) => void
}

export async function handleFriendMessageEvent (msg: Record<string, unknown>, opts: FriendEventOpts) {
  const { quibble, identity, friends, getDmRoomForFriend, persistRoom, updateDmPeerProfile, loadProfile, broadcast } = opts

  const key = String(msg.fromKey || '')
  if (!key) return

  if (msg.type === 'friend-request') {
    const name = String(msg.fromName || '')
    const dmKey = msg.dmKey ? String(msg.dmKey) : null
    const avatar = msg.fromAvatar ? String(msg.fromAvatar) : null

    const result = friends.requestReceived(key, name, dmKey, avatar)
    if (result === 'friend') return // already friends; nothing to do

    if (result === 'crossed') {
      const ownKey = b4a.toString(identity.publicKey, 'hex')
      if (ownKey >= key) return
      const entry = friends.get(key)
      if (!entry || entry.status !== 'pending-out') return
      if (!friends.accepted(key, name, avatar)) return
      const profile = loadProfile()
      const deps: EstablishDmDeps = { quibble, identity, getDmRoomForFriend, persistRoom }
      const dm = await establishFriendDm(deps, friends.get(key)!, identity.name, profile.avatar ?? null)
      broadcast({ type: 'friend-updated', friend: friends.get(key), ...dm })
      return
    }

    broadcast({ type: 'friend-updated', friend: friends.get(key) })
    return
  }

  if (msg.type === 'friend-accept') {
    const name = String(msg.fromName || '')
    const avatar = msg.fromAvatar ? String(msg.fromAvatar) : null
    if (!friends.accepted(key, name, avatar)) return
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

    // Acknowledge so the accepter can drop the buffered accept from their outbox.
    quibble.sendFriendAck(key)
    broadcast({ type: 'friend-updated', friend: friends.get(key), dmRoomKey: dmRoomKey ?? null, dmRoomLink: dmRoomLink ?? null })
    return
  }

  if (msg.type === 'friend-decline') {
    if (!friends.declined(key)) return
    broadcast({ type: 'friend-removed', key })
    return
  }

  if (msg.type === 'friend-cancel') {
    if (!friends.cancelledByPeer(key)) return
    broadcast({ type: 'friend-removed', key })
    return
  }

  if (msg.type === 'friend-removed') {
    const removed = friends.removed(key)
    if (!removed) return
    updateDmPeerProfile(key, removed.name ?? null, removed.avatar ?? null)
    broadcast({ type: 'friend-removed', key })
    return
  }

  if (msg.type === 'friend-profile-update') {
    const name = String(msg.fromName || '')
    const avatar = msg.fromAvatar ? String(msg.fromAvatar) : null
    if (!friends.profileSeen(key, name, avatar)) return
    broadcast({ type: 'friend-profile-updated', key, name: name || key.slice(0, 8), avatar })
  }
}
