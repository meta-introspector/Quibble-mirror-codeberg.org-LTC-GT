/**
 * Sync all call-control button states from `state.localMedia` and
 * `state.activeCall`. Reads in-call `localMedia` rather than persisted
 * settings so mid-call toggles are reflected immediately.
 */
function updateGlobalMediaButtons (): void {
  const micEnabled = state.localMedia ? state.localMedia.micEnabled : state.settings.micEnabled !== false
  const camEnabled = state.localMedia ? state.localMedia.cameraEnabled : state.settings.cameraEnabled !== false

  if (dom.btnToggleMicGlobal) {
    dom.btnToggleMicGlobal.classList.toggle('text-quibble-red', !micEnabled)
    dom.btnToggleMicGlobal.classList.toggle('bg-quibble-active', !micEnabled)
    dom.btnToggleMicGlobal.title = micEnabled ? 'Mute Microphone' : 'Unmute Microphone'
    dom.btnToggleMicGlobal.setAttribute('aria-pressed', String(!micEnabled))
  }
  if (dom.btnToggleCameraGlobal) {
    const inCall = Boolean(state.activeCall)
    toggle(dom.btnToggleCameraGlobal, inCall)
    if (inCall) {
      dom.btnToggleCameraGlobal.classList.toggle('text-quibble-green', camEnabled)
      dom.btnToggleCameraGlobal.classList.toggle('text-quibble-red', !camEnabled)
      dom.btnToggleCameraGlobal.classList.toggle('bg-quibble-active', !camEnabled)
    } else {
      dom.btnToggleCameraGlobal.classList.remove('text-quibble-green', 'text-quibble-red', 'bg-quibble-active')
    }
    dom.btnToggleCameraGlobal.title = camEnabled ? 'Disable Camera' : 'Enable Camera'
    dom.btnToggleCameraGlobal.setAttribute('aria-pressed', String(camEnabled))
  }

  toggle(dom.micDisabledSlash, !micEnabled)
  toggle(dom.cameraDisabledSlash, Boolean(state.activeCall) && !camEnabled)

  toggle(dom.callStageMicSlash, !micEnabled)
  toggle(dom.callStageCameraSlash, !camEnabled)
  dom.btnCallStageMic?.classList.toggle('text-[#da373c]', !micEnabled)
  dom.btnCallStageCamera?.classList.toggle('text-[#da373c]', !camEnabled)
  dom.btnCallStageCamera?.classList.toggle('text-quibble-green', camEnabled)
}

/**
 * Toggle the local camera on or off for the active call.
 * Unified across DM and voice scopes — writes to `state.localMedia.cameraEnabled`
 * (not persisted settings). Sends a `media-state` signal so remote peers update
 * their video tiles immediately.
 */
async function toggleGlobalCamera (): Promise<void> {
  if (!state.localMedia) return

  state.localMedia.cameraEnabled = !state.localMedia.cameraEnabled

  try {
    if (state.localMedia.cameraEnabled) {
      const camTrack = await ensureLocalCameraTrack()
      if (camTrack) await replaceVideoTrack(camTrack)
    }
  } catch (err) {
    console.warn('Failed to update local camera track:', err)
  }

  applyLocalMediaTrackState()
  sendMediaStateSignal()
  renderCallUi()
}

/**
 * Send the local participant's current camera and screen-share state to all
 * peers in the active call via a `media-state` signal.
 * Replaces the old `camera-toggle` signal and works for both DM and voice scopes.
 */
function sendMediaStateSignal (): void {
  if (!state.activeCall) return
  const signal = {
    kind: 'media-state',
    peerId: getLocalPeerId(),
    cameraActive: Boolean(state.localMedia?.cameraEnabled),
    screenShareActive: Boolean(state.localMedia?.screenShareActive)
  }
  for (const peerId of state.callParticipants.keys()) {
    send({
      type: 'call-signal',
      roomKey: state.activeCall.roomKey,
      channelId: state.activeCall.channelId,
      callId: state.activeCall.id,
      target: peerId,
      signal
    })
  }
}

/**
 * Wire a video element to be toggled to fullscreen on click.
 * Sets `cursor: zoom-in` and a helpful title attribute.
 */
