/* ===================================================================
   Video/voice calling for Quibble
   ===================================================================
   Built on PeerJS. PeerJS normally signals through a central broker;
   here its signaling rides the Autobase 'call-signal' channel instead
   (see app.calls.peerjs-adapter.ts), so calls stay fully P2P with no
   signaling server - the same replication layer already used for chat.

   The Autobase channel also announces call-start / call-join / call-end
   so every member's UI stays in sync. Media flows P2P (DTLS/SRTP), with
   TURN relay in the default ICE config for symmetric NATs and firewalls.

   Peer IDs are the Hypercore public key hex strings. The call mesh is
   formed by having members already in a call dial each newcomer, which
   gives one connection per pair and scales to any number of peers. */

/* ─── Peer identity ────────────────────────────────────────────────── */

/** Return the local peer ID (Hypercore public key hex), or null if identity is not ready. */
function getLocalPeerId (): string | null {
  const pub = state.identity?.publicKey
  if (!pub) return null
  return String(pub)
}

/* ─── ICE config ───────────────────────────────────────────────────
   STUN/TURN selection lives in app.calls.peerjs-adapter.ts
   (buildClientRtcConfig), driven by server defaults + user settings. */

/** Return the current RTC configuration (STUN/TURN servers). */
function getRtcConfig (): RTCConfiguration {
  return buildClientRtcConfig()
}

/* ─── Signaling via Autobase ───────────────────────────────────────── */

/**
 * Send a call-signal message over the Autobase channel for the active call.
 * @param payload - Signal body (e.g. `{ kind: 'peerjs', ... }`).
 */
function sendCallSignal (payload: Record<string, unknown>) {
  const target = typeof payload.to === 'string' ? payload.to : null
  send({
    type: 'call-signal',
    roomKey: state.activeCall?.roomKey,
    channelId: state.activeCall?.channelId,
    callId: state.activeCall?.id,
    target,
    signal: payload
  })
}

/**
 * Return the `CallParticipant` entry for `peerId`, creating a default
 * skeleton entry if the peer is not yet tracked.
 */
function getOrCreateParticipant (peerId: string): CallParticipant {
  if (!state.callParticipants.has(peerId)) {
    state.callParticipants.set(peerId, {
      peerId,
      mediaConnection: null,
      peerConnection: null,
      stream: null,
      cameraActive: false,
      screenShareActive: false
    })
  }
  return state.callParticipants.get(peerId)!
}

/**
 * Close a participant's media connection, remove it from the map, and
 * re-render the call UI and channel lists.
 */
function removeParticipant (remotePeerId: string): void {
  const p = state.callParticipants.get(remotePeerId)
  if (p?.mediaConnection) { try { p.mediaConnection.close() } catch {} }
  state.callParticipants.delete(remotePeerId)
  renderCallUi()
  if (typeof renderChannelLists === 'function') renderChannelLists()
}

/**
 * Close every participant's media connection and clear the map.
 * Called by `endCall` before destroying the local peer.
 */
function clearAllParticipants (): void {
  for (const p of state.callParticipants.values()) {
    if (p.mediaConnection) { try { p.mediaConnection.close() } catch {} }
    if (p.stream) {
      for (const t of p.stream.getTracks()) { try { t.stop() } catch {} }
    }
  }
  state.callParticipants.clear()
}

/* ─── PeerJS mesh management ────────────────────────────────────────
   Each member runs one PeerJS peer whose signaling rides the DHT (see
   app.calls.peerjs-adapter.ts). The mesh is formed by a single rule:
   members already in the call place the outgoing call to every newcomer
   (onIncomingCallJoin). Newcomers only answer. That gives one connection
   per pair with no duplicate offers and scales to any number of peers. */

/** Lazily create the local PeerJS peer and wire incoming call answering. */
function ensurePeer (): PeerJsInstance | null {
  if (state.dhtPeer) return state.dhtPeer
  const localId = getLocalPeerId()
  if (!localId) return null

  const peer = createDhtPeer(localId)
  state.dhtPeer = peer

  peer.on('call', (incoming: PeerJsMediaConnection) => {
    if (!state.localCallStream) return
    try { incoming.answer(state.localCallStream) } catch (err) { console.error('[call] answer failed', err) }
    wireMediaConnection(incoming)
  })
  peer.on('error', (err: unknown) => console.warn('[call] peer error', err))
  peer.on('disconnected', () => { try { peer.reconnect() } catch {} })

  return peer
}

