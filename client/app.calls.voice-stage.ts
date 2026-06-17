const voiceSpeakerIntervals = new Map<string, { stop: () => void }>()

function getVoiceChannelName (): string {
  if (!state.activeCall) return 'Voice Channel'
  const channels = state.channelsByRoom.get(state.activeCall.roomKey || '')
  const ch = ((channels as any)?.voice || []).find((c: any) => c.id === state.activeCall!.channelId)
  return ch?.name || 'Voice Channel'
}

function getVoicePeerInfo (peerId: string): { name: string; avatar: string | null } {
  const msgs = state.messagesByRoom.get(state.activeCall?.roomKey || '') || []
  for (const m of msgs) {
    if ((m as any).sender === peerId && (m as any).senderName) {
      return { name: (m as any).senderName, avatar: (m as any).senderAvatar || null }
    }
  }
  return { name: peerId.slice(0, 8), avatar: null }
}

function setVoiceTileSpeaking (peerId: string, speaking: boolean): void {
  const tile = document.querySelector<HTMLElement>(`[data-voice-peer="${CSS.escape(peerId)}"]`)
  if (!tile) return
  const ring = tile.querySelector<HTMLElement>('[data-voice-ring]')
  if (ring) {
    ring.classList.toggle('ring-quibble-green', speaking)
    ring.classList.toggle('ring-transparent', !speaking)
  }
  const videoView = tile.querySelector<HTMLElement>('[data-voice-video-view]')
  if (videoView) {
    videoView.classList.toggle('ring-quibble-green', speaking)
    videoView.classList.toggle('ring-transparent', !speaking)
  }
}

function setVoiceTileVideo (peerId: string, stream: MediaStream | null): void {
  const tile = document.querySelector<HTMLElement>(`[data-voice-peer="${CSS.escape(peerId)}"]`)
  if (!tile) return
  const avatarView = tile.querySelector<HTMLElement>('[data-voice-avatar-view]')
  const videoView  = tile.querySelector<HTMLElement>('[data-voice-video-view]')
  const video      = videoView?.querySelector<HTMLVideoElement>('video')
  const label      = tile.querySelector<HTMLElement>('[data-voice-tile-label]')
  if (stream && video) {
    video.srcObject = stream
    avatarView?.classList.add('hidden')
    videoView?.classList.remove('hidden')
    label?.classList.add('hidden')
    tile.classList.remove('w-28')
    tile.classList.add('flex-1', 'basis-[280px]', 'min-w-[200px]')
  } else {
    if (video) video.srcObject = null
    avatarView?.classList.remove('hidden')
    videoView?.classList.add('hidden')
    label?.classList.remove('hidden')
    tile.classList.remove('flex-1', 'basis-[280px]', 'min-w-[200px]')
    tile.classList.add('w-28')
  }
}

function createVoiceTile (peerId: string, name: string, avatar: string | null, muted: boolean): HTMLElement {
  const tile = document.createElement('div')
  tile.className = 'flex flex-col items-center gap-2 w-28 transition-all duration-200'
  tile.dataset.voicePeer = peerId

  // ── Avatar view (shown by default) ──────────────────────────────────────
  const avatarView = document.createElement('div')
  avatarView.dataset.voiceAvatarView = ''

  const ring = document.createElement('div')
  ring.className = 'w-20 h-20 rounded-full ring-2 ring-transparent transition-colors duration-200 p-[3px] flex-shrink-0'
  ring.dataset.voiceRing = peerId

  const inner = document.createElement('div')
  inner.className = 'w-full h-full rounded-full bg-quibble-active overflow-hidden flex items-center justify-center relative'

  if (avatar) {
    const img = document.createElement('img')
    img.src = avatar
    img.className = 'w-full h-full object-cover'
    inner.appendChild(img)
  } else {
    const span = document.createElement('span')
    span.className = 'text-2xl font-bold text-white select-none'
    span.textContent = (name[0] || '?').toUpperCase()
    inner.appendChild(span)
  }

  if (muted) {
    const badge = document.createElement('div')
    badge.className = 'absolute bottom-0 right-0 w-5 h-5 rounded-full bg-[#da373c] flex items-center justify-center'
    badge.innerHTML = `<svg class="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M4 4l16 16"/>
      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 1v9m0 0a4 4 0 01-4-4V5a4 4 0 018 0v1m-4 3a4 4 0 004-4"/>
    </svg>`
    inner.appendChild(badge)
  }

  ring.appendChild(inner)
  avatarView.appendChild(ring)
  tile.appendChild(avatarView)

  // ── Video view (hidden by default) ──────────────────────────────────────
  const videoView = document.createElement('div')
  videoView.className = 'hidden w-full rounded-lg bg-black overflow-hidden relative ring-2 ring-transparent transition-colors duration-200'
  videoView.style.aspectRatio = '16/9'
  videoView.dataset.voiceVideoView = ''

  const video = document.createElement('video')
  video.autoplay = true
  video.playsInline = true
  if (peerId === 'local') video.muted = true
  video.className = 'w-full h-full object-cover'
  videoView.appendChild(video)

  const nameOverlay = document.createElement('div')
  nameOverlay.className = 'absolute bottom-1.5 left-2 right-2 text-white/90 text-xs font-medium drop-shadow truncate'
  nameOverlay.textContent = peerId === 'local' ? `${name} (You)` : name
  videoView.appendChild(nameOverlay)

  tile.appendChild(videoView)

  // ── Name label (visible in avatar mode, hidden in video mode) ───────────
  const label = document.createElement('span')
  label.className = 'text-white/90 text-xs text-center truncate w-full px-1'
  label.dataset.voiceTileLabel = ''
  label.textContent = peerId === 'local' ? `${name} (You)` : name
  tile.appendChild(label)

  return tile
}