function bindCallVideoFullscreen (videoEl: HTMLVideoElement | DomRef, label = 'participant'): void {
  if (!videoEl) return
  videoEl.style.cursor = 'zoom-in'
  videoEl.title = `Click to fullscreen ${label}`
  videoEl.onclick = async () => {
    try {
      if (document.fullscreenElement === videoEl) {
        await document.exitFullscreen?.()
        return
      }
      if (document.fullscreenElement) await document.exitFullscreen?.()
      await videoEl.requestFullscreen?.()
    } catch {}
  }
}

/**
 * Return all visible video elements (local + remote) for the call recording
 * canvas compositor. Only returns elements that have a media source attached.
 */
function getCallRecordingElements () {
  const includeSelf = state.callRecording.includeSelf !== false
  const tiles = []
  if (includeSelf && dom.localVideo?.srcObject) tiles.push(dom.localVideo)
  if (dom.remoteVideos) {
    const remote = Array.from(dom.remoteVideos.querySelectorAll('video'))
    for (const video of remote) {
      if (video?.srcObject) tiles.push(video)
    }
  }
  return tiles.filter((video) => video.readyState >= 2 || video.srcObject)
}

/**
 * Draw one frame of the call recording canvas (tile layout of all video
 * elements) and schedule the next frame via `requestAnimationFrame`.
 */
function drawRecordingFrame (): void {
  const recording = state.callRecording
  if (!recording.active || !recording.canvas) return
  const ctx = recording.canvas.getContext('2d')
  if (!ctx) return

  const width = recording.canvas.width
  const height = recording.canvas.height
  ctx.fillStyle = '#111827'
  ctx.fillRect(0, 0, width, height)

  const tiles = getCallRecordingElements()
  if (tiles.length === 0) {
    ctx.fillStyle = '#9ca3af'
    ctx.font = 'bold 36px sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText('Quibble Call Recording', width / 2, height / 2 - 8)
    ctx.font = '22px sans-serif'
    ctx.fillText('Audio only', width / 2, height / 2 + 34)
  } else {
    const cols = Math.ceil(Math.sqrt(tiles.length))
    const rows = Math.ceil(tiles.length / cols)
    const tileW = Math.floor(width / cols)
    const tileH = Math.floor(height / rows)

    for (let index = 0; index < tiles.length; index++) {
      const col = index % cols
      const row = Math.floor(index / cols)
      const x = col * tileW
      const y = row * tileH
      const video = tiles[index]

      ctx.fillStyle = '#000000'
      ctx.fillRect(x, y, tileW, tileH)

      const vw = Number(video.videoWidth) || tileW
      const vh = Number(video.videoHeight) || tileH
      const scale = Math.max(tileW / vw, tileH / vh)
      const dw = vw * scale
      const dh = vh * scale
      const dx = x + (tileW - dw) / 2
      const dy = y + (tileH - dh) / 2

      try { ctx.drawImage(video as unknown as CanvasImageSource, dx, dy, dw, dh) } catch {}

      const label = video === dom.localVideo ? 'You' : (video.dataset.peer || 'Peer')
      ctx.fillStyle = 'rgba(0,0,0,0.45)'
      ctx.fillRect(x + 12, y + tileH - 42, 180, 28)
      ctx.fillStyle = '#ffffff'
      ctx.font = '16px sans-serif'
      ctx.textAlign = 'left'
      ctx.fillText(label, x + 20, y + tileH - 23)
    }
  }

  recording.animationFrame = window.requestAnimationFrame(drawRecordingFrame)
}

