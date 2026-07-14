const BOOT_ROOM_DISCOVERY_WAIT_MS = 900
const WS_CONNECT_TIMEOUT_MS = 1500
const WS_RECONNECT_BASE_MS = 200
const WS_RECONNECT_MAX_MS = 4000
const WS_STARTUP_MIN_RETRY_MS = 1200
const WS_STARTUP_QUIET_WINDOW_MS = 12000
let wsReconnectDelay = WS_RECONNECT_BASE_MS
let wsSessionToken = 0
let wsConnectTimeout: ReturnType<typeof setTimeout> | null = null
let wsReconnectTimer: ReturnType<typeof setTimeout> | null = null
let wsHasEverConnected = false
let wsStartupLogCounter = 0
const wsBootStartedAt = Date.now()

const CONNECTION_GATE_TICK_MS = 1000
const CONNECTION_GATE_SUCCESS_MS = 500
const CONNECTION_GATE_MAX_CONNECTING_PROGRESS = 94
const WS_STARTUP_LOG_EVERY = 3
const BOOT_REFETCH_DELAY_MS = 3500
const BOOT_REFETCH_SECOND_DELAY_MS = 10000

let connectionGateTickTimer: ReturnType<typeof setInterval> | null = null
let connectionGateHideTimer: ReturnType<typeof setTimeout> | null = null
let connectionGateConnectingStartedAt = 0
let connectionGateWasBlocked = true
let bootRefetchTimer: ReturnType<typeof setTimeout> | null = null
let bootRefetchSecondTimer: ReturnType<typeof setTimeout> | null = null
let bootRefetchDone = false

function clearConnectionGateTickTimer () {
  if (!connectionGateTickTimer) return
  clearInterval(connectionGateTickTimer)
  connectionGateTickTimer = null
}

function clearConnectionGateHideTimer () {
  if (!connectionGateHideTimer) return
  clearTimeout(connectionGateHideTimer)
  connectionGateHideTimer = null
}

/**
 * After the boot gate clears, re-request history for all rooms after a delay.
 * P2P replication may still be delivering older messages that weren't in the
 * Autobase linearized view when the initial history was fetched.  A second
 * pass a few seconds later catches them.
 */
function scheduleBootRefetch () {
  if (bootRefetchTimer) clearTimeout(bootRefetchTimer)
  if (bootRefetchSecondTimer) clearTimeout(bootRefetchSecondTimer)

  bootRefetchTimer = setTimeout(() => {
    for (const roomKey of state.rooms.keys()) {
      requestRoomHistory(roomKey, { count: 100 })
    }
  }, BOOT_REFETCH_DELAY_MS)

  // A second, later re-fetch for rooms with slower peer replication
  bootRefetchSecondTimer = setTimeout(() => {
    for (const roomKey of state.rooms.keys()) {
      requestRoomHistory(roomKey, { count: 100 })
    }
  }, BOOT_REFETCH_SECOND_DELAY_MS)
}


function isWsStartupQuietWindow () {
  return !wsHasEverConnected && (Date.now() - wsBootStartedAt) < WS_STARTUP_QUIET_WINDOW_MS
}

function logWsStartupNoise (message: string) {
  wsStartupLogCounter++
  if ((wsStartupLogCounter % WS_STARTUP_LOG_EVERY) !== 1) return
  console.debug(`[ws] ${message}`)
}

function logWsWarn (message: string, error?: unknown) {
  if (isWsStartupQuietWindow()) {
    logWsStartupNoise(message)
    return
  }
  if (error !== undefined) {
    console.warn(`[ws] ${message}`, error)
    return
  }
  console.warn(`[ws] ${message}`)
}

function ensureConnectionGateTicking () {
  if (connectionGateTickTimer) return
  connectionGateTickTimer = setInterval(() => {
    updateConnectionGate()
  }, CONNECTION_GATE_TICK_MS)
}

function beginConnectionGateAttemptTimer () {
  if (connectionGateConnectingStartedAt > 0) return
  connectionGateConnectingStartedAt = Date.now()
}

function startRoomDiscoveryWindow () {
  const token = ++state.boot.sessionToken
  state.boot.roomDiscoveryReady = false
  updateConnectionGate()

  setTimeout(() => {
    if (token !== state.boot.sessionToken) return
    state.boot.roomDiscoveryReady = true
    updateConnectionGate()
  }, BOOT_ROOM_DISCOVERY_WAIT_MS)
}


function clearWsConnectTimeout () {
  if (!wsConnectTimeout) return
  clearTimeout(wsConnectTimeout)
  wsConnectTimeout = null
}

