import type { PipelineContext } from './context.js'

export function handleFriendRequest (ctx: PipelineContext) {
  const { quibble, identity, msg } = ctx
  const targetKey = String(msg.targetKey || '').trim()
  if (!targetKey) return
  quibble.sendFriendRequest(targetKey, identity.name)
}

export function handleFriendAccept (ctx: PipelineContext) {
  const { ws, quibble, identity, saveFriend, msg } = ctx
  const targetKey = String(msg.targetKey || '').trim()
  const targetName = String(msg.targetName || '')
  if (!targetKey) return
  saveFriend(targetKey, targetName)
  ws.send(JSON.stringify({ type: 'friend-saved', key: targetKey, name: targetName || targetKey.slice(0, 8) }))
  quibble.sendFriendAccept(targetKey, identity.name)
}