/** Start a call recording session, wiring up canvas/audio mix and MediaRecorder. */
async function startCallRecording (): Promise<void> {
  if (!state.activeCall || state.callRecording.active) return
  if (typeof MediaRecorder === 'undefined') {
    await appAlert('Recording is not supported in this browser.', { title: 'Recording unavailable' })
    return
  }

  const recording = state.callRecording
  recording.includeSelf = state.settings.recordSelfInCall !== false
  recording.chunks = []
  recording.mimeType = getCallRecordingMimeType()

  recording.canvas = document.createElement('canvas')
  recording.canvas.width = 1280
  recording.canvas.height = 720
  recording.canvasStream = recording.canvas.captureStream(30)

  const audioContext = new (window.AudioContext || (window as any).webkitAudioContext)()
  recording.audioContext = audioContext
  recording.audioDestination = audioContext.createMediaStreamDestination()
  recording.audioSources = new Map()
  syncCallRecordingAudioSources()

  const outputTracks = [...recording.canvasStream.getVideoTracks(), ...recording.audioDestination.stream.getAudioTracks()]
  recording.mixedStream = new MediaStream(outputTracks)

  const recorderOptions: MediaRecorderOptions | undefined = recording.mimeType ? { mimeType: recording.mimeType } : undefined
  const bitrateHint = Math.max(1000000, Math.min(12000000, Number(state.settings.callBitrateMode) || computeAutoCallBitrate() || 2500000))
  if (recorderOptions) recorderOptions.videoBitsPerSecond = bitrateHint
  const recorder = recorderOptions
    ? new MediaRecorder(recording.mixedStream, recorderOptions)
    : new MediaRecorder(recording.mixedStream)

  recorder.ondataavailable = (event) => {
    if (!event.data || event.data.size <= 0) return
    recording.chunks.push(event.data)
  }

  recorder.onstop = () => {
    const parts = [...recording.chunks]
    const mime = recording.mimeType || 'video/webm'
    recording.chunks = []
    if (parts.length > 0) {
      const blob = new Blob(parts, { type: mime })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = buildRecordingFileName()
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 2000)
    }
  }

  recording.recorder = recorder
  recording.active = true
  recording.startedAt = Date.now()
  drawRecordingFrame()
  recording.audioSyncTimer = setInterval(syncCallRecordingAudioSources, 1500)
  recorder.start(1000)
  if (typeof refreshCallControlsMenu === 'function') refreshCallControlsMenu()
}

/** Toggle call recording on or off. */
async function toggleCallRecording (): Promise<void> {
  if (state.callRecording.active) {
    await stopCallRecording()
  } else {
    await startCallRecording()
  }
}

/**
 * Toggle screen sharing for the active call.
 * On stop: restores the camera track (if `localMedia.cameraEnabled`), updates
 * `localMedia.screenShareActive`, sends a `media-state` signal, and re-renders.
 * On start: captures the display, replaces the video track, sets
 * `localMedia.screenShareActive = true`, sends a signal, and re-renders.
 * `renderCallUi()` → `renderDmCallStage()` handles the `dom.localVideo` update.
 */
async function toggleCallScreenShare (): Promise<void> {
  if (!state.activeCall || !state.localCallStream) return

  if (state.callScreenStream) {
    for (const track of state.callScreenStream.getTracks()) track.stop()
    state.callScreenStream = null
    if (state.localMedia) state.localMedia.screenShareActive = false

    const cameraEnabled = state.localMedia?.cameraEnabled ?? false
    const camTrack = cameraEnabled ? (await ensureLocalCameraTrack()) : null
    await replaceVideoTrack(camTrack)

    sendMediaStateSignal()
    renderCallUi()
    dom.btnCallScreenShare?.classList.remove('bg-quibble-blurple')
    if (typeof refreshCallControlsMenu === 'function') refreshCallControlsMenu()
    return
  }

  try {
    const display = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
    const screenTrack = display.getVideoTracks()[0]
    if (!screenTrack) return

    state.callScreenStream = display
    if (state.localMedia) state.localMedia.screenShareActive = true
    await replaceVideoTrack(screenTrack)

    sendMediaStateSignal()
    renderCallUi()

    screenTrack.onended = () => {
      if (state.callScreenStream) toggleCallScreenShare().catch(() => {})
    }
    dom.btnCallScreenShare?.classList.add('bg-quibble-blurple')
    if (typeof refreshCallControlsMenu === 'function') refreshCallControlsMenu()
  } catch (err) {
    const name = err instanceof Error ? err.name : ''
    console.error('[screenshare] failed:', err instanceof Error ? `${err.name}: ${err.message}` : err)
    if (name === 'NotAllowedError') {
      const isSafari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent)
      const hint = isSafari
        ? ' On macOS, go to System Preferences → Privacy & Security → Screen Recording and enable Safari.'
        : ' Make sure you allow the browser to share your screen when prompted.'
      if (typeof appAlert === 'function') await appAlert('Screen share permission was denied.' + hint, { title: 'Screen share blocked' })
    } else if (name === 'NotSupportedError' || name === 'TypeError') {
      if (typeof appAlert === 'function') await appAlert('Screen sharing is not supported in this browser or context. Try Chrome or Firefox.', { title: 'Screen share unavailable' })
    }
  }
}