/**
 * Attach handlers to a PeerJS media connection (inbound or outbound).
 * Populates the `callParticipants` entry for the remote peer.
 */
function wireMediaConnection (mc: PeerJsMediaConnection): void {
  const remotePeerId = String(mc.peer || '')
  const p = getOrCreateParticipant(remotePeerId)
  p.mediaConnection = mc
  if (mc.peerConnection) {
    p.peerConnection = mc.peerConnection
    applyCodecPreferences(mc.peerConnection)
    monitorPeerIce(remotePeerId, mc.peerConnection)
  }

  mc.on('stream', (stream: MediaStream) => {
    p.stream = stream
    renderCallUi()
    applyCallBitrate(state.settings.callBitrateMode || 'auto')
  })
  mc.on('close', () => removeParticipant(remotePeerId))
  mc.on('error', (err: unknown) => {
    console.warn('[call] media connection error', err)
    removeParticipant(remotePeerId)
  })
}

/**
 * Watch ICE and connection state on an RTCPeerConnection.
 * Restarts ICE on failure/disconnection; cleans up on terminal failure.
 * Uses `addEventListener` (not property assignment) to avoid clobbering
 * PeerJS's own internal handlers.
 */
function monitorPeerIce (remotePeerId: string, pc: RTCPeerConnection): void {
  let restartCount = 0

  pc.addEventListener('iceconnectionstatechange', () => {
    if (pc.iceConnectionState === 'failed') {
      if (restartCount < 3) {
        restartCount++
        try { pc.restartIce() } catch {}
      } else {
        removeParticipant(remotePeerId)
      }
    } else if (pc.iceConnectionState === 'disconnected') {
      setTimeout(() => {
        if (pc.iceConnectionState === 'disconnected') { try { pc.restartIce() } catch {} }
      }, 3000)
    } else if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
      restartCount = 0
    }
  })

  pc.addEventListener('connectionstatechange', () => {
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
      removeParticipant(remotePeerId)
    }
  })
}

/* ─── Outgoing call to a remote peer ───────────────────────────────── */

/**
 * Place an outgoing PeerJS media call to `remotePeerId`.
 * No-op if already connected or if the local stream is unavailable.
 */
function callPeer (remotePeerId: string): void {
  if (!state.localCallStream) { console.error('[call] callPeer: no local stream'); return }
  if (!remotePeerId || remotePeerId === getLocalPeerId()) return
  if (state.callParticipants.has(remotePeerId)) return  // already connected

  const peer = ensurePeer()
  if (!peer) return
  try {
    const mc = peer.call(remotePeerId, state.localCallStream)
    wireMediaConnection(mc)
  } catch (err) {
    console.error('[call] callPeer failed', err)
  }
}

/* ─── Scope helpers ──────────────────────────────────────────────── */

/**
 * Resolve the call scope (voice vs text, roomKey, channelId) from the
 * current UI state and options.
 */
function resolveCallScope (opts: { inlineChannelUi?: boolean; channelId?: string } = {}) {
  const roomKey = state.activeRoom
  if (!roomKey) return null

  const inlineVoice = Boolean(opts.inlineChannelUi)
  const scope = inlineVoice ? 'voice' : 'text'

  if (scope === 'voice') {
    const channelId = opts.channelId || state.activeVoiceChannelByRoom.get(roomKey) || 'voice-general'
    return { scope, roomKey, channelId }
  }

  const channelId = state.activeTextChannelByRoom.get(roomKey) || 'general'
  return { scope, roomKey, channelId }
}

/**
 * Return true if the incoming call-start data matches the user's currently
 * visible room and channel.
 */
function callMatchesCurrentView (data: Record<string, unknown> | null | undefined, roomKey: string) {
  if (!state.activeRoom || state.activeRoom !== roomKey) return false

  const channelId = String(data?.channelId || 'general')
  const activeText  = String(state.activeTextChannelByRoom.get(state.activeRoom) || 'general')
  const activeVoice = String(state.activeVoiceChannelByRoom.get(state.activeRoom) || 'voice-general')
  if (channelId !== activeText && channelId !== activeVoice) return false

  return true
}

/**
 * Return true if the message data refers to the user's currently active
 * call (same callId and channelId).
 */