function clearWsReconnectTimer () {
  if (!wsReconnectTimer) return
  clearTimeout(wsReconnectTimer)
  wsReconnectTimer = null
}

function resetBootConnectionState () {
  state.boot.connected = false
  state.boot.identityReady = false
  state.boot.roomDiscoveryReady = false
  state.boot.pendingRoomHistory.clear()
  state.boot.loadedRoomHistory.clear()
  clearHistoryTimers()
  state.boot.sessionToken++
  connectionGateConnectingStartedAt = Date.now()
  showApp()
  updateSecurityStatus()
  updateConnectionGate()
}

function scheduleReconnect (explicitDelay?: number) {
  if (wsReconnectTimer) return 0
  const delay = explicitDelay ?? wsReconnectDelay
  const adjustedDelay = isWsStartupQuietWindow() ? Math.max(delay, WS_STARTUP_MIN_RETRY_MS) : delay
  wsReconnectDelay = Math.min(wsReconnectDelay * 2, WS_RECONNECT_MAX_MS)
  wsReconnectTimer = setTimeout(() => {
    wsReconnectTimer = null
    connect()
  }, adjustedDelay)
  return adjustedDelay
}

function connect () {
  const token = ++wsSessionToken
  clearWsConnectTimeout()
  beginConnectionGateAttemptTimer()

  if (state.ws) {
    state.ws.onopen = null
    state.ws.onmessage = null
    state.ws.onclose = null
    state.ws.onerror = null
  }

  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  try {
    state.ws = new WebSocket(`${proto}://${location.host}`)
  } catch (error) {
    logWsWarn('failed to start socket, retrying soon', error)
    resetBootConnectionState()
    scheduleReconnect()
    return
  }

  wsConnectTimeout = setTimeout(() => {
    if (token !== wsSessionToken) return
    if (state.ws?.readyState !== WebSocket.CONNECTING) return
    logWsWarn('connect timeout, forcing reconnect')
    resetBootConnectionState()
    try {
      state.ws.close()
    } catch {}
    scheduleReconnect()
  }, WS_CONNECT_TIMEOUT_MS)

  state.ws.onopen = () => {
    if (token !== wsSessionToken) return
    console.log('[ws] connected')
    wsHasEverConnected = true
    wsStartupLogCounter = 0
    clearWsConnectTimeout()
    clearWsReconnectTimer()
    wsReconnectDelay = WS_RECONNECT_BASE_MS
    state.boot.connected = true
    state.boot.identityReady = false
    state.boot.roomDiscoveryReady = false
    state.boot.pendingRoomHistory.clear()
    state.boot.loadedRoomHistory.clear()
    connectionGateConnectingStartedAt = 0
    clearHistoryTimers()
    state.boot.sessionToken++
    showApp()
    updateSecurityStatus()
    updateConnectionGate()
    requestNotificationPreferences()
  }
  state.ws.onmessage = (e: MessageEvent<string>) => {
    if (token !== wsSessionToken) return
    handleServerMessage(JSON.parse(e.data))
  }
  state.ws.onerror = (error) => {
    if (token !== wsSessionToken) return
    if (isWsStartupQuietWindow()) logWsStartupNoise('socket error while backend is still booting')
    else console.warn('[ws] socket error', error)
    if (state.ws?.readyState === WebSocket.CONNECTING || state.ws?.readyState === WebSocket.OPEN) {
      try {
        state.ws.close()
      } catch {}
    }
  }
  state.ws.onclose = () => {
    if (token !== wsSessionToken) return
    clearWsConnectTimeout()
    resetBootConnectionState()
    const reconnectDelay = scheduleReconnect()
    if (reconnectDelay <= 0) return
    if (isWsStartupQuietWindow()) logWsStartupNoise(`backend unavailable, retrying in ${reconnectDelay}ms…`)
    else console.log(`[ws] disconnected, reconnecting in ${reconnectDelay}ms…`)
  }
}

