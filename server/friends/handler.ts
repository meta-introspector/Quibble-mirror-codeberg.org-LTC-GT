/**
 * WebSocket handlers for the friends system.
 * Covers friend requests, accepting, and removing.
 */

import b4a from 'b4a'
import { deriveDmEncryptionKey } from '../../lib/friend-protocol.js'
import type { PipelineContext } from '../context.js'

/** Removes a friend, leaves their DM room, and unpersists the DM room key. */
export async function handleRemoveFriend (ctx: PipelineContext) {
  const { ws, quibble, removeFriend, unpersistRoom, msg } = ctx
  const targetKey = String(msg.targetKey || '').trim()
  if (!targetKey) return

  const removed = removeFriend(targetKey)
  if (!removed) return

  if (removed.dmRoomKey) {
    quibble._dmRoomFriends.delete(removed.dmRoomKey)
    unpersistRoom(removed.dmRoomKey)
    await quibble.leaveRoom(removed.dmRoomKey).catch(() => {})
  }

  ws.send(JSON.stringify({ type: 'friend-removed', key: targetKey }))
}

/** Sends a friend request to the target identity key over the P2P network. */
export function handleFriendRequest (ctx: PipelineContext) {
  const { quibble, identity, msg } = ctx
  const targetKey = String(msg.targetKey || '').trim()
  if (!targetKey) return
  quibble.sendFriendRequest(targetKey, identity.name)
}


/** Accepts a friend request, creates an encrypted DM room, and sends the accept over P2P. */
export async function handleFriendAccept (ctx: PipelineContext) {
  const { ws, quibble, identity, saveFriend, persistRoom, msg } = ctx
  const targetKey = String(msg.targetKey || '').trim()
  const targetName = String(msg.targetName || '')
  if (!targetKey) return

  const encryptionKey = deriveDmEncryptionKey(identity.secretKey, targetKey)
  const dmEncryptionKey = b4a.toString(encryptionKey, 'hex')

  const dmRoom = await quibble.createRoom({ encryptionKey })
  const dmRoomKey = b4a.toString(dmRoom.key!, 'hex')
  const dmRoomLink = dmRoom.inviteLink!

  quibble.registerDmRoom(dmRoomKey, targetKey)
  persistRoom(dmRoomKey, dmRoomLink, dmEncryptionKey)
  saveFriend(targetKey, targetName, dmRoomKey)

  ws.send(JSON.stringify({
    type: 'friend-saved',
    key: targetKey,
    name: targetName || targetKey.slice(0, 8),
    dmRoomKey,
    dmRoomLink
  }))
  quibble.sendFriendAccept(targetKey, identity.name, dmRoomLink)
}