function callMatchesActiveCallScope (data: Record<string, unknown> | null | undefined) {
  if (!state.activeCall) return false
  if (String(data?.callId || '') !== String(state.activeCall.id || '')) return false

  return String(data?.channelId || 'general') === String(state.activeCall.channelId || 'general')
}

/**
 * Build a human-readable label for a call scope (e.g. "voice General"
 * or "#general").
 */
function getCallScopeLabel (scope: { scope?: string; roomKey?: string; channelId?: string }) {
  const roomKey = String(scope.roomKey || '')
  const channelId = String(scope.channelId || '')
  if (scope?.scope === 'voice') {
    const vc = getChannelById(roomKey, 'voice', channelId)
    return vc ? 'voice ' + vc.name : 'voice channel'
  }

  const tc = getChannelById(roomKey, 'text', channelId)
  return tc ? '#' + tc.name : '#general'
}

/* ─── Media acquisition ────────────────────────────────────────────── */

/**
 * Create a silent, 1-fps black canvas video track used as a placeholder
 * so every peer connection always has a video sender, even when the
 * camera is off. The track is marked `isDummy = true` so callers can
 * distinguish it from real camera tracks.
 */
function createDummyVideoTrack (): MediaStreamTrack {
  const canvas = document.createElement('canvas')
  canvas.width = 16
  canvas.height = 16
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  const stream = (canvas as any).captureStream
    ? (canvas as any).captureStream(1)
    : (canvas as any).mozCaptureStream
      ? (canvas as any).mozCaptureStream(1)
      : null
  if (stream && stream.getVideoTracks().length > 0) {
    const track = stream.getVideoTracks()[0]
    track.enabled = false
    ;(track as any).isDummy = true
    return track
  }
  throw new Error('Canvas captureStream not supported')
}

/**
 * Acquire microphone (and optionally camera) media for a call.
 * For `mode === 'video'` the camera is always requested regardless of
 * the saved setting. Falls back to audio-only if video capture fails.
 * Attaches a dummy video track when no real video track is obtained, so
 * every connection has a video sender for later `replaceTrack` calls.
 * Returns null if media access fails entirely.
 */
async function requestCallMedia (mode: string): Promise<MediaStream | null> {
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const msg = !window.isSecureContext
        ? 'Media devices are unavailable because this site is loaded over an insecure connection (HTTP). Please use HTTPS or localhost.'
        : 'Media devices are not supported or blocked by your browser.'
      console.error(msg)
      if (typeof appAlert === 'function') {
        await appAlert(msg, { title: 'Media Access Error' })
      }
      return null
    }

    const micEnabled = state.settings.micEnabled !== false
    // For video calls always request camera, regardless of persisted preference.
    const camEnabled = mode === 'video' ? true : state.settings.cameraEnabled !== false
    const audio: MediaTrackConstraintSet & { deviceId?: { exact: string } } = {
      echoCancellation: state.settings.echoCancellation !== false,
      noiseSuppression: state.settings.noiseSuppression !== false,
      autoGainControl: state.settings.autoGainControl !== false
    }
    if (state.settings.micId) audio.deviceId = { exact: state.settings.micId }
    const video: MediaTrackConstraintSet & { deviceId?: { exact: string } } = {
      width: state.settings.enableHD === false
        ? { ideal: 960, max: 1280 }
        : { ideal: 1280, max: 1920 },
      height: state.settings.enableHD === false
        ? { ideal: 540, max: 720 }
        : { ideal: 720, max: 1080 },
      frameRate: state.settings.enableHD === false
        ? { ideal: 24, max: 30 }
        : { ideal: 30, max: 30 }
    }
    if (state.settings.cameraId) video.deviceId = { exact: state.settings.cameraId }

    let constraints = null
    if (mode === 'video') {
      constraints = { audio: micEnabled ? audio : false, video: camEnabled ? video : false }
    } else {
      constraints = { audio: micEnabled ? audio : false, video: false }
    }

    let forceMutedTracks = false
    if (!constraints.audio && !constraints.video) {
      constraints = { audio, video: false }
      forceMutedTracks = true
    }

    let stream = null
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints)
    } catch (err) {
      if (constraints.video) {
        console.warn('Initial media capture with video failed, trying audio-only fallback:', err)
        constraints.video = false
        stream = await navigator.mediaDevices.getUserMedia(constraints)
      } else {
        throw err
      }
    }
    (window as any).localStream = stream

    if (mode === 'video' && camEnabled) {
      const liveVideo = stream.getVideoTracks().find((t) => t.readyState === 'live') || null
      if (!liveVideo) {
        try {
          const fallback = await navigator.mediaDevices.getUserMedia({ video: true, audio: false })
          const freshTrack = fallback.getVideoTracks()[0] || null
          if (freshTrack) {
            for (const t of stream.getVideoTracks()) { stream.removeTrack(t); try { t.stop() } catch {} }
            stream.addTrack(freshTrack)
          }
        } catch (videoErr) {
          console.warn('Video fallback capture failed:', videoErr)
        }
      }
    }

    if (stream && stream.getVideoTracks().length === 0) {
      try {
        const dummyTrack = createDummyVideoTrack()
        stream.addTrack(dummyTrack)
        console.log('Added dummy video track to call stream.')
      } catch (dummyErr) {
        console.warn('Failed to create/add dummy video track:', dummyErr)
      }
    }

    if (forceMutedTracks) {
      for (const t of stream.getTracks()) t.enabled = false
    }
    return stream
  } catch (err) {
    console.error('Call media access failed:', err)
    return null
  }
}


