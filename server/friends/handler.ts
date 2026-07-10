/**
 * WebSocket handlers for the friends system.
 * Covers friend requests, accepting, and removing.
 */

import b4a from 'b4a'
import { deriveDmEncryptionKey } from '../../lib/friend-protocol.js'
import type { PipelineContext } from '../context.js'

/**
 * Removes a friend. The shared DM room is intentionally kept:
 * both sides retain the conversation history; the client gates its composer
 * instead. The `_dmRoomFriends` registration is also kept so writer grants
 * for the room stay restricted to that peer.
 */
export async function handleRemoveFriend (ctx: PipelineContext) {
  const { ws, quibble, removeFriend, msg } = ctx
  const targetKey = String(msg.targetKey || '').trim()
  if (!targetKey) return

  const removed = removeFriend(targetKey)
  if (!removed) return

  // Sync the removal to the peer so their client drops the friendship too
  // (the shared DM room stays on both sides; only the relationship syncs).
  quibble.sendFriendRemoved(targetKey)

  ws.send(JSON.stringify({ type: 'friend-removed', key: targetKey }))
}

/** Sends a friend request to the target identity key over the P2P network. */
export function handleFriendRequest (ctx: PipelineContext) {
  const { quibble, identity, profile, msg } = ctx
  const targetKey = String(msg.targetKey || '').trim()
  if (!targetKey) return
  quibble.sendFriendRequest(targetKey, identity.name, profile.avatar ?? null)
}


/** Declines an incoming friend request, clears its notification, and notifies the sender. */
export function handleDeclineFriendRequest (ctx: PipelineContext) {
  const { quibble, msg, loadNotifications, dismissNotification } = ctx
  const fromKey = String(msg.fromKey || '').trim()
  if (!fromKey) return
  const notification = loadNotifications().find(
    n => n.type === 'friend-request' && n.payload.fromKey === fromKey
  )
  if (notification) dismissNotification(notification.id)
  quibble.sendFriendDecline(fromKey)
}

/** Accepts a friend request, creating an encrypted DM room (or resuming the
 * previous one when re-friending) and sending the accept over P2P. */
export async function handleFriendAccept (ctx: PipelineContext) {
  const { ws, quibble, identity, saveFriend, getDmRoomForFriend, persistRoom, loadNotifications, dismissNotification, msg } = ctx
  const targetKey = String(msg.targetKey || '').trim()
  const targetName = String(msg.targetName || '')
  const targetDmKey = String(msg.targetDmKey || '').trim()
  if (!targetKey || !targetDmKey) return
  const targetAvatarFromMessage = msg.targetAvatar === undefined ? undefined : (msg.targetAvatar ? String(msg.targetAvatar) : null)

  const encryptionKey = deriveDmEncryptionKey(identity.dmSecretKey, targetDmKey)
  const dmEncryptionKey = b4a.toString(encryptionKey, 'hex')

  // Re-friending resumes the DM room kept from the previous friendship, found
  // via the room record's friendKey. The key comparison is an invariant guard
  // in case the derivation scheme ever changes.
  const previousEntry = getDmRoomForFriend(targetKey)
  const previousRoom = previousEntry ? quibble.rooms.get(previousEntry.roomKey) : null
  const reusableRoom = previousRoom?.encryptionKey && b4a.equals(previousRoom.encryptionKey, encryptionKey)
    ? previousRoom
    : null

  const dmRoom = reusableRoom || await quibble.createRoom({ encryptionKey })
  const dmRoomKey = b4a.toString(dmRoom.key!, 'hex')
  const dmRoomLink = dmRoom.inviteLink!

  let targetAvatar = targetAvatarFromMessage

  const friendNotification = loadNotifications().find(
    n => n.type === 'friend-request' && n.payload.fromKey === targetKey
  )
  if (targetAvatar === undefined) {
    const fromAvatar = friendNotification?.payload?.fromAvatar
    targetAvatar = fromAvatar === undefined ? undefined : (fromAvatar ? String(fromAvatar) : null)
  }

  quibble.registerDmRoom(dmRoomKey, targetKey)
  persistRoom(dmRoomKey, dmRoomLink, dmEncryptionKey, 'dm', {
    friendKey: targetKey,
    peerName: targetName || targetKey.slice(0, 8),
    peerAvatar: targetAvatar ?? null
  })

  saveFriend(targetKey, targetName, targetAvatar)
  if (friendNotification) dismissNotification(friendNotification.id)

  ws.send(JSON.stringify({
    type: 'friend-saved',
    key: targetKey,
    name: targetName || targetKey.slice(0, 8),
    avatar: targetAvatar ?? null,
    dmRoomKey,
    dmRoomLink
  }))
  quibble.sendFriendAccept(targetKey, identity.name, dmRoomLink, ctx.profile.avatar ?? null)
}