/**
 * Apply a bitrate target to all active peer connections.
 * Iterates `state.callParticipants` for peer connections (replacing the old
 * `peerConnections` map). Accepts `'auto'` to use the computed adaptive value.
 */
function applyCallBitrate (bitrate: string | number): void {
  const mode = String(bitrate || state.settings.callBitrateMode || 'auto').toLowerCase()
  const usingAuto = mode === 'auto'
  const target = usingAuto
    ? computeAutoCallBitrate()
    : (Number.isFinite(Number(mode)) ? Number(mode) : computeAutoCallBitrate())

  if (dom.callBitrate) dom.callBitrate.value = usingAuto ? 'auto' : String(target)
  if (dom.callBitrateMenu) dom.callBitrateMenu.value = usingAuto ? 'auto' : String(target)

  const effectiveVideoCap = state.settings.enableHD === false ? Math.min(target, 700000) : target
  for (const participant of state.callParticipants.values()) {
    const pc = participant.peerConnection
    if (!pc) continue
    for (const sender of pc.getSenders()) {
      if (!sender?.track?.kind || !sender?.getParameters || !sender?.setParameters) continue
      if (sender.track.kind !== 'audio' && sender.track.kind !== 'video') continue

      const params = sender.getParameters()
      if (!params.encodings || params.encodings.length === 0) params.encodings = [{}]

      if (sender.track.kind === 'audio') {
        params.encodings[0].maxBitrate = Math.max(24000, Math.min(160000, Math.floor(target / 16)))
      } else {
        params.encodings[0].maxBitrate = effectiveVideoCap
      }

      sender.setParameters(params).catch(() => {})
    }
  }

  if (typeof refreshCallControlsMenu === 'function') refreshCallControlsMenu()
}

/**
 * Sync the call controls dropdown menu with current call state.
 * Reads camera state from `state.localMedia` when in a call so that
 * mid-call toggles are reflected without touching persisted settings.
 */
function refreshCallControlsMenu (): void {
  const hasCall = Boolean(state.activeCall)
  const inCall = hasCall && state.activeCall?.roomKey === state.activeRoom
  const micEnabled = state.localMedia ? state.localMedia.micEnabled : state.settings.micEnabled !== false
  const camEnabled = state.localMedia ? state.localMedia.cameraEnabled : state.settings.cameraEnabled !== false

  if (dom.callBitrateMenu && dom.callBitrate) {
    const mode = String(state.settings.callBitrateMode || dom.callBitrate.value || 'auto')
    if (dom.callBitrate.value !== mode) dom.callBitrate.value = mode
    dom.callBitrateMenu.value = mode
    dom.callBitrateMenu.disabled = !inCall
  }

  if (dom.btnCallMicMenu) {
    dom.btnCallMicMenu.textContent = micEnabled ? 'Mute Microphone' : 'Unmute Microphone'
  }
  if (dom.btnCallCameraMenu) {
    dom.btnCallCameraMenu.textContent = camEnabled ? 'Disable Camera' : 'Enable Camera'
  }

  if (dom.btnCallScreenShareMenu) {
    dom.btnCallScreenShareMenu.textContent = state.callScreenStream ? 'Stop Screen Share' : 'Screen Share'
    dom.btnCallScreenShareMenu.disabled = !inCall
    dom.btnCallScreenShareMenu.classList.toggle('opacity-50', !inCall)
  }

  if (dom.btnCallRecordMenu) {
    dom.btnCallRecordMenu.textContent = state.callRecording.active ? 'Stop Recording' : 'Start Recording'
    dom.btnCallRecordMenu.disabled = !inCall
    dom.btnCallRecordMenu.classList.toggle('opacity-50', !inCall)
    dom.btnCallRecordMenu.classList.toggle('text-quibble-red', state.callRecording.active)
  }

  if (dom.btnCallTheaterMenu) {
    dom.btnCallTheaterMenu.textContent = state.callTheater ? 'Exit Theater Mode' : 'Theater Mode'
    dom.btnCallTheaterMenu.disabled = !inCall
    dom.btnCallTheaterMenu.classList.toggle('opacity-50', !inCall)
  }

  if (dom.btnCallFullscreenMenu) {
    const isFullscreen = Boolean(document.fullscreenElement)
    dom.btnCallFullscreenMenu.textContent = isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'
    dom.btnCallFullscreenMenu.disabled = !inCall
    dom.btnCallFullscreenMenu.classList.toggle('opacity-50', !inCall)
  }
}

