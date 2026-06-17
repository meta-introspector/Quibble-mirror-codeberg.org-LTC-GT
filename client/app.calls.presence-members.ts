const PRESENCE_AWAY_AFTER_MS = 10 * 60 * 1000
const PRESENCE_REFRESH_INTERVAL_MS = 60 * 1000
let presenceAwayTimer: ReturnType<typeof setTimeout> | null = null
let presenceRefreshTimer: ReturnType<typeof setInterval> | null = null
let lastPresenceBroadcastAt = 0
let autoBitrateTimer: ReturnType<typeof setInterval> | null = null

function normalizePresenceStatus (value: unknown) {
  const status = String(value || 'active').toLowerCase()
  if (status === 'active' || status === 'away') return status
  if (status === 'online') return 'active'
  return 'away'
}

function resolveEffectivePresenceStatus (status: string | null | undefined, lastActivityAt: number | null | undefined) {
  const normalized = normalizePresenceStatus(status)
  const at = Number(lastActivityAt) || 0
  if (normalized !== 'active') return normalized
  if (!at) return 'active'
  return (Date.now() - at >= PRESENCE_AWAY_AFTER_MS) ? 'away' : 'active'
}

function getPresenceMeta (statusOverride?: string | null, lastActivityAt?: number | null) {
  const status = resolveEffectivePresenceStatus(statusOverride || state.settings.presenceStatus, lastActivityAt || state.lastPresenceActivityAt)
  if (status === 'away') return { label: 'Online - Away', dotClass: 'bg-quibble-blurple', visibleOnline: true }
  return { label: 'Online - Active', dotClass: 'bg-quibble-green', visibleOnline: true }
}

function schedulePresenceAwayTimer () {
  if (presenceAwayTimer) clearTimeout(presenceAwayTimer)
  if (normalizePresenceStatus(state.settings.presenceStatus) === 'away') return

  const lastActivityAt = Number(state.lastPresenceActivityAt) || Date.now()
  const remaining = Math.max(0, PRESENCE_AWAY_AFTER_MS - (Date.now() - lastActivityAt))
  presenceAwayTimer = setTimeout(() => {
    presenceAwayTimer = null
    maybeSetPresenceAway()
  }, remaining)
}

function maybeSetPresenceAway () {
  const lastActivityAt = Number(state.lastPresenceActivityAt) || 0
  if (!lastActivityAt) return
  if ((Date.now() - lastActivityAt) < PRESENCE_AWAY_AFTER_MS) {
    schedulePresenceAwayTimer()
    return
  }
  setPresenceStatus('away', { forceBroadcast: true, at: lastActivityAt })
}

function setPresenceStatus (status: string, options: { broadcast?: boolean; forceBroadcast?: boolean; at?: number } = {}) {
  const nextStatus = normalizePresenceStatus(status)
  const prevStatus = normalizePresenceStatus(state.settings.presenceStatus)
  const changed = nextStatus !== prevStatus
  const at = Number(options.at) || Date.now()

  state.settings.presenceStatus = nextStatus
  saveClientSettings()

  const shouldBroadcast = options.broadcast !== false && (changed || options.forceBroadcast)
  if (shouldBroadcast && typeof send === 'function') {
    send({ type: 'set-presence-status', status: nextStatus, at })
    lastPresenceBroadcastAt = Date.now()
  }

  schedulePresenceAwayTimer()
  updateUserPanel()
  updateMemberList()
}

function noteLocalPresenceActivity (_source = 'ui') {
  const now = Date.now()
  state.lastPresenceActivityAt = now

  const current = normalizePresenceStatus(state.settings.presenceStatus)
  const shouldHeartbeat = now - lastPresenceBroadcastAt >= 120000
  if (current !== 'active' || shouldHeartbeat) {
    setPresenceStatus('active', { forceBroadcast: true, at: now })
    return
  }

  schedulePresenceAwayTimer()
  updateMemberList()
}

