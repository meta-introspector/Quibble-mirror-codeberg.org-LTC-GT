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
  if (state.activeCall.scope !== 'voice') return

  const screenActive = Boolean(state.callScreenStream)
  const cameraVideoActive = Boolean(
    state.localCallStream &&
    state.localCallStream.getVideoTracks().some(t => !(t as any).isDummy && t.enabled && t.readyState === 'live')
  )
  const localVideoActive = screenActive || cameraVideoActive

  if (typeof setVoiceTileVideo === 'function') {
    const localStream = screenActive ? state.callScreenStream : (cameraVideoActive ? state.localCallStream : null)
    setVoiceTileVideo('local', localStream)

    for (const peerId of state.peerConnections.keys()) {
      const cameraActive = state.remoteCameraStates?.get(peerId) || false
      const stream = state.remoteStreams?.get(peerId) || null
      setVoiceTileVideo(peerId, cameraActive ? stream : null)
    }
  }

  dom.btnVideoCall?.classList.toggle('text-quibble-green', localVideoActive)
}

function showCallStage (mode: string) {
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