/* ─── Call lifecycle ───────────────────────────────────────────────── */

/**
 * Start a new call as the initiator.
 * Acquires media, initialises `state.localMedia`, announces the call to
 * peers via `start-call`, and shows the appropriate UI.
 * If a call is already active it is ended first.
 */
async function startCall (mode: string, options: { inlineChannelUi?: boolean; channelId?: string } = {}): Promise<void> {
  const scope = resolveCallScope(options)
  if (!scope) return

  const isDm = state.rooms.get(scope.roomKey)?.type === 'dm'
  if (!isDm && scope.scope === 'text') return

  if (state.activeCall) await endCall(true)

  if (isCurrentUserBannedFromRoom(scope.roomKey) || isCurrentUserKickedFromChannel(scope.roomKey, scope.channelId)) {
    await appAlert('You cannot join this channel.', { title: 'Access blocked' })
    return
  }

  const callId = Date.now().toString(36) + '-' + Math.random().toString(16).slice(2, 8)
  const stream = await requestCallMedia(mode)
  if (!stream) return

  state.activeCall = { id: callId, mode, roomKey: scope.roomKey, channelId: scope.channelId, scope: scope.scope }
  state.localCallStream = stream
  state.localMedia = {
    micEnabled: state.settings.micEnabled !== false,
    cameraEnabled: mode === 'video' ? (state.settings.cameraEnabled !== false) : false,
    screenShareActive: false
  }
  ensurePeer()

  const inlineChannelUi = Boolean(options.inlineChannelUi) && mode === 'voice'
  if (inlineChannelUi) {
    showInlineVoiceCallControls()
  } else {
    showCallStage(mode)
    attachLocalStream(stream)
  }
  applyLocalMediaTrackState()
  applyCallBitrate(state.settings.callBitrateMode || 'auto')
  ensureAutoCallBitrateLoop?.()
  if (typeof renderChannelLists === 'function') renderChannelLists()

  send({
    type: 'start-call',
    roomKey: scope.roomKey,
    scope: scope.scope,
    channelId: scope.channelId,
    callId,
    mode,
    peerId: getLocalPeerId()
  })
}

/**
 * Join an existing call as a participant.
 * Acquires media, initialises `state.localMedia`, announces the join to
 * peers via `join-call`, and shows the appropriate UI.
 * The newcomer only answers incoming connections — existing members dial us.
 */
