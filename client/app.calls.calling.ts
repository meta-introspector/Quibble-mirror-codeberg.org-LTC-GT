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

function getLocalPeerId (): string | null {
  const pub = state.identity?.publicKey
  if (!pub) return null
  return String(pub)
}

/* ─── ICE config ───────────────────────────────────────────────────
   STUN/TURN selection lives in app.calls.peerjs-adapter.ts
   (buildClientRtcConfig), driven by server defaults + user settings. */

function getRtcConfig (): RTCConfiguration {
  return buildClientRtcConfig()
}

/* ─── Signaling via Autobase ───────────────────────────────────────── */

function sendCallSignal (payload: Record<string, unknown>) {
  send({
    type: 'call-signal',
    roomKey: state.activeCall?.roomKey,
    channelId: state.activeCall?.channelId,
    callId: state.activeCall?.id,
    signal: payload
  })
}

/* ─── PeerJS mesh management ────────────────────────────────────────
   Each member runs one PeerJS peer whose signaling rides the DHT (see
   app.calls.peerjs-adapter.ts). The mesh is formed by a single rule:
   members already in the call place the outgoing call to every newcomer
   (onIncomingCallJoin). Newcomers only answer. That gives one connection
   per pair with no duplicate offers and scales to any number of peers. */

/** Lazily create the local PeerJS peer and wire incoming calls. */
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

/** Attach handlers to a PeerJS media connection (inbound or outbound). */
function wireMediaConnection (mc: PeerJsMediaConnection) {
  const remotePeerId = String(mc.peer || '')
  state.mediaConnections.set(remotePeerId, mc)
  if (mc.peerConnection) {
    state.peerConnections.set(remotePeerId, mc.peerConnection)
    applyCodecPreferences(mc.peerConnection)
    monitorPeerIce(remotePeerId, mc.peerConnection)
  }

  mc.on('stream', (stream: MediaStream) => {
    state.remoteStreams.set(remotePeerId, stream)
    renderRemoteVideos()
    applyCallBitrate(state.settings.callBitrateMode || 'auto')
  })
  mc.on('close', () => cleanupPeer(remotePeerId))
  mc.on('error', (err: unknown) => { console.warn('[call] media connection error', err); cleanupPeer(remotePeerId) })
}

/** Restart ICE if a connection drops, mirroring the old recovery behaviour. */
function monitorPeerIce (remotePeerId: string, pc: RTCPeerConnection) {
  pc.oniceconnectionstatechange = () => {
    if (pc.iceConnectionState === 'failed') {
      try { pc.restartIce() } catch {}
    } else if (pc.iceConnectionState === 'disconnected') {
      setTimeout(() => {
        if (pc.iceConnectionState === 'disconnected') { try { pc.restartIce() } catch {} }
      }, 3000)
    }
  }

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
      cleanupPeer(remotePeerId)
    }
  }
}

function cleanupPeer (remotePeerId: string) {
  const mc = state.mediaConnections.get(remotePeerId)
  if (mc) { try { mc.close() } catch {} }
  state.mediaConnections.delete(remotePeerId)
  state.peerConnections.delete(remotePeerId)
  state.remoteStreams.delete(remotePeerId)
  state.remoteCameraStates?.delete(remotePeerId)
  renderRemoteVideos()
  if (typeof renderChannelLists === 'function') renderChannelLists()
}

/* ─── Outgoing call to a remote peer ───────────────────────────────── */

