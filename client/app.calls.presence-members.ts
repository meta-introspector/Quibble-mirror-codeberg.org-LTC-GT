const PRESENCE_AWAY_AFTER_MS = 10 * 60 * 1000
const PRESENCE_REFRESH_INTERVAL_MS = 60 * 1000
let presenceAwayTimer: ReturnType<typeof setTimeout> | null = null
let presenceRefreshTimer: ReturnType<typeof setInterval> | null = null
let lastPresenceBroadcastAt = 0
let autoBitrateTimer: ReturnType<typeof setInterval> | null = null

/** Normalise a raw presence value to 'active' or 'away'. */
function normalizePresenceStatus (value: unknown): string {
  const status = String(value || 'active').toLowerCase()
  if (status === 'active' || status === 'away') return status
  if (status === 'online') return 'active'
  return 'away'
}

/**
 * Resolve the effective presence status, accounting for inactivity time.
 * Returns 'away' if the status is 'active' but the user has been idle for
 * more than `PRESENCE_AWAY_AFTER_MS`.
 */
function resolveEffectivePresenceStatus (status: string | null | undefined, lastActivityAt: number | null | undefined): string {
  const normalized = normalizePresenceStatus(status)
  const at = Number(lastActivityAt) || 0
  if (normalized !== 'active') return normalized
  if (!at) return 'active'
  return (Date.now() - at >= PRESENCE_AWAY_AFTER_MS) ? 'away' : 'active'
}

/**
 * Return display metadata for the current presence status: a label,
 * a CSS dot colour class, and whether the user appears online.
 */
function getPresenceMeta (statusOverride?: string | null, lastActivityAt?: number | null) {
  const status = resolveEffectivePresenceStatus(statusOverride || state.settings.presenceStatus, lastActivityAt || state.lastPresenceActivityAt)
  if (status === 'away') return { label: 'Online - Away', dotClass: 'bg-quibble-blurple', visibleOnline: true }
  return { label: 'Online - Active', dotClass: 'bg-quibble-green', visibleOnline: true }
}

/** Schedule a timer that will set the user away after inactivity elapses. */
function schedulePresenceAwayTimer (): void {
  if (presenceAwayTimer) clearTimeout(presenceAwayTimer)
  if (normalizePresenceStatus(state.settings.presenceStatus) === 'away') return

  const lastActivityAt = Number(state.lastPresenceActivityAt) || Date.now()
  const remaining = Math.max(0, PRESENCE_AWAY_AFTER_MS - (Date.now() - lastActivityAt))
  presenceAwayTimer = setTimeout(() => {
    presenceAwayTimer = null
    maybeSetPresenceAway()
  }, remaining)
}

/** Set presence to 'away' if the inactivity threshold has been reached. */
function maybeSetPresenceAway (): void {
  const lastActivityAt = Number(state.lastPresenceActivityAt) || 0
  if (!lastActivityAt) return
  if ((Date.now() - lastActivityAt) < PRESENCE_AWAY_AFTER_MS) {
    schedulePresenceAwayTimer()
    return
  }
  setPresenceStatus('away', { forceBroadcast: true, at: lastActivityAt })
}

/**
 * Set the local presence status, persist it, and broadcast to the room if
 * the status changed or `forceBroadcast` is set.
 */
