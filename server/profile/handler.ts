/**
 * WebSocket handlers for profile and presence updates.
 */

import { setName, getSeedPhrase } from '../../lib/identity.js'
import { systemMsg } from '../../lib/messages.js'
import type { PipelineContext } from '../context.js'
import { normalizePresenceStatus } from './utils.js'

/** Updates the local user profile - name, avatar, presence - and sends a seed phrase backup on first setup. */
export async function handleSetProfile (ctx: PipelineContext) {
  const { ws, identity, profile, saveProfile, friends, quibble, msg } = ctx

  const setupWasDone = Boolean(profile.setupDone)
  const previousName = String(profile.username || profile.fullName || identity.name || '')
  const previousAvatar = profile.avatar ?? null
  const fullName = String(msg.fullName || '').trim()
  const username = String(msg.username || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24)

  if (username) {
    await setName(username, identity.dir)
    identity.name = username
  }

  const updated = saveProfile({
    fullName: fullName || profile.fullName,
    username: username || profile.username,
    avatar: msg.avatar !== undefined ? msg.avatar as string | null : profile.avatar,
    presenceStatus: normalizePresenceStatus(msg.presenceStatus || profile.presenceStatus || identity.status),
    setupDone: true
  })
  ctx.profile = updated
  identity.avatar = updated.avatar || null
  identity.status = normalizePresenceStatus(updated.presenceStatus)
  ws.send(JSON.stringify({ type: 'profile-updated', ...updated }))

  const nextName = String(updated.username || updated.fullName || identity.name || '')
  const nextAvatar = updated.avatar ?? null
  const profileChanged = previousName !== nextName || previousAvatar !== nextAvatar

  if (profileChanged) {
    for (const friend of friends.list('friend')) {
      const targetKey = String(friend?.key || '').trim()
      if (!targetKey) continue
      quibble.sendFriendProfileUpdate(targetKey, nextName, nextAvatar)
    }
  }

  if (!setupWasDone && updated.setupDone) {
    try {
      const phrase = await getSeedPhrase({ dir: identity.dir, name: identity.name || username || 'anon' })
      ws.send(JSON.stringify({
        type: 'account-seed-created',
        seedPhrase: phrase
      }))
    } catch (err) {
      console.warn('Failed sending seed phrase backup payload:', (err as Error).message)
    }
  }
}

/** Updates presence status and broadcasts it to all joined rooms. */
export async function handleSetPresenceStatus (ctx: PipelineContext) {
  const { ws, identity, saveProfile, quibble, msg } = ctx

  const nextStatus = normalizePresenceStatus(msg.status)
  const activityAt = Number(msg.at) || Date.now()
  identity.status = nextStatus
  const updated = saveProfile({ presenceStatus: nextStatus })
  ctx.profile = updated

  ws.send(JSON.stringify({ type: 'profile-updated', ...updated }))

  for (const [roomKey, room] of quibble.rooms) {
    try {
      const presenceMsg = systemMsg('presence-set', { status: nextStatus, at: activityAt }, identity)
      await room.append(presenceMsg)
    } catch (err) {
      console.warn(`Failed broadcasting presence to room ${roomKey}:`, (err as Error).message)
    }
  }
}