function initPresenceTracking () {
  if (!Number.isFinite(Number(state.lastPresenceActivityAt))) {
    state.lastPresenceActivityAt = Date.now()
  }

  state.settings.presenceStatus = normalizePresenceStatus(state.settings.presenceStatus)
  schedulePresenceAwayTimer()

  if (!presenceRefreshTimer) {
    presenceRefreshTimer = setInterval(() => {
      maybeSetPresenceAway()
      updateMemberList()
      updateUserPanel()
    }, PRESENCE_REFRESH_INTERVAL_MS)
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') noteLocalPresenceActivity('visibility')
  })

  window.addEventListener('focus', () => {
    noteLocalPresenceActivity('focus')
  })
}

function applyLocalMediaTrackState () {
  if (!state.localCallStream) {
    updateGlobalMediaButtons()
    return
  }

  const micEnabled = state.settings.micEnabled !== false
  let camEnabled = state.settings.cameraEnabled !== false
  if (state.activeCall && state.activeCall.scope === 'voice') {
    camEnabled = camEnabled && Boolean(state.voiceCallVideoActive)
  }

  for (const track of state.localCallStream.getAudioTracks()) track.enabled = micEnabled
  for (const track of state.localCallStream.getVideoTracks()) track.enabled = camEnabled
  updateGlobalMediaButtons()

  if (typeof updateVoiceChannelStageVisibility === 'function') {
    updateVoiceChannelStageVisibility()
  }
}

function toggleGlobalMicrophone () {
  state.settings.micEnabled = !(state.settings.micEnabled !== false)
  saveClientSettings()
  applyLocalMediaTrackState()
}

function getCallRecordingMimeType () {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return ''
  const candidates = [
    'video/webm;codecs=av01.0.08M.08,opus',
    'video/webm;codecs=av1,opus',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm'
  ]
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime
  }
  return ''
}

function syncCallRecordingAudioSources () {
  const recording = state.callRecording
  if (!recording.active || !recording.audioContext || !recording.audioDestination) return

  const targetStreams = new Map()
  if (recording.includeSelf && state.localCallStream) {
    const localAudioTracks = state.localCallStream.getAudioTracks().filter((track) => track.readyState === 'live')
    if (localAudioTracks.length) targetStreams.set(`self:${state.localCallStream.id}`, state.localCallStream)
  }
  for (const [peer, stream] of state.remoteStreams) {
    const audioTracks = stream.getAudioTracks().filter((track) => track.readyState === 'live')
    if (audioTracks.length) targetStreams.set(`peer:${peer}`, stream)
  }

  for (const [key, node] of recording.audioSources.entries()) {
    if (targetStreams.has(key)) continue
    try { node.disconnect() } catch {}
    recording.audioSources.delete(key)
  }

  for (const [key, stream] of targetStreams.entries()) {
    if (recording.audioSources.has(key)) continue
    try {
      const sourceNode = recording.audioContext.createMediaStreamSource(stream)
      sourceNode.connect(recording.audioDestination)
      recording.audioSources.set(key, sourceNode)
    } catch {}
  }
}