interface ServerEnvelope {
  type: string
  roomKey?: string
  link?: string
  writable?: boolean
  iceServers?: unknown
  publicKey?: string
  fullName?: string
  name?: string
  username?: string
  avatar?: string | null
  setupDone?: boolean
  presenceStatus?: string
  messages?: ClientMessage[]
  nextBeforeSeq?: number | null
  msg?: ClientMessage
  dataBase64?: string
  mimeType?: string
  fileName?: string
  content?: string
  seedPhrase?: string
  peerKey?: string
  connections?: number
  rooms?: number
  writers?: Record<string, number>
  message?: string
  notification?: { id: string; type: string; payload: Record<string, unknown>; timestamp: number; read: boolean }
  fromKey?: string
  fromName?: string
  dmKey?: string
  fromAvatar?: string | null
  timestamp?: number
  friends?: { key: string; status: 'pending-out' | 'pending-in' | 'friend' | 'blocked'; name: string; avatar?: string | null }[]
  friend?: { key: string; status: 'pending-out' | 'pending-in' | 'friend' | 'blocked'; name: string; avatar?: string | null }
  key?: string
  dmRoomKey?: string | null
  dmRoomLink?: string | null
  roomType?: string
  friendKey?: string | null
  peerName?: string | null
  peerAvatar?: string | null
  notifications?: { id: string; type: string; payload: Record<string, unknown>; timestamp: number; read: boolean }[]
  preferences?: { mutedRooms: string[], mutedUsers: string[] }
}

function applyNotificationPreferences (preferences: { mutedRooms?: unknown, mutedUsers?: unknown } | undefined) {
  const rooms = Array.isArray(preferences?.mutedRooms)
    ? preferences!.mutedRooms.map((value) => String(value || '').trim()).filter(Boolean)
    : []
  const users = Array.isArray(preferences?.mutedUsers)
    ? preferences!.mutedUsers.map((value) => String(value || '').trim()).filter(Boolean)
    : []

  state.mutedRooms = new Set(rooms)
  state.mutedUsers = new Set(users)
}

function requestNotificationPreferences () {
  send({ type: 'preferences-get' })
}

function send (msg: { type?: string; [key: string]: unknown }) {
  if (msg?.type !== 'set-presence-status') {
    noteLocalPresenceActivity?.('server')
  }
  if (state.ws?.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(msg))
  }
}

function normalizeRtcIceServers (iceServers: unknown): IceServer[] {
  if (!Array.isArray(iceServers)) return []
  return iceServers
    .map((entry: unknown) => {
      if (!entry || typeof entry !== 'object') return null
      const candidate = entry as { urls?: unknown; username?: unknown; credential?: unknown }
      const urls = Array.isArray(candidate.urls)
        ? candidate.urls.map((url: unknown) => String(url || '').trim()).filter(Boolean)
        : (String(candidate.urls || '').trim() ? [String(candidate.urls || '').trim()] : [])
      if (urls.length === 0) return null

      const normalized: IceServer = { urls }
      if (candidate.username !== undefined) normalized.username = String(candidate.username)
      if (candidate.credential !== undefined) normalized.credential = String(candidate.credential)
      return normalized
    })
    .filter((entry): entry is IceServer => Boolean(entry))
}

