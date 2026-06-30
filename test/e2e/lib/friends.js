/**
 * Friend handshake + DM room setup helper.
 * Call once after onboarding to establish a bidirectional friend relationship
 * and wait for the DM room to be writable on both sides.
 */

import { evaluate, pollUntil, info } from './harness.js'

export async function setupFriends (cdpA, cdpB, { aliceKey, bobKey }) {
  await evaluate(cdpA, `send({ type: 'friend-request', targetKey: '${bobKey}', targetName: 'Bob' })`)
  await pollUntil(
    () => evaluate(cdpB, `state.friendRequests.has('${aliceKey}')`),
    { timeoutMs: 20000, label: 'Bob receives friend request' }
  )
  info('Bob received request')

  await evaluate(cdpB, `send({ type: 'friend-accept', targetKey: '${aliceKey}', targetName: 'Alice' })`)

  const dmRoomKey = await pollUntil(
    () => evaluate(cdpA, `state.friends.get('${bobKey}')?.dmRoomKey`),
    { timeoutMs: 25000, label: 'dmRoomKey on Alice' }
  )
  await pollUntil(
    () => evaluate(cdpB, `state.friends.get('${aliceKey}')?.dmRoomKey`),
    { timeoutMs: 25000, label: 'dmRoomKey on Bob' }
  )
  info(`DM room: ${dmRoomKey?.slice(0, 16)}…`)

  await evaluate(cdpA, `selectRoom('${dmRoomKey}')`)
  await evaluate(cdpB, `selectRoom('${dmRoomKey}')`)

  await pollUntil(
    () => evaluate(cdpA, `state.rooms.get('${dmRoomKey}')?.writable`),
    { timeoutMs: 30000, label: 'Alice DM writable' }
  )
  await pollUntil(
    () => evaluate(cdpB, `state.rooms.get('${dmRoomKey}')?.writable`),
    { timeoutMs: 30000, label: 'Bob DM writable' }
  )
  info('DM room writable on both sides')

  return dmRoomKey
}
