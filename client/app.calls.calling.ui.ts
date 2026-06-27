/**
 * Re-render the entire call UI from current state.
 * Always updates the call control buttons; then delegates to either
 * `renderDmCallStage` (DM scope) or `renderVoiceChannelStage` (voice
 * scope) depending on `state.activeCall.scope`.
 * Call this instead of calling individual render functions directly.
 */
function renderCallUi (): void {
  renderCallButtons()
  if (!state.activeCall) return
  if (state.activeCall.scope === 'voice') {
    if (typeof renderVoiceStageParticipants === 'function') {
      renderVoiceStageParticipants()
    }
    updateVoiceChannelStageButton()
  } else {
    renderDmCallStage()
  }
}

/**
 * Sync all call-control button states from `state.localMedia` and
 * `state.activeCall`. Replaces scattered calls to `refreshCallControlsMenu`
 * and `updateGlobalMediaButtons`.
 */
function renderCallButtons (): void {
  if (typeof updateGlobalMediaButtons === 'function') updateGlobalMediaButtons()
  if (typeof refreshCallControlsMenu === 'function') refreshCallControlsMenu()
}

/**
 * Sync the video-call button highlight for voice channels.
 * Green when the local user has an active camera or screen share.
 */
function updateVoiceChannelStageButton (): void {
  const screenActive = Boolean(state.callScreenStream)
  const cameraVideoActive = Boolean(
    state.localCallStream &&
    state.localCallStream.getVideoTracks().some(t => !(t as any).isDummy && t.enabled && t.readyState === 'live')
  )
  const localVideoActive = screenActive || cameraVideoActive
  dom.btnVideoCall?.classList.toggle('text-quibble-green', localVideoActive)

  if (typeof setVoiceTileVideo === 'function') {
    const localStream = screenActive ? state.callScreenStream : (cameraVideoActive ? state.localCallStream : null)
    setVoiceTileVideo('local', localStream)

    for (const [peerId, participant] of state.callParticipants) {
      setVoiceTileVideo(peerId, participant.cameraActive ? participant.stream : null)
    }
  }
}

/**
 * Render the DM call stage layout.
 * Decides avatar-area vs video-grid based on whether any participant
 * (local or remote) has active video. Manages the local video element
 * and builds remote video tiles from `state.callParticipants`.
 */
function renderDmCallStage (): void {
  if (!isActiveDmRoom() || !state.activeCall) return

  const screenActive = Boolean(state.callScreenStream)
  const localCamOn = screenActive || Boolean(state.localMedia?.cameraEnabled)
  const remoteHasVideo = [...state.callParticipants.values()].some(p =>
    p.stream?.getVideoTracks().some(t => t.enabled && t.readyState === 'live')
  )
  const hasVideo = localCamOn || remoteHasVideo

  if (hasVideo) {
    dom.dmAvatarArea?.classList.add('hidden')
    dom.videoGrid?.classList.remove('hidden')
  } else {
    dom.dmAvatarArea?.classList.remove('hidden')
    dom.videoGrid?.classList.add('hidden')
  }

  // Local video: show screen share if active, otherwise the camera stream.
  if (dom.localVideo) {
    const activeStream = state.callScreenStream || (localCamOn ? state.localCallStream : null)
    if (activeStream) {
      dom.localVideo.srcObject = activeStream
      dom.localVideo.classList.remove('hidden')
      if (typeof bindCallVideoFullscreen === 'function') bindCallVideoFullscreen(dom.localVideo, 'you')
    } else {
      dom.localVideo.srcObject = null
      dom.localVideo.classList.add('hidden')
    }
  }

  // Remote video tiles — one <video> per participant that has a stream.
  if (dom.remoteVideos) {
    for (const v of dom.remoteVideos.querySelectorAll('video')) v.srcObject = null
    dom.remoteVideos.innerHTML = ''
    for (const [peerId, participant] of state.callParticipants) {
      if (!participant.stream) continue
      const video = document.createElement('video')
      video.autoplay = true
      video.playsInline = true
      video.className = 'w-full rounded bg-black/40'
      video.dataset.peer = peerId
      video.srcObject = participant.stream
      if (typeof bindCallVideoFullscreen === 'function') bindCallVideoFullscreen(video, peerId)
      dom.remoteVideos.appendChild(video)
    }
  }
}