function buildRecordingFileName () {
  const date = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
  const roomName = (state.rooms.get(state.activeCall?.roomKey || '')?.name || 'call').replace(/[^a-z0-9_-]+/gi, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').toLowerCase()
  return `quibble-${roomName || 'call'}-${stamp}.webm`
}

async function stopCallRecording () {
  const recording = state.callRecording
  if (!recording.active) return

  recording.active = false
  if (recording.animationFrame) {
    cancelAnimationFrame(recording.animationFrame)
    recording.animationFrame = 0
  }
  if (recording.audioSyncTimer) {
    clearInterval(recording.audioSyncTimer)
    recording.audioSyncTimer = null
  }
  for (const node of recording.audioSources.values()) {
    try { node.disconnect() } catch {}
  }
  recording.audioSources.clear()

  const recorder = recording.recorder
  recording.recorder = null
  if (recorder && recorder.state !== 'inactive') {
    try { recorder.stop() } catch {}
  }

  if (recording.mixedStream) {
    for (const track of recording.mixedStream.getTracks()) {
      try { track.stop() } catch {}
    }
  }
  if (recording.canvasStream) {
    for (const track of recording.canvasStream.getTracks()) {
      try { track.stop() } catch {}
    }
  }
  if (recording.audioContext) {
    try { await recording.audioContext.close() } catch {}
  }

  recording.mixedStream = null
  recording.canvasStream = null
  recording.canvas = null
  recording.audioDestination = null
  recording.audioContext = null
  recording.startedAt = 0
  refreshCallControlsMenu()
}

function buildCameraConstraintsFromSettings () {
  const constraints: MediaTrackConstraintSet & { deviceId?: { exact: string } } = {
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
  if (state.settings.cameraId) constraints.deviceId = { exact: state.settings.cameraId }
  return constraints
}

function getPeerVideoSender (pc: RTCPeerConnection) {
  const byTrack = pc.getSenders().find((sender: RTCRtpSender) => sender?.track?.kind === 'video')
  if (byTrack) return byTrack
  const transceiver = pc.getTransceivers().find((candidate: RTCRtpTransceiver) => {
    const senderKind = candidate?.sender?.track?.kind
    const receiverKind = candidate?.receiver?.track?.kind
    return senderKind === 'video' || receiverKind === 'video'
  })
  return transceiver?.sender || null
}

async function ensureLocalCameraTrack () {
  if (!state.localCallStream) return null
  const existing = state.localCallStream.getVideoTracks().find((track) => !(track as any).isDummy && track.readyState === 'live') || null
  if (existing) return existing

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: buildCameraConstraintsFromSettings(), audio: false })
    const freshTrack = stream.getVideoTracks()[0] || null
    if (!freshTrack) return null

    for (const track of state.localCallStream.getVideoTracks()) {
      state.localCallStream.removeTrack(track)
      try { track.stop() } catch {}
    }
    state.localCallStream.addTrack(freshTrack)
    return freshTrack
  } catch {
    return null
  }
}

async function replaceVideoTrack (track: MediaStreamTrack | null) {
  for (const pc of state.peerConnections.values()) {
    try {
      const sender = getPeerVideoSender(pc)
      if (sender) {
        await sender.replaceTrack(track || null)
      } else if (track && state.localCallStream) {
        const sourceStream = state.callScreenStream && state.callScreenStream.getVideoTracks().includes(track)
          ? state.callScreenStream
          : state.localCallStream
        pc.addTrack(track, sourceStream)
      }
    } catch (err) {
      console.warn('replaceVideoTrack failed for peer connection:', err)
    }
  }
}

function computeAutoCallBitrate () {
  const peerCount = Math.max(1, state.peerConnections.size || state.peers.size || 1)
  const networkStatus = state.p2pNetworkTest?.status || 'idle'
  const hdEnabled = state.settings.enableHD !== false
  const isScreenShare = Boolean(state.callScreenStream)

  let perPeer = 1200000
  if (networkStatus === 'friendly') perPeer = 2600000
  if (networkStatus === 'unfriendly') perPeer = 900000
  if (networkStatus === 'error') perPeer = 800000

  if (!hdEnabled) perPeer = Math.min(perPeer, 700000)
  if (isScreenShare) perPeer = Math.max(perPeer, 2200000)

  const connectedBias = Math.max(1, [...state.peerConnections.values()].filter((pc) => pc.connectionState === 'connected').length)
  const total = Math.floor((perPeer * connectedBias) / peerCount)
  return Math.max(240000, Math.min(8000000, total))
}

function setCallBitrateMode (mode: string | number) {
  const value = String(mode || 'auto').toLowerCase()
  state.settings.callBitrateMode = value === 'auto' ? 'auto' : String(Number(value) > 0 ? Number(value) : 'auto')
  saveClientSettings()
  applyCallBitrate(state.settings.callBitrateMode)
  ensureAutoCallBitrateLoop()
}

function ensureAutoCallBitrateLoop () {
  if (autoBitrateTimer) {
    clearInterval(autoBitrateTimer)
    autoBitrateTimer = null
  }

  if (!state.activeCall || String(state.settings.callBitrateMode || 'auto') !== 'auto') return
  autoBitrateTimer = setInterval(() => {
    if (!state.activeCall || String(state.settings.callBitrateMode || 'auto') !== 'auto') {
      if (autoBitrateTimer) {
        clearInterval(autoBitrateTimer)
        autoBitrateTimer = null
      }
      return
    }
    applyCallBitrate('auto')
  }, 4000)
}