async function joinCall (callId: string, mode: string, channelId: string, options: { scope?: string; inlineChannelUi?: boolean; peerId?: string | null } = {}): Promise<void> {
  stopRingtoneLoop()
  const stream = await requestCallMedia(mode)
  if (!stream || !state.activeRoom) return

  const isDm = state.rooms.get(state.activeRoom)?.type === 'dm'
  const scopeType = options.scope || (options.inlineChannelUi ? 'voice' : 'text')
  if (!isDm && scopeType === 'text') {
    return
  }

  const scope = {
    scope: scopeType,
    roomKey: state.activeRoom,
    channelId: channelId || state.activeTextChannelByRoom.get(state.activeRoom) || 'general'
  }

  state.activeCall = { id: callId, mode, roomKey: scope.roomKey, channelId: scope.channelId, scope: scope.scope }
  state.localCallStream = stream
  state.localMedia = {
    micEnabled: state.settings.micEnabled !== false,
    cameraEnabled: mode === 'video' ? (state.settings.cameraEnabled !== false) : false,
    screenShareActive: false
  }
  if (scope.scope === 'voice') state.activeVoiceChannelByRoom.set(state.activeRoom, scope.channelId)
  ensurePeer()

  const inlineChannelUi = Boolean(options.inlineChannelUi) && mode === 'voice' && scope.scope === 'voice'
  if (inlineChannelUi) {
    showInlineVoiceCallControls()
  } else {
    showCallStage(mode)
    attachLocalStream(stream)
  }
  applyLocalMediaTrackState()
  applyCallBitrate(state.settings.callBitrateMode || 'auto')
  ensureAutoCallBitrateLoop?.()
  if (typeof renderChannelLists === 'function') renderChannelLists()

  send({
    type: 'join-call',
    roomKey: scope.roomKey,
    scope: scope.scope,
    channelId: scope.channelId,
    callId,
    mode,
    peerId: getLocalPeerId()
  })

  // The newcomer only answers. Every member already in the call places the
  // outgoing connection to us when they see this join-call message.
}

/* ─── Incoming Autobase messages ───────────────────────────────────── */

/**
 * Handle a `start-call` system message from a remote peer.
 * Shows a ring + confirm dialog for DM calls; voice channels are
 * signalled via the channel list (no ring).
 */
async function onIncomingCallStart (msg: ClientMessage, roomKey: string): Promise<void> {
  if (!callMatchesCurrentView(msg?.data, roomKey)) return
  if (msg.sender === state.identity?.publicKey) return

  const data = (msg.data || {}) as Record<string, unknown>
  const callId = String(data.callId || '')
  const mode = String(data.mode || 'voice')
  const channelId = String(data.channelId || 'general')
  const starterPeerId = data.peerId ? String(data.peerId) : null
  const scope = {
    scope: String(data.scope || 'text'),
    roomKey,
    channelId
  }
  if (!callId) return

  if (state.activeCall) {
    const GLARE_WINDOW_MS = 30_000
    const isGlare = state.activeCall.roomKey === roomKey &&
      String(state.activeCall.channelId || 'general') === channelId &&
      String(state.activeCall.scope || 'text') === scope.scope &&
      state.activeCall.id !== callId &&
      Math.abs(Date.now() - Number(msg.timestamp || 0)) < GLARE_WINDOW_MS
    const remoteKey = String(msg.sender || '')
    const myKey = String(state.identity?.publicKey || '')
    if (!isGlare || !remoteKey || !myKey || remoteKey > myKey) return

    await endCall(true)
    joinCall(callId, mode, channelId, { scope: scope.scope, peerId: starterPeerId })
    return
  }

  const isDm = state.rooms.get(roomKey)?.type === 'dm'
  if (!isDm && scope.scope === 'text') {
    return
  }

  // the channel list and the user clicks Join when they want to connect.
  if (scope.scope === 'voice') {
    if (typeof renderChannelLists === 'function') renderChannelLists()
    return
  }

  const label = getCallScopeLabel(scope)
  startRingtoneLoop()
  const ok = await appConfirm((msg.senderName || 'Someone') + ' started a ' + mode + ' call in ' + label + '. Join?', {
    title: 'Incoming call',
    confirmText: 'Join'
  })
  stopRingtoneLoop()
  if (!ok) return

  joinCall(callId, mode, channelId, { scope: scope.scope, peerId: starterPeerId })
}

/**
 * Handle a `join-call` message: dial the newcomer and send our current
 * media-state so they can render our video tiles immediately.
 */