/* ─── Voice-channel inline controls ──────────────────────────────── */

/**
 * Show the persistent inline voice-channel controls (bottom of sidebar)
 * without opening the full call stage. Used for Discord-style voice
 * channel participation while still viewing chat.
 */
function showInlineVoiceCallControls (): void {
  dom.callStage?.classList.add('hidden')
  dom.btnEndCall?.classList.remove('hidden')
  if (dom.callStatus) dom.callStatus.textContent = 'Voice call active'

  dom.btnVoice.classList.add('text-quibble-green')
  dom.btnVideoCall.classList.remove('text-quibble-green')
  renderCallButtons()
  updateHeaderActionVisibility?.()
}

/* ─── Call stage show / hide ─────────────────────────────────────── */

/**
 * Show the full call stage for the given mode.
 * Delegates to `showDmCallStage` for DM rooms or `showVoiceChannelStage`
 * for voice channels, then sets shared status text and button colours.
 */
function showCallStage (mode: string): void {
  const isDm = isActiveDmRoom()

  if (isDm) {
    showDmCallStage()
  } else {
    showVoiceChannelStage()
  }

  dom.callStage?.classList.remove('hidden')
  dom.btnEndCall?.classList.remove('hidden')
  dom.callStatus.textContent = mode[0].toUpperCase() + mode.slice(1) + ' call active'

  dom.btnVoice.classList.add('text-quibble-green')
  dom.btnVideoCall.classList.toggle('text-quibble-green', mode === 'video')
  dom.btnCallScreenShare?.classList.toggle('bg-quibble-blurple', Boolean(state.callScreenStream))
  renderCallButtons()
  updateHeaderActionVisibility?.()
}

/**
 * Hide the call stage and restore the normal chat layout.
 * Clears video elements, resets button colours, and stops speaking monitors.
 */
function hideCallStage (): void {
  dom.callStage?.classList.add('flex-shrink-0', 'border-b', 'border-quibble-divider')
  dom.callStage?.classList.remove('flex-1', 'min-h-0')
  show(dom.chatHeader)
  if (isActiveDmRoom()) {
    show(dom.dmArea)
    show(dom.messageComposer)
  }
  stopSpeakingMonitoring()

  hide(dom.callStage)
  hide(dom.btnEndCall)

  dom.btnVoice.classList.remove('text-quibble-green')
  dom.btnVideoCall.classList.remove('text-quibble-green')
  dom.callStage?.classList.remove('call-stage-expanded')
  dom.callStage?.classList.remove('fixed', 'inset-0', 'z-40', 'bg-quibble-bg')
  state.callTheater = false
  state.callScreenStream = null

  if (dom.localVideo) {
    dom.localVideo.srcObject = null
    hide(dom.localVideo)
  }
  if (dom.remoteVideos) {
    for (const v of dom.remoteVideos.querySelectorAll('video')) v.srcObject = null
    dom.remoteVideos.innerHTML = ''
  }
  renderCallButtons()
  updateHeaderActionVisibility?.()
}

/**
 * Set `dom.localVideo.srcObject` to `stream` and show the element if the
 * stream contains a real (non-dummy) live video track.
 */
function attachLocalStream (stream: MediaStream): void {
  if (!dom.localVideo) return
  dom.localVideo.srcObject = stream
  const hasRealVideo = stream.getVideoTracks().some(t => !(t as any).isDummy && t.readyState === 'live')
  if (hasRealVideo) {
    dom.localVideo.classList.remove('hidden')
    if (typeof bindCallVideoFullscreen === 'function') bindCallVideoFullscreen(dom.localVideo, 'you')
  }
}