function setPresenceStatus (status: string, options: { broadcast?: boolean; forceBroadcast?: boolean; at?: number } = {}): void {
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

/**
 * Record user activity and reset the presence away timer.
 * Also sends a heartbeat if the user was away or if the heartbeat
 * interval has elapsed.
 */
function noteLocalPresenceActivity (_source = 'ui'): void {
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

/** Initialise presence tracking timers and activity listeners. */
function initPresenceTracking (): void {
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

/**
 * Enable or disable local media tracks to match `state.localMedia`.
 * Uses in-call `localMedia` rather than persisted settings so that
 * toggling camera mid-call does not corrupt the saved preference.
 */
function applyLocalMediaTrackState (): void {
  if (!state.localCallStream || !state.localMedia) {
    if (typeof updateGlobalMediaButtons === 'function') updateGlobalMediaButtons()
    return
  }

  for (const track of state.localCallStream.getAudioTracks()) {
    track.enabled = state.localMedia.micEnabled
  }
  for (const track of state.localCallStream.getVideoTracks()) {
    track.enabled = state.localMedia.cameraEnabled
  }
  if (typeof updateGlobalMediaButtons === 'function') updateGlobalMediaButtons()
}

/**
 * Toggle the microphone for the current call session.
 * Writes to `state.localMedia.micEnabled` and the persisted settings
 * so the preference is remembered across calls.
 */
function toggleGlobalMicrophone (): void {
  const next = !(state.settings.micEnabled !== false)
  state.settings.micEnabled = next
  saveClientSettings()
  if (state.localMedia) state.localMedia.micEnabled = next
  applyLocalMediaTrackState()
}

/** Return the best supported MIME type for call recording, or an empty string. */
function getCallRecordingMimeType (): string {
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

/**
 * Sync the Web Audio graph used for call recording.
 * Adds source nodes for streams with live audio (local + remote) and
 * disconnects nodes for streams that are no longer active.
 * Uses `state.callParticipants` for remote streams.
 */
function syncCallRecordingAudioSources (): void {
  const recording = state.callRecording
  if (!recording.active || !recording.audioContext || !recording.audioDestination) return

  const targetStreams = new Map<string, MediaStream>()
  if (recording.includeSelf && state.localCallStream) {
    const localAudioTracks = state.localCallStream.getAudioTracks().filter((track) => track.readyState === 'live')
    if (localAudioTracks.length) targetStreams.set(`self:${state.localCallStream.id}`, state.localCallStream)
  }
  for (const [peer, participant] of state.callParticipants) {
    if (!participant.stream) continue
    const audioTracks = participant.stream.getAudioTracks().filter((track) => track.readyState === 'live')
    if (audioTracks.length) targetStreams.set(`peer:${peer}`, participant.stream)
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

/** Build a timestamped file name for a call recording download. */
function buildRecordingFileName (): string {
  const date = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
  const roomName = (state.rooms.get(state.activeCall?.roomKey || '')?.name || 'call').replace(/[^a-z0-9_-]+/gi, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').toLowerCase()
  return `quibble-${roomName || 'call'}-${stamp}.webm`
}

/** Stop an active call recording, trigger a download, and clean up state. */
async function stopCallRecording (): Promise<void> {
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
  if (typeof refreshCallControlsMenu === 'function') refreshCallControlsMenu()
}

/** Build `getUserMedia` video constraints from the current HD/device settings. */
function buildCameraConstraintsFromSettings (): MediaTrackConstraintSet & { deviceId?: { exact: string } } {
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

/**
 * Find the RTCRtpSender that carries the video track on `pc`.
 * Checks both `getSenders()` and `getTransceivers()` for compatibility.
 */
function getPeerVideoSender (pc: RTCPeerConnection): RTCRtpSender | null {
  const senders = pc.getSenders()
  console.log('[screenshare] getSenders:', senders.map(s => ({ kind: s.track?.kind ?? 'null', enabled: s.track?.enabled, readyState: s.track?.readyState })))
  const byTrack = senders.find((sender: RTCRtpSender) => sender?.track?.kind === 'video')
  if (byTrack) return byTrack

  const transceivers = pc.getTransceivers()
  console.log('[screenshare] getTransceivers:', transceivers.map(t => ({ direction: t.direction, senderKind: t.sender?.track?.kind ?? 'null', receiverKind: t.receiver?.track?.kind ?? 'null' })))
  const transceiver = transceivers.find((candidate: RTCRtpTransceiver) => {
    const senderKind = candidate?.sender?.track?.kind
    const receiverKind = candidate?.receiver?.track?.kind
    return senderKind === 'video' || receiverKind === 'video'
  })
  console.log('[screenshare] resolved sender via transceiver:', transceiver?.direction ?? 'none')
  return transceiver?.sender || null
}

/**
 * Ensure the local call stream has a real (non-dummy) live camera track.
 * Acquires a new camera track via `getUserMedia` if none is present, replacing
 * any existing dummy track. Returns the live track, or null on failure.
 */
async function ensureLocalCameraTrack (): Promise<MediaStreamTrack | null> {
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

/**
 * Replace the video track on every active peer connection.
 * Iterates `state.callParticipants` for peer connections (replacing the old
 * `peerConnections` map). Passes `null` to disable video sending.
 */
async function replaceVideoTrack (track: MediaStreamTrack | null): Promise<void> {
  console.log('[screenshare] replaceVideoTrack called, participants:', state.callParticipants.size, 'track:', track?.label ?? 'null')
  for (const participant of state.callParticipants.values()) {
    const pc = participant.peerConnection
    if (!pc) { console.warn('[screenshare] participant has no peerConnection:', participant.peerId); continue }
    console.log('[screenshare] pc state:', pc.connectionState, 'ice:', pc.iceConnectionState)
    try {
      const sender = getPeerVideoSender(pc)
      if (sender) {
        await sender.replaceTrack(track || null)
        console.log('[screenshare] replaceTrack succeeded for', participant.peerId)
      } else {
        console.warn('[screenshare] no video sender found for', participant.peerId)
      }
    } catch (err) {
      console.warn('[screenshare] replaceTrack failed for', participant.peerId, err instanceof Error ? `${err.name}: ${err.message}` : err)
    }
  }
}

/**
 * Compute the target per-connection bitrate based on network conditions,
 * peer count, and whether screen sharing is active.
 * Uses `state.callParticipants` to count connected peers.
 */
function computeAutoCallBitrate (): number {
  const peerCount = Math.max(1, state.callParticipants.size || state.peers.size || 1)
  const networkStatus = state.p2pNetworkTest?.status || 'idle'
  const hdEnabled = state.settings.enableHD !== false
  const isScreenShare = Boolean(state.callScreenStream)

  let perPeer = 1200000
  if (networkStatus === 'friendly') perPeer = 2600000
  if (networkStatus === 'unfriendly') perPeer = 900000
  if (networkStatus === 'error') perPeer = 800000

  if (!hdEnabled) perPeer = Math.min(perPeer, 700000)
  if (isScreenShare) perPeer = Math.max(perPeer, 2200000)

  const connectedBias = Math.max(1, [...state.callParticipants.values()]
    .filter(p => p.peerConnection?.connectionState === 'connected').length)
  const total = Math.floor((perPeer * connectedBias) / peerCount)
  return Math.max(240000, Math.min(8000000, total))
}

/**
 * Set the call bitrate mode ('auto' or a numeric bps value), persist it,
 * and apply the new target immediately.
 */
function setCallBitrateMode (mode: string | number): void {
  const value = String(mode || 'auto').toLowerCase()
  state.settings.callBitrateMode = value === 'auto' ? 'auto' : String(Number(value) > 0 ? Number(value) : 'auto')
  saveClientSettings()
  applyCallBitrate(state.settings.callBitrateMode)
  ensureAutoCallBitrateLoop()
}

/**
 * Start or restart the auto-bitrate adjustment loop (runs every 4 s).
 * Clears any existing timer; no-op when not in a call or when bitrate is
 * set to a fixed value.
 */
function ensureAutoCallBitrateLoop (): void {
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