function renderVoiceStageParticipants (): void {
  const container = dom.voiceParticipants
  if (!container) return
  container.innerHTML = ''

  const selfName = state.profile.fullName || state.profile.username || 'You'
  const selfMuted = state.settings.micEnabled === false
  container.appendChild(createVoiceTile('local', selfName, state.profile.avatar || null, selfMuted))

  for (const peerId of state.peerConnections.keys()) {
    const info = getVoicePeerInfo(peerId)
    container.appendChild(createVoiceTile(peerId, info.name, info.avatar, false))
  }

  startVoiceSpeakingMonitors()
  if (typeof updateVoiceChannelStageVisibility === 'function') {
    updateVoiceChannelStageVisibility()
  }
}

function startVoiceSpeakingMonitors (): void {
  stopVoiceSpeakingMonitors()

  if (state.localCallStream) {
    const m = monitorStreamVolume(state.localCallStream, (s) => setVoiceTileSpeaking('local', s))
    if (m) voiceSpeakerIntervals.set('local', m)
  }

  for (const [peerId, stream] of state.remoteStreams) {
    const m = monitorStreamVolume(stream, (s) => setVoiceTileSpeaking(peerId, s))
    if (m) voiceSpeakerIntervals.set(peerId, m)
  }
}

function stopVoiceSpeakingMonitors (): void {
  for (const m of voiceSpeakerIntervals.values()) m.stop()
  voiceSpeakerIntervals.clear()
}

function showVoiceChannelPreview (channelId: string, participants: Array<{ key: string; name: string; avatar: string | null; isSelf: boolean }>): void {
  dom.callStage?.classList.add('flex-1', 'min-h-0')
  dom.callStage?.classList.remove('flex-shrink-0', 'border-b', 'border-quibble-divider')
  dom.chatArea?.classList.add('hidden')
  dom.messageComposer?.classList.add('hidden')
  dom.dmCallHeader?.classList.add('hidden')
  dom.dmAvatarArea?.classList.add('hidden')
  dom.channelVideoBar?.classList.add('hidden')
  dom.videoGrid?.classList.add('hidden')
  dom.dmCallControls?.classList.add('hidden')

  const nameEl = dom.voiceChannelName
  const badge   = dom.voiceConnectedBadge
  const grid    = dom.voiceParticipants
  const empty   = dom.voiceEmptyState
  const joinBar = dom.voiceJoinBar

  if (nameEl) {
    const channels = state.channelsByRoom.get(state.activeRoom || '')
    const ch = ((channels as any)?.voice || []).find((c: any) => c.id === channelId)
    nameEl.textContent = ch?.name || 'Voice Channel'
  }
  if (badge) badge.classList.add('hidden')

  dom.voiceChannelStage?.classList.remove('hidden')

  if (participants.length === 0) {
    grid?.classList.add('hidden')
    empty?.classList.remove('hidden')
    joinBar?.classList.add('hidden')
  } else {
    empty?.classList.add('hidden')
    joinBar?.classList.remove('hidden')
    if (grid) {
      grid.classList.remove('hidden')
      grid.innerHTML = ''
      for (const p of participants) {
        grid.appendChild(createVoiceTile(p.isSelf ? 'local' : p.key, p.name, p.avatar, false))
      }
    }
  }
}

function showVoiceChannelStage (): void {
  dom.callStage?.classList.add('flex-1', 'min-h-0')
  dom.callStage?.classList.remove('flex-shrink-0', 'border-b', 'border-quibble-divider')

  dom.chatArea?.classList.add('hidden')
  dom.messageComposer?.classList.add('hidden')

  dom.dmCallHeader?.classList.add('hidden')
  dom.dmAvatarArea?.classList.add('hidden')
  dom.channelVideoBar?.classList.add('hidden')
  dom.videoGrid?.classList.add('hidden')
  dom.dmCallControls?.classList.remove('hidden')

  const nameEl  = dom.voiceChannelName
  const badge   = dom.voiceConnectedBadge
  const empty   = dom.voiceEmptyState
  const joinBar = dom.voiceJoinBar
  const grid    = dom.voiceParticipants

  if (nameEl) nameEl.textContent = getVoiceChannelName()
  if (badge) badge.classList.remove('hidden')
  empty?.classList.add('hidden')
  joinBar?.classList.add('hidden')
  grid?.classList.remove('hidden')

  dom.voiceChannelStage?.classList.remove('hidden')

  renderVoiceStageParticipants()
}

function hideVoiceChannelStage (): void {
  dom.voiceChannelStage?.classList.add('hidden')
  stopVoiceSpeakingMonitors()
}

function syncVoiceStageVisibility (): void {
  if (!state.activeCall || state.activeCall.scope !== 'voice') return

  const inCallRoom = state.activeRoom === state.activeCall.roomKey
  if (!inCallRoom) {
    hideVoiceChannelStage()
    dom.callStage?.classList.add('hidden')
    dom.callStage?.classList.remove('flex-1', 'min-h-0')
    dom.callStage?.classList.add('flex-shrink-0', 'border-b', 'border-quibble-divider')
    dom.chatArea?.classList.remove('hidden')
    dom.messageComposer?.classList.remove('hidden')
  }
}
