/**
 * WebSocket handlers for the friends system.
 *
 * All lifecycle changes go through the friends store's transitions — handlers
 * orchestrate (transition → transport send → client echo) and never mutate
 * relationship state directly. Authorization lives in the transitions.
 */

import b4a from 'b4a'
import { deriveDmEncryptionKey } from '../../lib/friend-protocol.js'
import type { PipelineContext } from '../context.js'
import type { Quibble } from '../../lib/quibble.js'
import type { FriendEntry } from './store.js'
import type { PersistedRoom, DmPeer } from '../room/store.js'

/** Dependencies for opening (or resuming) the DM room when a friendship forms. */
export type EstablishDmDeps = {
  quibble: Quibble
  identity: Identity
  getDmRoomForFriend: (friendKey: string) => PersistedRoom | null
  persistRoom: (roomKey: string, link: string, encryptionKey?: string | null, type?: 'room' | 'dm', dmPeer?: DmPeer) => void
}

/**
 * Create — or resume, when re-friending — the DM room for a new friendship
 * and send the signed accept to the peer. Shared by the WS accept handler,
 * the request-to-someone-who-requested-us path, and the crossed auto-accept.
 *
 * Re-friending resumes the DM room kept from a previous friendship, found via
 * the room record's friendKey. The key comparison is an invariant guard in
 * case the derivation scheme ever changes.
 */
export async function establishFriendDm (deps: EstablishDmDeps, friend: FriendEntry, fromName: string, fromAvatar?: string | null): Promise<{ dmRoomKey: string; dmRoomLink: string }> {
  const { quibble, identity, getDmRoomForFriend, persistRoom } = deps
  const targetKey = friend.key

  const encryptionKey = friend.dmKey ? deriveDmEncryptionKey(identity.dmSecretKey, friend.dmKey) : null

  const previousEntry = getDmRoomForFriend(targetKey)
  const previousRoom = previousEntry ? quibble.rooms.get(previousEntry.roomKey) : null
  const reusableRoom = (previousRoom && encryptionKey && previousRoom.encryptionKey && b4a.equals(previousRoom.encryptionKey, encryptionKey))
    ? previousRoom
    : null

  const dmRoom = reusableRoom || await quibble.createRoom({ encryptionKey })
  const dmRoomKey = b4a.toString(dmRoom.key!, 'hex')
  const dmRoomLink = dmRoom.inviteLink!

  quibble.registerDmRoom(dmRoomKey, targetKey)
  persistRoom(dmRoomKey, dmRoomLink, encryptionKey ? b4a.toString(encryptionKey, 'hex') : null, 'dm', {
    friendKey: targetKey,
    peerName: friend.name || targetKey.slice(0, 8),
    peerAvatar: friend.avatar ?? null
  })

  quibble.sendFriendAccept(targetKey, fromName, dmRoomLink, fromAvatar ?? null)
  return { dmRoomKey, dmRoomLink }
}

/** Builds the client echo for a lifecycle change carrying the full record. */
function friendUpdatedMsg (friend: FriendEntry, dm?: { dmRoomKey: string; dmRoomLink: string }) {
  return JSON.stringify({ type: 'friend-updated', friend, ...(dm ?? {}) })
}

/**
 * Sends a friend request. If the target already requested us, this is consent
 * from both sides — route straight to the accept flow (Discord behavior).
 */
export async function handleFriendRequest (ctx: PipelineContext) {
  const { ws, quibble, identity, profile, friends, getDmRoomForFriend, persistRoom, msg } = ctx
  const targetKey = String(msg.targetKey || '').trim()
  if (!targetKey) return

  const existing = friends.get(targetKey)
  if (existing?.status === 'friend') {
    ws.send(JSON.stringify({ type: 'error', message: 'You are already friends with this user.' }))
    return
  }
  if (existing?.status === 'pending-out') return // already requested; outbox is retrying

  if (existing?.status === 'pending-in') {
    if (!friends.acceptedByUs(targetKey)) return
    const friend = friends.get(targetKey)!
    const dm = await establishFriendDm({ quibble, identity, getDmRoomForFriend, persistRoom }, friend, identity.name, profile.avatar ?? null)
    ws.send(friendUpdatedMsg(friend, dm))
    return
  }

  // Seed the record with the name we know them by (e.g. from the member
  // list), so the Sent tab shows it instead of a key prefix.
  if (!friends.requestSent(targetKey, String(msg.targetName || '').trim())) return
  quibble.sendFriendRequest(targetKey, identity.name, profile.avatar ?? null)
  ws.send(friendUpdatedMsg(friends.get(targetKey)!))
}

/** Accepts an incoming friend request (user clicked Accept). */
export async function handleFriendAccept (ctx: PipelineContext) {
  const { ws, quibble, identity, profile, friends, getDmRoomForFriend, persistRoom, msg } = ctx
  const targetKey = String(msg.targetKey || '').trim()
  if (!targetKey) return

  // The record carries their dmKey (captured from their request); the client
  // no longer needs to send it.
  if (!friends.acceptedByUs(targetKey)) return
  const friend = friends.get(targetKey)!

  const dm = await establishFriendDm({ quibble, identity, getDmRoomForFriend, persistRoom }, friend, identity.name, profile.avatar ?? null)
  ws.send(friendUpdatedMsg(friend, dm))
}

/** Declines an incoming friend request and notifies the sender. */
export function handleDeclineFriendRequest (ctx: PipelineContext) {
  const { ws, quibble, friends, msg } = ctx
  const fromKey = String(msg.fromKey || '').trim()
  if (!fromKey) return
  if (!friends.declinedByUs(fromKey)) return
  quibble.sendFriendDecline(fromKey)
  ws.send(JSON.stringify({ type: 'friend-removed', key: fromKey }))
}

/** Cancels our own outgoing friend request: stops retrying and clears both sides. */
export function handleCancelFriendRequest (ctx: PipelineContext) {
  const { ws, quibble, friends, msg } = ctx
  const targetKey = String(msg.targetKey || '').trim()
  if (!targetKey) return
  if (!friends.cancelled(targetKey)) return
  quibble.clearPendingFriendMessages(targetKey)
  quibble.sendFriendCancel(targetKey)
  ws.send(JSON.stringify({ type: 'friend-removed', key: targetKey }))
}

/**
 * Removes a friend. The shared DM room is intentionally kept on both sides:
 * the room record owns the peer link, and the last-known name/avatar is
 * snapshotted onto it so the conversation keeps rendering.
 */
export async function handleRemoveFriend (ctx: PipelineContext) {
  const { ws, quibble, friends, updateDmPeerProfile, msg } = ctx
  const targetKey = String(msg.targetKey || '').trim()
  if (!targetKey) return

  const removed = friends.removed(targetKey)
  if (!removed) return

  updateDmPeerProfile(targetKey, removed.name ?? null, removed.avatar ?? null)
  quibble.sendFriendRemoved(targetKey)
  ws.send(JSON.stringify({ type: 'friend-removed', key: targetKey }))
}
