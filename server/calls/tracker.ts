/**
 * In-memory tracker for active voice/video calls.
 *
 * Calls are keyed by a compound scope string built from roomKey, scope, channelId,
 * and dmKey so that multiple concurrent calls in different channels can coexist.
 */

function buildCallScopeKey (
  roomKey: string,
  scope: string | null | undefined,
  channelId: string | null | undefined,
  dmKey: string | null | undefined
): string {
  const roomPart = String(roomKey || '')
  const dmPart = dmKey ? String(dmKey) : ''
  const normalizedScope = String(scope || (dmPart ? 'dm' : 'text'))
  const normalizedChannel = dmPart ? '' : String(channelId || 'general')
  return `${roomPart}|${normalizedScope}|${normalizedChannel}|${dmPart}`
}

export function createCallTracker () {
  const activeCallsByScope = new Map<string, { callId: string; startedBy: string; startedAt: number }>()

  /** Registers an active call for the given room, scope, channel, and DM key. */
  function setActiveCall (roomKey: string, scope: string | null | undefined, channelId: string | null | undefined, dmKey: string | null | undefined, payload: { callId: string; startedBy: string; startedAt: number }) {
    activeCallsByScope.set(buildCallScopeKey(roomKey, scope, channelId, dmKey), payload)
  }

  /** Returns the active call for a given scope, or null if no call is in progress. */
  function getActiveCall (roomKey: string, scope: string | null | undefined, channelId: string | null | undefined, dmKey: string | null | undefined) {
    return activeCallsByScope.get(buildCallScopeKey(roomKey, scope, channelId, dmKey)) || null
  }

  /** Clears a specific call by room key and call ID. */
  function clearActiveCallByRoomCallId (roomKey: string, callId: string) {
    const roomPart = String(roomKey || '')
    const id = String(callId || '')
    if (!roomPart || !id) return
    for (const [key, value] of activeCallsByScope.entries()) {
      if (!key.startsWith(`${roomPart}|`)) continue
      if (String(value?.callId || '') !== id) continue
      activeCallsByScope.delete(key)
    }
  }

  /** Clears all active calls for an entire room. */
  function clearActiveCallsForRoom (roomKey: string) {
    const roomPart = String(roomKey || '')
    if (!roomPart) return
    for (const key of activeCallsByScope.keys()) {
      if (key.startsWith(`${roomPart}|`)) activeCallsByScope.delete(key)
    }
  }

  return { setActiveCall, getActiveCall, clearActiveCallByRoomCallId, clearActiveCallsForRoom }
}