function handleServerMessage (msg: ServerEnvelope) {
  switch (msg.type) {
    case 'rtc-config':
      state.rtcIceServers = normalizeRtcIceServers(msg.iceServers)
      break

    case 'identity':
      if (!msg.publicKey) break
      state.boot.identityReady = true
      state.boot.pendingRoomHistory.clear()
      state.boot.loadedRoomHistory.clear()
      startRoomDiscoveryWindow()
      state.identity = { publicKey: String(msg.publicKey) }
      state.profile = {
        fullName: msg.fullName || msg.name || '',
        username: msg.username || msg.name || '',
        avatar: msg.avatar ?? null,
        setupDone: Boolean(msg.setupDone)
      }
      if (PRESENCE_STATUSES.includes(String(msg.presenceStatus || ''))) {
        state.settings.presenceStatus = String(msg.presenceStatus)
        saveClientSettings()
      }
      state.lastPresenceActivityAt = Date.now()
      updateUserPanel()
      noteLocalPresenceActivity?.('identity')
      hydrateSetupModal()
      hydrateSettingsModal()
      refreshMediaDevices().catch(() => {})
      renderFriendsHome()
      updateSecurityStatus()
      renderEmojiPicker()
      if (state.profile.setupDone) {
        dom.setupModal.classList.add('hidden')
        state.boot.profilePromptShown = true
      } else if (!state.boot.profilePromptShown) {
        showSetupModal()
        state.boot.profilePromptShown = true
      }
      updateConnectionGate()
      break

    case 'profile-updated':
      state.profile = {
        fullName: msg.fullName || msg.name || '',
        username: msg.username || msg.name || '',
        avatar: msg.avatar ?? null,
        setupDone: Boolean(msg.setupDone)
      }
      if (PRESENCE_STATUSES.includes(String(msg.presenceStatus || ''))) {
        state.settings.presenceStatus = String(msg.presenceStatus)
        saveClientSettings()
      }
      updateUserPanel()
      hydrateSetupModal()
      hydrateSettingsModal()
      renderMessages?.()
      updateMemberList?.()
      if (state.profile.setupDone) {
        dom.setupModal.classList.add('hidden')
      }
      break

    case 'preferences':
    case 'preferences-updated':
      applyNotificationPreferences(msg.preferences)
      renderServerList()
      renderFriendsHome()
      if (typeof updateMemberList === 'function') updateMemberList()
      break

    case 'room-created':
      if (!msg.roomKey || !msg.link) break
      addRoom(msg.roomKey, msg.link, { writable: msg.writable, type: 'room' })
      applyPendingCreatedRoomProfile(msg.roomKey)
      selectRoom(msg.roomKey)
      requestRoomHistory(msg.roomKey, { count: 100 })
      break

    case 'room-joined':
      if (!msg.roomKey || !msg.link) break
      addRoom(msg.roomKey, msg.link, { writable: msg.writable, type: 'room' })
      selectRoom(msg.roomKey)
      requestRoomHistory(msg.roomKey, { count: 100 })
      break

    case 'friends-list':
      if (!Array.isArray(msg.friends)) break
      state.friends.clear()
      for (const f of msg.friends) {
        if (f?.key && f?.status) {
          state.friends.set(String(f.key), {
            status: f.status,
            name: String(f.name || f.key.slice(0, 8)),
            ...(f.avatar !== undefined ? { avatar: f.avatar ? String(f.avatar) : null } : {})
          })
        }
      }
      renderFriendsHome()
      break

    // A lifecycle change: new pending record (either direction) or a pending
    // record becoming a friendship (dmRoomKey/dmRoomLink present).
    case 'friend-updated': {
      const friend = msg.friend
      if (!friend?.key || !friend?.status) break
      const key = String(friend.key)
      const becameFriend = friend.status === 'friend' && state.friends.get(key)?.status !== 'friend'

      // Update friends state BEFORE addRoom so renderServerList filters out the DM room immediately
      state.friends.set(key, {
        status: friend.status,
        name: String(friend.name || key.slice(0, 8)),
        avatar: friend.avatar ? String(friend.avatar) : null
      })

      const dmRoomKey = msg.dmRoomKey ? String(msg.dmRoomKey) : undefined
      const dmRoomLink = msg.dmRoomLink ? String(msg.dmRoomLink) : undefined
      if (dmRoomKey && dmRoomLink) {
        addRoom(dmRoomKey, dmRoomLink, { writable: true, type: 'dm', friendKey: key, peerName: String(friend.name || key.slice(0, 8)), peerAvatar: friend.avatar ? String(friend.avatar) : null })
        send({ type: 'watch-room', roomKey: dmRoomKey })
        requestRoomHistory(dmRoomKey, { count: 100 })
      }

      if (becameFriend) openDmWithFriend(key)
      renderFriendsHome()
      renderDmList()
      updateMemberList?.()
      break
    }

    case 'friend-profile-updated': {
      if (!msg.key) break
      const key = String(msg.key)
      const existing = state.friends.get(key)
      if (!existing) break
      const nextName = String(msg.name || existing.name || key)
      const nextAvatar = msg.avatar === undefined ? (existing.avatar ?? null) : (msg.avatar ? String(msg.avatar) : null)
      state.friends.set(key, { ...existing, name: nextName, avatar: nextAvatar })

      renderFriendsHome()
      updateMemberList?.()
      renderMessages?.()
      const activeDmFriend = getActiveDmRoomFriend?.()
      if (state.activeRoom && activeDmFriend?.key === key) {
        selectRoom(state.activeRoom)
      }
      break
    }

    case 'notification': {
      if (msg.notification?.type === 'mention') {
        const roomKey = String(msg.notification.payload?.roomKey || '')
        // In unmuted rooms the message event already plays tone; only ring here when room is muted.
        if (roomKey && state.mutedRooms.has(roomKey)) {
          playNotificationTone()
        }
      }
      break
    }

    case 'friend-removed': {
      if (!msg.key) break
      const removedKey = String(msg.key)
      const removedFriend = state.friends.get(removedKey)
      if (removedFriend) {
        for (const room of state.rooms.values()) {
          if (room.type === 'dm' && room.friendKey === removedKey) {
            room.peerName = removedFriend.name ?? room.peerName ?? null
            room.peerAvatar = removedFriend.avatar ?? room.peerAvatar ?? null
          }
        }
      }
      state.friends.delete(removedKey)
      renderFriendsHome()
      renderDmList()
      if (isActiveDmRoom()) updateComposerAccess()
      updateMemberList?.()
      break
    }

    case 'room-info':
      if (!msg.roomKey || !msg.link) break
      addRoom(msg.roomKey, msg.link, {
        writable: msg.writable,
        type: msg.roomType === 'dm' ? 'dm' : 'room',
        friendKey: msg.friendKey ? String(msg.friendKey) : null,
        peerName: msg.peerName ? String(msg.peerName) : null,
        peerAvatar: msg.peerAvatar ? String(msg.peerAvatar) : null
      })
      send({ type: 'watch-room', roomKey: msg.roomKey })
      requestRoomHistory(msg.roomKey, { count: 100 })
      break

    case 'room-permission': {
      if (!msg.roomKey) break
      const room = state.rooms.get(msg.roomKey)
      if (room && typeof msg.writable === 'boolean') {
        room.writable = msg.writable
        if (state.activeRoom === msg.roomKey && typeof updateComposerAccess === 'function') {
          updateComposerAccess()
        }
      }
      break
    }

    case 'room-deleted':
      if (!msg.roomKey) break
      removeRoomLocal(msg.roomKey, { navigateHome: state.activeRoom === msg.roomKey })
      break

    case 'history': {
      if (!msg.roomKey) break
      if (!state.messagesByRoom.has(msg.roomKey)) state.messagesByRoom.set(msg.roomKey, [])
      if (!state.seenSeqByRoom.has(msg.roomKey)) state.seenSeqByRoom.set(msg.roomKey, new Set())
      const roomMsgs = state.messagesByRoom.get(msg.roomKey)!
      const seenSeq = state.seenSeqByRoom.get(msg.roomKey)!

      for (const m of (msg.messages || [])) {
        if (Number.isInteger(m?._seq) && seenSeq.has(Number(m._seq))) continue
        if (!m?.id || state.seenIds.has(m.id)) continue
        state.seenIds.add(m.id)
        if (Number.isInteger(m?._seq)) seenSeq.add(Number(m._seq))
        roomMsgs.push(m)
      }

      state.historyCursorByRoom.set(msg.roomKey, Number.isInteger(msg.nextBeforeSeq) ? Number(msg.nextBeforeSeq) : null)
      state.historyLoadingByRoom.set(msg.roomKey, false)
      clearHistoryRequestTimeout(msg.roomKey)
      if (state.boot.pendingRoomHistory.has(msg.roomKey)) {
        state.boot.pendingRoomHistory.delete(msg.roomKey)
        state.boot.loadedRoomHistory.add(msg.roomKey)
      }
      updateConnectionGate()

      roomMsgs.sort((a, b) => a.timestamp - b.timestamp)
      applyMessageEdits(msg.roomKey)
      deleteMessageByID(msg.roomKey)
      rebuildMessageReactions(msg.roomKey)
      rebuildChannels(msg.roomKey)
      rebuildRoomAdmins(msg.roomKey)
      rebuildRoomOwner(msg.roomKey)
      rebuildRoomName(msg.roomKey)
      rebuildRoomProfile(msg.roomKey)
      rebuildRoomEmojiMap(msg.roomKey)
      rebuildPinnedMap(msg.roomKey)
      rebuildModerationState(msg.roomKey)

      if (state.activeRoom === msg.roomKey) {
        updateAdminControls()
        renderChannelLists()
        renderMessages()
        renderPinnedBar()
        renderEmojiPicker()
        renderAdminPanel()
        renderThreadPanel()
        renderFriendsHome()
      }
      break
    }

    case 'message': {
      if (!msg.roomKey || !msg.msg) break
      if (!state.messagesByRoom.has(msg.roomKey)) state.messagesByRoom.set(msg.roomKey, [])
      if (!state.seenSeqByRoom.has(msg.roomKey)) state.seenSeqByRoom.set(msg.roomKey, new Set())
      const roomMsgs = state.messagesByRoom.get(msg.roomKey)!
      const seenSeq = state.seenSeqByRoom.get(msg.roomKey)!

      if (Number.isInteger(msg.msg?._seq) && seenSeq.has(Number(msg.msg._seq))) break

      const hasId = Boolean(msg.msg?.id)
      if (hasId && state.seenIds.has(msg.msg.id)) break
      if (hasId) state.seenIds.add(msg.msg.id)
      if (Number.isInteger(msg.msg?._seq)) seenSeq.add(Number(msg.msg._seq))
      roomMsgs.push(msg.msg)

      // Live edit/delete/reaction events mutate state in place; the full-log
      // rebuilds only run on history replay in the 'log' case.
      const liveTargetId = applyLiveMessageEvent(msg.roomKey, msg.msg)

      const isReactionUpdate = msg.msg?.type === 'reaction' || (msg.msg?.type === 'system' && msg.msg.action === 'message-reaction')
      const isMutedRoom = state.mutedRooms.has(String(msg.roomKey))
      const isMutedUser = Boolean(msg.msg?.sender && state.mutedUsers.has(String(msg.msg.sender)))

      if (!isMutedRoom && !isMutedUser && msg.msg?.sender && msg.msg.sender !== state.identity?.publicKey && (msg.msg.type === 'text' || msg.msg.type === 'file')) {
        playNotificationTone()
      }

      if (msg.msg?.type === 'system') {
        const action = msg.msg.action
        if (action === 'channel-add') rebuildChannels(msg.roomKey)
        if (action === 'room-admin-set') rebuildRoomAdmins(msg.roomKey)
        if (action === 'room-owner-set') rebuildRoomOwner(msg.roomKey)
        if (action === 'room-name-set') rebuildRoomName(msg.roomKey)
        if (action === 'room-profile-set') rebuildRoomProfile(msg.roomKey)
        if (action === 'custom-emoji-add' || action === 'custom-emoji-remove') rebuildRoomEmojiMap(msg.roomKey)
        if (action === 'message-pin' || action === 'message-unpin') rebuildPinnedMap(msg.roomKey)
        if (action === 'room-ban' || action === 'room-unban' || action === 'room-kick' || action === 'room-unkick' || action === 'channel-kick' || action === 'channel-unkick') rebuildModerationState(msg.roomKey)
        if (action === 'presence-set' && state.activeRoom === msg.roomKey) updateMemberList()
        if (action === 'room-disband') {
          handleRoomDisband(msg.roomKey, msg.msg)
          break
        }

        if (action === 'channel-kick' && msg.msg.data?.targetKey === state.identity?.publicKey) {
          const kickedChannel = String(msg.msg.data?.channelId || '')
          if (kickedChannel && state.activeRoom === msg.roomKey) {
            const activeText = state.activeTextChannelByRoom.get(msg.roomKey)
            if (activeText === kickedChannel) {
              state.activeTextChannelByRoom.set(msg.roomKey, 'general')
            }
            const activeVoice = state.activeVoiceChannelByRoom.get(msg.roomKey)
            if (activeVoice === kickedChannel && state.activeCall) {
              endCall(true).catch(() => {})
            }
          }
        }

        if (action === 'room-kick' && msg.msg.data?.targetKey === state.identity?.publicKey) {
          if (state.activeRoom === msg.roomKey) {
            state.activeTextChannelByRoom.set(msg.roomKey, 'general')
            if (state.activeCall) {
              endCall(true).catch(() => {})
            }
          }
        }

        if (action === 'call-start') onIncomingCallStart(msg.msg, String(msg.roomKey))
        if (action === 'call-join') onIncomingCallJoin(msg.msg, String(msg.roomKey))
        if (action === 'call-signal') onIncomingCallSignal(msg.msg, String(msg.roomKey))
        if (action === 'call-end') onIncomingCallEnd(msg.msg, String(msg.roomKey))
        if (action === 'call-leave') {
          if (typeof onIncomingCallLeave === 'function') {
            onIncomingCallLeave(msg.msg, String(msg.roomKey))
          }
        }
        if (action === 'call-start' || action === 'call-end' || action === 'call-join') addCallEventCard(msg.msg)
      }

      if (state.activeRoom === msg.roomKey) {
        updateAdminControls()
        renderChannelLists()
        renderPinnedBar()
        renderEmojiPicker()
        renderAdminPanel()
        renderThreadPanel()
        renderFriendsHome()
        const isThreadReply = Boolean(msg.msg?.threadRootId)
        if (liveTargetId) {
          // Edit/delete/reaction: refresh only the affected row. When the
          // target is a thread reply its row lives in the panel (rebuilt
          // above); refresh the root's 🧵 link in the channel instead.
          const target = roomMsgs.find((m) => m?.id && String(m.id) === liveTargetId)
          updateMessageEl(target?.threadRootId ? String(target.threadRootId) : liveTargetId)
        } else if (isThreadReply) {
          // New thread replies don't appear in the channel; refresh the root's 🧵 link.
          updateMessageEl(String(msg.msg.threadRootId))
        } else if (!isReactionUpdate) {
          appendMessage(msg.msg)
          scrollToBottom()
        }
        ensureUsernameUniquenessForRoom(String(msg.roomKey))
      } else {
        if (!isReactionUpdate && !isMutedRoom) markUnread(String(msg.roomKey))
      }
      break
    }

    case 'file-data': {
      const blob = base64ToBlob(String(msg.dataBase64 || ''), msg.mimeType || 'application/octet-stream')
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = String(msg.fileName || 'download.bin')
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 2000)
      break
    }

    case 'account-seed-created':
      showSeedBackupModal(msg)
      break

    case 'seed-phrase-download': {
      downloadTextFile(String(msg.fileName || 'quibble-seed.txt'), String(msg.content || ''))
      break
    }

    case 'seed-phrase-imported':
      appAlert('Seed phrase imported. Quibble will now close so the restored identity is used on next launch.', {
        title: 'Identity restored',
        confirmText: 'Close'
      }).finally(() => {
        setTimeout(() => {
          try { window.close() } catch {}
        }, 120)
      })
      break

    case 'peer-connected':
      if (!msg.peerKey) break
      state.peers.add(String(msg.peerKey))
      updateMemberList()
      updateSecurityStatus()
      if (typeof renderChannelLists === 'function') renderChannelLists()
      break

    case 'peer-disconnected':
      if (!msg.peerKey) break
      state.peers.delete(String(msg.peerKey))
      updateMemberList()
      updateSecurityStatus()
      if (typeof renderChannelLists === 'function') renderChannelLists()
      break

    case 'swarm-stats':
      state.swarmConnections = msg.connections ?? 0
      state.swarmRooms = msg.rooms ?? 0
      state.swarmWriters = msg.writers ?? {}
      updateSecurityStatus()
      break

    case 'local-db-reset-ready':
      handleLocalDbResetReady()
      break

    case 'error':
      console.error('[server]', msg.message)
      for (const key of state.historyLoadingByRoom.keys()) {
        state.historyLoadingByRoom.set(key, false)
        clearHistoryRequestTimeout(key)
      }
      state.boot.pendingRoomHistory.clear()
      updateConnectionGate()
      appAlert(String(msg.message || 'Unknown server error'), { title: 'Server Error' })
      break
  }
}