async function onIncomingCallJoin (msg: ClientMessage, roomKey: string): Promise<void> {
  if (!state.activeRoom || state.activeRoom !== roomKey) return
  if (!state.activeCall) return
  if (!callMatchesActiveCallScope(msg?.data || {})) return
  if (msg.sender === state.identity?.publicKey) return

  const remotePeerId = msg.data?.peerId ? String(msg.data.peerId) : ''
  if (remotePeerId && remotePeerId !== getLocalPeerId() && state.localCallStream) {
    callPeer(remotePeerId)

    // Inform the newcomer of our current camera/screen-share state so their
    // tiles render correctly without waiting for the next toggle event.
    if (state.localMedia?.cameraEnabled || state.localMedia?.screenShareActive) {
      send({
        type: 'call-signal',
        roomKey: state.activeRoom,
        channelId: state.activeCall.channelId,
        callId: state.activeCall.id,
        target: remotePeerId,
        signal: {
          kind: 'media-state',
          peerId: getLocalPeerId(),
          cameraActive: state.localMedia.cameraEnabled,
          screenShareActive: state.localMedia.screenShareActive
        }
      })
    }
  }
}

/**
 * Handle an incoming `call-signal` message.
 * Routes PeerJS signaling to the adapter; handles `media-state` signals
 * (replaces old `camera-toggle`) to update participant camera/screen state.
 */
function onIncomingCallSignal (msg: ClientMessage, _roomKey: string): void {
  if (!state.activeCall) return
  const signal = ((msg.data as Record<string, unknown> | undefined)?.signal || msg.signal) as { kind?: string } | undefined
  if (!signal) return

  if (signal.kind === 'media-state' || signal.kind === 'camera-toggle') {
    const peerId = String((signal as any).peerId || '')
    const cameraActive = Boolean((signal as any).cameraActive)
    const screenShareActive = Boolean((signal as any).screenShareActive)
    if (peerId && peerId !== getLocalPeerId()) {
      const p = getOrCreateParticipant(peerId)
      p.cameraActive = cameraActive
      p.screenShareActive = screenShareActive
      renderCallUi()
    }
    return
  }

  if (signal.kind !== 'peerjs') return
  routeInboundPeerjsSignal(signal as unknown as Parameters<typeof routeInboundPeerjsSignal>[0])
}

/**
 * Handle a remote `end-call` message — end the local call without
 * sending a reciprocal notification.
 */
function onIncomingCallEnd (msg: ClientMessage, roomKey: string): void {
  if (!state.activeRoom || state.activeRoom !== roomKey) return
  if (!state.activeCall) return
  if (!callMatchesActiveCallScope(msg?.data || {})) return
  endCall(false)
}

/* ─── End call ─────────────────────────────────────────────────────── */

/**
 * Tear down the active call.
 * Closes all participant connections, stops local tracks, clears
 * `state.localMedia`, hides the call stage, and optionally notifies
 * remote peers.
 * @param notifyRemote - Send `end-call` / `leave-call` to the room.
 */
async function endCall (notifyRemote: boolean): Promise<void> {
  if (!state.activeCall) return

  stopRingtoneLoop()

  if (typeof stopCallRecording === 'function' && state.callRecording?.active) {
    await stopCallRecording()
  }

  if (notifyRemote) {
    const isVoiceChannel = state.activeCall.scope === 'voice'
    send({
      type: isVoiceChannel ? 'leave-call' : 'end-call',
      roomKey: state.activeCall.roomKey,
      channelId: state.activeCall.channelId,
      callId: state.activeCall.id
    })
  }

  clearAllParticipants()
  if (state.dhtPeer) {
    try { state.dhtPeer.destroy() } catch {}
    state.dhtPeer = null
  }
  clearActiveDhtSocket()

  if (state.localCallStream) {
    for (const t of state.localCallStream.getTracks()) t.stop()
  }
  if (state.callScreenStream) {
    for (const t of state.callScreenStream.getTracks()) t.stop()
    state.callScreenStream = null
  }

  state.localCallStream = null
  state.activeCall = null
  state.localMedia = null;
  (window as any).localStream = null;
  (window as any).peer_stream = null
  ensureAutoCallBitrateLoop?.()
  hideCallStage()
  if (typeof renderChannelLists === 'function') renderChannelLists()
}


/** Return the ICE server list from the current RTC config. */
function getRtcIceServers () {
  return getRtcConfig().iceServers
}

/**
 * Handle a `leave-call` message from a remote peer leaving a voice channel.
 * Removes their participant entry and updates the UI.
 */
function onIncomingCallLeave (msg: ClientMessage, roomKey: string): void {
  if (!state.activeRoom || state.activeRoom !== roomKey) return
  if (!msg.sender) return

  removeParticipant(msg.sender)
}
