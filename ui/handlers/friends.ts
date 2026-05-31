import b4a from 'b4a'
import { deriveDmEncryptionKey } from '../../lib/quibble.js'
import type { PipelineContext } from './context.js'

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

export function handleFriendRequest (ctx: PipelineContext) {
  const { quibble, identity, msg } = ctx
  const targetKey = String(msg.targetKey || '').trim()
  if (!targetKey) return
  quibble.sendFriendRequest(targetKey, identity.name)
}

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