function applyMessageEdits (roomKey: string) {
  const roomMsgs = state.messagesByRoom.get(roomKey) || []
  const byId = new Map()

  for (const entry of roomMsgs) {
    if (entry?.id) byId.set(String(entry.id), entry)
    if (entry?.type !== 'system' || entry?.action !== 'message-edit' || !entry?.data?.messageId) continue

    const target = byId.get(String(entry.data.messageId))
    if (!target || target.type !== 'text') continue

    target.text = String(entry.data.text || target.text || '')
    target.editedAt = Number(entry.timestamp) || Date.now()
  }
}

function deleteMessageByID(roomKey: string) {
  const roomMsgs = state.messagesByRoom.get(roomKey) || [];
  const byId = new Map();

  for (const entry of roomMsgs) {
    if (entry?.id) byId.set(String(entry.id), entry);
    if (
      entry?.type !== "system" ||
      entry?.action !== "message-delete" ||
      !entry?.data?.messageId
    )
      continue;

    const target = byId.get(String(entry.data.messageId));
    if (!target || (target.type !== "text" && target.type !== "file")) continue;

    target._deleted = true;
    target.text = "";
  }
}

/** Toggle one sender's reaction on a message inside a room's `messageId -> emoji -> senders` map. */
function setMessageReactionState (byMessage: Map<string, Map<string, Set<string>>>, messageId: string, emoji: string, sender: string, on: boolean) {
  if (!messageId || !emoji || !sender) return
  const messageKey = String(messageId)
  const emojiKey = String(emoji)
  const senderKey = String(sender)

  let byEmoji = byMessage.get(messageKey)
  if (!byEmoji) {
    byEmoji = new Map()
    byMessage.set(messageKey, byEmoji)
  }

  let senders = byEmoji.get(emojiKey)
  if (!senders) {
    senders = new Set()
    byEmoji.set(emojiKey, senders)
  }

  if (on) senders.add(senderKey)
  else senders.delete(senderKey)

  if (senders.size === 0) byEmoji.delete(emojiKey)
  if (byEmoji.size === 0) byMessage.delete(messageKey)
}