// Members panel

/** Sync the members panel toggle button icon to the current `isOn` state. */
function updateMembersToggleButton (isOn = state.membersVisible): void {
  const on = Boolean(isOn)
  toggle(dom.iconMembersOn, !on)
  toggle(dom.iconMembersOff, on)
  dom.btnToggleMembers?.setAttribute('aria-pressed', String(on))
}

dom.btnToggleMembers.addEventListener('click', () => {
  state.membersVisible = !state.membersVisible
  if (state.membersVisible && state.activeRoom) dom.membersSidebar.classList.remove('hidden')
  else dom.membersSidebar.classList.add('hidden')
  updateMembersToggleButton(state.membersVisible)
})

/**
 * Re-render the members sidebar for the active room.
 * Groups members into Active and Away rows using presence state derived
 * from message history.
 */
function updateMemberList (): void {
  if (!dom.memberListActive || !dom.memberListAway) return
  dom.memberListActive.innerHTML = ''
  dom.memberListAway.innerHTML = ''

  const ownerKey = state.activeRoom ? state.roomOwnerByRoom.get(state.activeRoom) : null
  const selfStatus = resolveEffectivePresenceStatus(state.settings.presenceStatus, state.lastPresenceActivityAt)
  const selfPresence = getPresenceMeta(selfStatus, state.lastPresenceActivityAt)

  const activeRows: HTMLElement[] = []
  const awayRows: HTMLElement[] = []

  const appendByStatus = (row: HTMLElement, status: string) => {
    if (status === 'away') awayRows.push(row)
    else activeRows.push(row)
  }

  appendByStatus(createMemberEl({
    key: state.identity?.publicKey,
    name: state.profile.fullName || state.profile.username || 'You',
    avatar: state.profile.avatar,
    isOnline: selfPresence.visibleOnline,
    isAway: selfStatus === 'away',
    isSelf: true,
    isOwner: ownerKey === state.identity?.publicKey
  }), selfStatus)

  const peers = new Map()
  const peerLastActivity = new Map()
  const peerPresence = new Map()
  if (state.activeRoom) {
    const msgs = state.messagesByRoom.get(state.activeRoom) || []
    for (const m of msgs) {
      if (m.sender && m.sender !== state.identity?.publicKey && m.senderName) {
        peers.set(m.sender, {
          name: m.senderName,
          avatar: m.senderAvatar || state.friends.get(m.sender)?.avatar || null
        })
      }

      if (m?.sender && m.sender !== state.identity?.publicKey) {
        const at = Number(m.timestamp) || Date.now()
        const prev = Number(peerLastActivity.get(m.sender) || 0)
        if (at > prev) peerLastActivity.set(m.sender, at)
      }

      if (m?.type === 'system' && m?.action === 'presence-set' && m?.sender && m.sender !== state.identity?.publicKey) {
        const status = normalizePresenceStatus(m.data?.status)
        const at = Number(m.data?.at) || Number(m.timestamp) || Date.now()
        peerPresence.set(m.sender, { status, at })
      }
    }
  }

  for (const [key, peer] of peers) {
    const p = peerPresence.get(key)
    const fallbackAt = Number(peerLastActivity.get(key) || 0)
    const effective = resolveEffectivePresenceStatus(p?.status || 'active', p?.at || fallbackAt)
    appendByStatus(createMemberEl({
      key,
      name: peer.name,
      avatar: peer.avatar,
      isOnline: true,
      isAway: effective === 'away',
      isSelf: false,
      isOwner: ownerKey === key
    }), effective)
  }

  for (const row of activeRows) dom.memberListActive.appendChild(row)
  for (const row of awayRows) dom.memberListAway.appendChild(row)

  if (dom.onlineActiveCount) dom.onlineActiveCount.textContent = String(activeRows.length)
  if (dom.onlineAwayCount) dom.onlineAwayCount.textContent = String(awayRows.length)

  updateSecurityStatus()
}

/**
 * Create a member list row element for the given member.
 * Shows an avatar/initial, presence dot, friend button, and DM button.
 */