function callPeer (remotePeerId: string) {
  if (!state.localCallStream) { console.error('[call] callPeer: no local stream'); return }
  if (!remotePeerId || remotePeerId === getLocalPeerId()) return
  if (state.mediaConnections.has(remotePeerId)) return  // already connected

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

function callMatchesCurrentView (data: Record<string, unknown> | null | undefined, roomKey: string) {
  if (!state.activeRoom || state.activeRoom !== roomKey) return false

  const channelId = String(data?.channelId || 'general')
  const activeText  = String(state.activeTextChannelByRoom.get(state.activeRoom) || 'general')
  const activeVoice = String(state.activeVoiceChannelByRoom.get(state.activeRoom) || 'voice-general')
  if (channelId !== activeText && channelId !== activeVoice) return false

  return true
}

function callMatchesActiveCallScope (data: Record<string, unknown> | null | undefined) {
  if (!state.activeCall) return false
  if (String(data?.callId || '') !== String(state.activeCall.id || '')) return false

  return String(data?.channelId || 'general') === String(state.activeCall.channelId || 'general')
}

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

function createDummyVideoTrack (): MediaStreamTrack {
  const canvas = document.createElement('canvas')
  canvas.width = 640
  canvas.height = 480
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  const stream = (canvas as any).captureStream
    ? (canvas as any).captureStream(10)
    : (canvas as any).mozCaptureStream
      ? (canvas as any).mozCaptureStream(10)
      : null
  if (stream && stream.getVideoTracks().length > 0) {
    const track = stream.getVideoTracks()[0]
    track.enabled = false
    ;(track as any).isDummy = true
    return track
  }
  throw new Error('Canvas captureStream not supported')
}

async function requestCallMedia (mode: string) {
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
    const camEnabled = state.settings.cameraEnabled !== false
    const audio: MediaTrackConstraintSet & { deviceId?: { exact: string } } = {
      noiseSuppression: Boolean(state.settings.noiseCancellation),
      echoCancellation: Boolean(state.settings.noiseCancellation)
    }
    if (state.settings.micId) audio.deviceId = { exact: state.settings.micId }
    const video: MediaTrackConstraintSet & { deviceId?: { exact: string } } = {
      width: state.settings.enableHD === false
        ? { ideal: 960, max: 1280 }
        : { ideal: 1920, max: 2560 },
      height: state.settings.enableHD === false
        ? { ideal: 540, max: 720 }
        : { ideal: 1080, max: 1440 },
      frameRate: state.settings.enableHD === false
        ? { ideal: 24, max: 30 }
        : { ideal: 30, max: 60 }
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

async function startCall (mode: string, options: { inlineChannelUi?: boolean; channelId?: string } = {}) {
  const scope = resolveCallScope(options)
  if (!scope) return

  const isDm = state.rooms.get(scope.roomKey)?.type === 'dm'
  if (!isDm && scope.scope === 'text') {
    await appAlert('Calls in rooms must be joined via persistent voice channels.', { title: 'Call blocked' })
    return
  }

  if (state.activeCall) await endCall(true)

  if (isCurrentUserBannedFromRoom(scope.roomKey) || isCurrentUserKickedFromChannel(scope.roomKey, scope.channelId)) {
    await appAlert('You cannot join this channel.', { title: 'Access blocked' })
    return
  }

  const callId = Date.now().toString(36) + '-' + Math.random().toString(16).slice(2, 8)
  const stream = await requestCallMedia(mode)
  if (!stream) return

  state.voiceCallVideoActive = false
  state.remoteCameraStates = new Map()
  state.activeCall = { id: callId, mode, roomKey: scope.roomKey, channelId: scope.channelId, scope: scope.scope }
  state.localCallStream = stream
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

async function joinCall (callId: string, mode: string, channelId: string, options: { scope?: string; inlineChannelUi?: boolean; peerId?: string | null } = {}) {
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

  state.voiceCallVideoActive = false
  state.remoteCameraStates = new Map()
  state.activeCall = { id: callId, mode, roomKey: scope.roomKey, channelId: scope.channelId, scope: scope.scope }
  state.localCallStream = stream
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

async function onIncomingCallStart (msg: ClientMessage, roomKey: string) {
  if (!callMatchesCurrentView(msg?.data, roomKey)) return
  if (msg.sender === state.identity?.publicKey) return
  if (state.activeCall) return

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

  const isDm = state.rooms.get(roomKey)?.type === 'dm'
  if (!isDm && scope.scope === 'text') {
    return
  }

  // Voice channels follow Discord: no ringing, no prompt. Activity shows in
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

async function onIncomingCallJoin (msg: ClientMessage, roomKey: string) {
  if (!state.activeRoom || state.activeRoom !== roomKey) return
  if (!state.activeCall) return
  if (!callMatchesActiveCallScope(msg?.data || {})) return
  if (msg.sender === state.identity?.publicKey) return

  const remotePeerId = msg.data?.peerId ? String(msg.data.peerId) : ''
  if (remotePeerId && remotePeerId !== getLocalPeerId() && state.localCallStream) {
    callPeer(remotePeerId)

    if (state.activeCall.scope === 'voice' && state.voiceCallVideoActive) {
      send({
        type: 'call-signal',
        roomKey: state.activeRoom,
        channelId: state.activeCall.channelId,
        callId: state.activeCall.id,
        target: remotePeerId,
        signal: {
          kind: 'camera-toggle',
          peerId: getLocalPeerId(),
          cameraActive: true
        }
      })
    }
  }
}

function onIncomingCallSignal (msg: ClientMessage, _roomKey: string) {
  if (!state.activeCall) return
  const signal = ((msg.data as Record<string, unknown> | undefined)?.signal || msg.signal) as { kind?: string } | undefined
  if (!signal) return

  if (signal.kind === 'camera-toggle') {
    const peerId = String((signal as any).peerId || '')
    const cameraActive = Boolean((signal as any).cameraActive)
    if (peerId) {
      state.remoteCameraStates = state.remoteCameraStates || new Map()
      state.remoteCameraStates.set(peerId, cameraActive)
      if (typeof renderRemoteVideos === 'function') {
        renderRemoteVideos()
      } else if (typeof updateVoiceChannelStageVisibility === 'function') {
        updateVoiceChannelStageVisibility()
      }
    }
    return
  }

  if (signal.kind !== 'peerjs') return
  routeInboundPeerjsSignal(signal as unknown as Parameters<typeof routeInboundPeerjsSignal>[0])
}

function onIncomingCallEnd (msg: ClientMessage, roomKey: string) {
  if (!state.activeRoom || state.activeRoom !== roomKey) return
  if (!state.activeCall) return
  if (!callMatchesActiveCallScope(msg?.data || {})) return
  endCall(false)
}

/* ─── End call ─────────────────────────────────────────────────────── */

async function endCall (notifyRemote: boolean) {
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

  // Close all PeerJS media connections and the peer itself
  for (const mc of state.mediaConnections.values()) {
    try { mc.close() } catch {}
  }
  state.mediaConnections.clear()
  state.peerConnections.clear()
  state.remoteStreams.clear()
  if (state.dhtPeer) {
    try { state.dhtPeer.destroy() } catch {}
    state.dhtPeer = null
  }
  clearActiveDhtSocket()

  // Stop local media tracks
  if (state.localCallStream) {
    for (const t of state.localCallStream.getTracks()) t.stop()
  }
  if (state.callScreenStream) {
    for (const t of state.callScreenStream.getTracks()) t.stop()
  }

  state.localCallStream = null
  state.activeCall = null
  state.voiceCallVideoActive = false
  state.remoteCameraStates = new Map();
  (window as any).localStream = null;
  (window as any).peer_stream = null
  ensureAutoCallBitrateLoop?.()
  hideCallStage()
  if (typeof renderChannelLists === 'function') renderChannelLists()
}

/* ─── UI helpers ───────────────────────────────────────────────────── */

function showInlineVoiceCallControls () {
  dom.callStage?.classList.add('hidden')
  dom.btnEndCall?.classList.remove('hidden')
  if (dom.callStatus) dom.callStatus.textContent = 'Voice call active'

  dom.btnVoice.classList.add('text-quibble-green')
  dom.btnVideoCall.classList.remove('text-quibble-green')
  refreshCallControlsMenu()
  updateHeaderActionVisibility?.()
}

function updateVoiceChannelStageVisibility () {
  if (!state.activeCall) return

  // For non-voice channel calls (e.g. DM video calls), the stage is always shown.
  if (state.activeCall.scope !== 'voice') {
    return
  }

  // Check if local camera is active
  const localVideoActive = Boolean(
    state.localCallStream &&
    state.localCallStream.getVideoTracks().some(t => !(t as any).isDummy && t.enabled && t.readyState === 'live')
  )

  // Check if any remote video is active based on camera signal state
  let remoteVideoActive = false
  if (state.remoteCameraStates) {
    for (const cameraActive of state.remoteCameraStates.values()) {
      if (cameraActive) {
        remoteVideoActive = true
        break
      }
    }
  }

  const shouldShowStage = localVideoActive || remoteVideoActive
  if (shouldShowStage) {
    // Show the call stage
    dom.callStage?.classList.remove('hidden')
    if (dom.callStatus) {
      dom.callStatus.textContent = 'Video call active'
    }
    dom.btnVideoCall?.classList.add('text-quibble-green')

    // Update local video element visibility
    if (dom.localVideo) {
      if (localVideoActive) {
        if (dom.localVideo.srcObject !== state.localCallStream) {
          dom.localVideo.srcObject = state.localCallStream
        }
        dom.localVideo.classList.remove('hidden')
        if (typeof bindCallVideoFullscreen === 'function') {
          bindCallVideoFullscreen(dom.localVideo, 'you')
        }
      } else {
        dom.localVideo.classList.add('hidden')
      }
    }
  } else {
    // Hide the call stage, keeping voice channel active
    dom.callStage?.classList.add('hidden')
    dom.btnVideoCall?.classList.remove('text-quibble-green')
    if (dom.localVideo) {
      dom.localVideo.classList.add('hidden')
    }
  }
}

function showCallStage (mode: string) {
  const isDm = isActiveDmRoom()

  if (isDm) {
    showDmCallStage()
  } else {
    dom.callStage?.classList.add('flex-shrink-0', 'border-b', 'border-quibble-divider')
    dom.callStage?.classList.remove('flex-1', 'min-h-0')

    dom.dmCallHeader?.classList.add('hidden')
    dom.dmCallControls?.classList.add('hidden')
    dom.dmAvatarArea?.classList.add('hidden')
    dom.channelVideoBar?.classList.remove('hidden')
    dom.videoGrid?.classList.remove('hidden')
  }

  dom.callStage?.classList.remove('hidden')
  dom.btnEndCall?.classList.remove('hidden')
  dom.callStatus.textContent = mode[0].toUpperCase() + mode.slice(1) + ' call active'

  dom.btnVoice.classList.add('text-quibble-green')
  dom.btnVideoCall.classList.toggle('text-quibble-green', mode === 'video')
  dom.btnCallScreenShare?.classList.toggle('bg-quibble-blurple', Boolean(state.callScreenStream))
  refreshCallControlsMenu()
  updateHeaderActionVisibility?.()
}

function hideCallStage () {
  dom.callStage?.classList.add('flex-shrink-0', 'border-b', 'border-quibble-divider')
  dom.callStage?.classList.remove('flex-1', 'min-h-0')
  dom.chatHeader?.classList.remove('hidden')
  if (isActiveDmRoom()) {
    dom.dmArea?.classList.remove('hidden')
    dom.messageComposer?.classList.remove('hidden')
  }
  stopSpeakingMonitoring()

  dom.callStage?.classList.add('hidden')
  dom.btnEndCall?.classList.add('hidden')

  dom.btnVoice.classList.remove('text-quibble-green')
  dom.btnVideoCall.classList.remove('text-quibble-green')
  dom.callStage?.classList.remove('call-stage-expanded')
  dom.callStage?.classList.remove('fixed', 'inset-0', 'z-40', 'bg-quibble-bg')
  state.callTheater = false
  state.callScreenStream = null

  if (dom.localVideo) {
    dom.localVideo.srcObject = null
    dom.localVideo.classList.add('hidden')
  }
  if (dom.remoteVideos) dom.remoteVideos.innerHTML = ''
  updateGlobalMediaButtons()
  refreshCallControlsMenu()
  updateHeaderActionVisibility?.()
}

function attachLocalStream (stream: MediaStream) {
  if (!dom.localVideo) return
  dom.localVideo.srcObject = stream
  const hasRealVideo = stream.getVideoTracks().some(t => !(t as any).isDummy && t.readyState === 'live')
  if (hasRealVideo) {
    dom.localVideo.classList.remove('hidden')
    if (typeof bindCallVideoFullscreen === 'function') bindCallVideoFullscreen(dom.localVideo, 'you')
  }
}

/* ─── Compat stubs (referenced by other scripts) ───────────────────── */

function getRtcIceServers () {
  return getRtcConfig().iceServers
}

function onIncomingCallLeave (msg: ClientMessage, roomKey: string) {
  if (!state.activeRoom || state.activeRoom !== roomKey) return
  if (!msg.sender) return

  cleanupPeer(msg.sender)
}