function rebuildMessageReactions (roomKey: string) {
  const roomMsgs = state.messagesByRoom.get(roomKey) || []
  const byMessage = new Map()

  for (const entry of roomMsgs) {
    if (entry?.type === 'reaction' && entry?.targetId && entry?.emoji && entry?.sender) {
      setMessageReactionState(byMessage, entry.targetId, entry.emoji, entry.sender, true)
      continue
    }

    if (entry?.type !== 'system' || entry?.action !== 'message-reaction') continue
    if (!entry?.data?.messageId || !entry?.data?.emoji || !entry?.sender) continue

    setMessageReactionState(byMessage, String(entry.data.messageId), String(entry.data.emoji), String(entry.sender), entry.data.on !== false)
  }

  state.messageReactionsByRoom.set(roomKey, byMessage)
}

/**
 * Apply a single live edit, delete, or reaction event in place.
 */
function applyLiveMessageEvent (roomKey: string, entry: ClientMessage): string {
  const roomMsgs = state.messagesByRoom.get(roomKey) || []
  const findById = (id: unknown) => roomMsgs.find((m) => m?.id && String(m.id) === String(id))
  const reactionsFor = (key: string) => {
    let byMessage = state.messageReactionsByRoom.get(key)
    if (!byMessage) {
      byMessage = new Map()
      state.messageReactionsByRoom.set(key, byMessage)
    }
    return byMessage
  }

  if (entry?.type === 'reaction' && entry?.targetId && entry?.emoji && entry?.sender) {
    setMessageReactionState(reactionsFor(roomKey), String(entry.targetId), String(entry.emoji), String(entry.sender), true)
    return String(entry.targetId)
  }

  if (entry?.type !== 'system') return ''

  if (entry.action === 'message-reaction' && entry?.data?.messageId && entry?.data?.emoji && entry?.sender) {
    setMessageReactionState(reactionsFor(roomKey), String(entry.data.messageId), String(entry.data.emoji), String(entry.sender), entry.data.on !== false)
    return String(entry.data.messageId)
  }

  if (entry.action === 'message-edit' && entry?.data?.messageId) {
    const target = findById(entry.data.messageId)
    if (!target || target.type !== 'text') return ''
    target.text = String(entry.data.text || target.text || '')
    target.editedAt = Number(entry.timestamp) || Date.now()
    return String(entry.data.messageId)
  }

  if (entry.action === 'message-delete' && entry?.data?.messageId) {
    const target = findById(entry.data.messageId)
    if (!target || (target.type !== 'text' && target.type !== 'file')) return ''
    target._deleted = true
    target.text = ''
    return String(entry.data.messageId)
  }

  return ''
}


