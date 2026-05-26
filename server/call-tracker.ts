import { buildCallScopeKey } from './server-utils.js'

export function createCallTracker () {
  const activeCallsByScope = new Map<string, { callId: string; startedBy: string; startedAt: number }>()

  function setActiveCall (roomKey: string, scope: string | null | undefined, channelId: string | null | undefined, dmKey: string | null | undefined, payload: { callId: string; startedBy: string; startedAt: number }) {
    activeCallsByScope.set(buildCallScopeKey(roomKey, scope, channelId, dmKey), payload)
  }

  function getActiveCall (roomKey: string, scope: string | null | undefined, channelId: string | null | undefined, dmKey: string | null | undefined) {
    return activeCallsByScope.get(buildCallScopeKey(roomKey, scope, channelId, dmKey)) || null
  }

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

  function clearActiveCallsForRoom (roomKey: string) {
    const roomPart = String(roomKey || '')
    if (!roomPart) return
    for (const key of activeCallsByScope.keys()) {
      if (key.startsWith(`${roomPart}|`)) activeCallsByScope.delete(key)
    }
  }

  return { setActiveCall, getActiveCall, clearActiveCallByRoomCallId, clearActiveCallsForRoom }
}