function createMemberEl ({ key, name, avatar, isOnline, isAway = false, isSelf, isOwner = false }: { key?: string; name: string; avatar?: string | null; isOnline: boolean; isAway?: boolean; isSelf: boolean; isOwner?: boolean }): HTMLElement {
  const div = document.createElement('div')
  div.className = 'flex items-center gap-3 px-2 py-1.5 rounded hover:bg-quibble-hover cursor-pointer group'
  const av = avatar ? `<img src="${avatar}" class="w-full h-full object-cover">` : getDefaultAvatar(name)
  const isFriend = key ? state.friends.get(key)?.status === 'friend' : false
  const isMuted = key ? state.mutedUsers.has(key) : false
  const muteLabel = isMuted ? 'Unmute' : 'Mute'
  const dotClass = isAway ? 'bg-quibble-blurple' : 'bg-quibble-green'
  const crownBadge = isOwner
    ? '<div style="position:absolute; top:-8px; left:50%; transform:translateX(-50%); z-index:3; pointer-events:none; line-height:1;" title="Server Owner" aria-label="Server Owner">👑</div>'
    : ''

  div.innerHTML = `
    <div class="relative flex-shrink-0">
      <div class="w-8 h-8 rounded-full bg-quibble-blurple flex items-center justify-center text-xs font-bold overflow-hidden">${av}</div>
      ${crownBadge}
      ${isOnline ? `<div class="absolute -bottom-0.5 -right-0.5 w-3 h-3 ${dotClass} rounded-full border-2 border-quibble-members"></div>` : ''}
    </div>
    <span class="text-sm text-quibble-text-s group-hover:text-quibble-text truncate flex-1 ${isMuted ? 'opacity-70' : ''}">${esc(name)}</span>
    ${(!isSelf && key) ? `<button class="mute-btn text-[11px] px-2 py-0.5 rounded bg-quibble-active text-quibble-text">${muteLabel}</button>` : ''}
    ${(!isSelf && key) ? `<button class="friend-btn text-[11px] px-2 py-0.5 rounded ${isFriend ? 'bg-quibble-green text-white' : 'bg-quibble-active text-quibble-text'}">${isFriend ? 'Friend' : 'Add'}</button>` : ''}
    ${(!isSelf && key && isFriend) ? '<button class="dm-btn text-[11px] px-2 py-0.5 rounded bg-quibble-blurple text-white">DM</button>' : ''}
  `

  div.querySelector('.mute-btn')?.addEventListener('click', () => {
    if (!key) return
    if (state.mutedUsers.has(key)) {
      send({ type: 'preferences-unmute-user', key })
    } else {
      send({ type: 'preferences-mute-user', key })
    }
  })

  div.querySelector('.friend-btn')?.addEventListener('click', () => {
    if (!key || !state.activeRoom || isFriend) return
    send({ type: 'friend-request', roomKey: state.activeRoom, targetKey: key, targetName: name })
  })
  div.querySelector('.dm-btn')?.addEventListener('click', () => {
    if (!key) return
    openDmWithFriend(key)
  })

  return div
}

// Home

dom.btnHome.addEventListener('click', () => {
  state.activeRoom = null
  state.activeSearchChannelId = null
  dom.roomTitle.textContent = 'Friends'
  dom.chatHeaderTitle.textContent = 'Friends'
  dom.chatHeaderDesc.classList.add('hidden')
  dom.headerHashIcon?.classList.add('hidden')
  dom.headerPeopleIcon?.classList.remove('hidden')
  dom.noRoomSelected.classList.remove('hidden')
  dom.channelItems.classList.add('hidden')
  dom.btnChannelInvite.classList.add('hidden')
  if (typeof closeInvitePanel === 'function') closeInvitePanel()
  dom.welcomeState.classList.remove('hidden')
  dom.chatArea.classList.add('hidden')
  dom.dmArea.classList.add('hidden')
  closeThreadPanel()
  dom.messageComposer.classList.add('hidden')
  dom.membersSidebar.classList.add('hidden')
  dom.emojiPicker.classList.add('hidden')
  dom.pinnedBar?.classList.add('hidden')
  if (dom.callEventFeed) dom.callEventFeed.innerHTML = ''
  dom.adminModal?.classList.add('hidden')
  closeUsernameConflictModal()
  clearSearchResultsView?.({ clearInput: true })
  closeThreadPanel()
  renderDmList()
  renderFriendsHome()
  renderServerList()
  updateHeaderActionVisibility?.()
})