function sanitizeUsername (value: unknown): string {
  return String(value || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24)
}

function generateAnonUsername () {
  return `anon${Math.floor(1000 + Math.random() * 9000)}`
}

function collectRoomTakenUsernames (roomKey: string): Set<string> {
  const taken = new Set<string>()
  const msgs = state.messagesByRoom.get(roomKey) || []
  for (const msg of msgs) {
    if (!msg?.senderName) continue
    if (msg.sender === state.identity?.publicKey) continue
    const clean = sanitizeUsername(msg.senderName)
    if (clean) taken.add(clean)
  }
  return taken
}

function buildUsernameSuggestions (baseUsername: string, taken: Set<string>): string[] {
  const base = sanitizeUsername(baseUsername) || 'anon'
  const out: string[] = []

  const add = (candidate: string) => {
    const clean = sanitizeUsername(candidate)
    if (!clean || taken.has(clean) || out.includes(clean)) return
    out.push(clean)
  }

  add(`${base}${Math.floor(100 + Math.random() * 9000)}`)
  add(`${base}${Math.floor(100 + Math.random() * 9000)}`)
  add(generateAnonUsername())

  while (out.length < 3) add(generateAnonUsername())
  return out.slice(0, 3)
}


function ensureUsernameUniquenessForRoom (roomKey: string) {
  if (!roomKey || roomKey !== state.activeRoom) return

  let current = sanitizeUsername(state.profile.username)
  if (!current) {
    current = generateAnonUsername()
    state.profile.username = current
  }

  const taken = collectRoomTakenUsernames(roomKey)
  if (!taken.has(current)) {
    state.usernameConflictByRoom.delete(roomKey)
    closeUsernameConflictModal()
    return
  }

  const existing = state.usernameConflictByRoom.get(roomKey)
  const suggestions = existing?.base === current
    ? existing.suggestions
    : buildUsernameSuggestions(current, taken)

  state.usernameConflictByRoom.set(roomKey, {
    base: current,
    suggestions,
    taken: [...taken]
  })

  openUsernameConflictModal(roomKey, current, suggestions)
}


