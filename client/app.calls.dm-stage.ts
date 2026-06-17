function getRemoteDmAvatar(): string | null {
  const friend = getActiveDmRoomFriend();
  if (!friend || !state.activeRoom) return null;
  const msgs = state.messagesByRoom.get(state.activeRoom) || [];
  for (const m of msgs) {
    if (m.sender && m.sender === friend.key && m.senderAvatar) {
      return m.senderAvatar;
    }
  }
  return null;
}

const activeSpeakerIntervals: {
  local?: { stop: () => void };
  remote?: { stop: () => void };
} = {};

function monitorStreamVolume(
  stream: MediaStream,
  onVolume: (speaking: boolean) => void,
) {
  if (!stream || stream.getAudioTracks().length === 0) return null;
  try {
    const audioContext = new (
      window.AudioContext || (window as any).webkitAudioContext
    )();
    const source = audioContext.createMediaStreamSource(stream);
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    const intervalId = setInterval(() => {
      try {
        analyser.getByteFrequencyData(dataArray);
        let sum = 0;
        for (let i = 0; i < bufferLength; i++) {
          sum += dataArray[i];
        }
        const average = sum / bufferLength;
        const speaking = average > 10;
        onVolume(speaking);
      } catch {}
    }, 100);

    return {
      stop: () => {
        clearInterval(intervalId);
        try {
          source.disconnect();
        } catch {}
        try {
          analyser.disconnect();
        } catch {}
        try {
          audioContext.close();
        } catch {}
      },
    };
  } catch (e) {
    console.warn("Failed to start volume monitor", e);
    return null;
  }
}

function startSpeakingMonitoring() {
  stopSpeakingMonitoring();

  const localStream = state.localCallStream;
  if (localStream) {
    const monitor = monitorStreamVolume(localStream, (speaking) => {
      dom.dmCallSelfAvatarContainer?.classList.toggle('speaking', speaking)
    });
    if (monitor) activeSpeakerIntervals.local = monitor;
  }

  const remotePeerId = [...state.remoteStreams.keys()][0];
  const remoteStream = remotePeerId
    ? state.remoteStreams.get(remotePeerId)
    : null;
  if (remoteStream) {
    const monitor = monitorStreamVolume(remoteStream, (speaking) => {
      dom.dmCallRemoteAvatarContainer?.classList.toggle('speaking', speaking)
    });
    if (monitor) activeSpeakerIntervals.remote = monitor;
  }
}

function stopSpeakingMonitoring() {
  if (activeSpeakerIntervals.local) {
    activeSpeakerIntervals.local.stop();
    activeSpeakerIntervals.local = undefined;
  }
  if (activeSpeakerIntervals.remote) {
    activeSpeakerIntervals.remote.stop();
    activeSpeakerIntervals.remote = undefined;
  }
}

function setAvatarEl(
  avatarEl: HTMLElement | null,
  initialEl: HTMLElement | null,
  name: string,
  avatarUrl: string | null,
) {
  if (avatarUrl && avatarEl) {
    (avatarEl as HTMLImageElement).src = avatarUrl;
    avatarEl.classList.remove("hidden");
    if (initialEl) initialEl.classList.add("hidden");
  } else if (initialEl) {
    initialEl.textContent = (name || "?")[0].toUpperCase();
    initialEl.classList.remove("hidden");
    if (avatarEl) avatarEl.classList.add("hidden");
  }
}

function updateDmCallStageLayout() {
  if (!isActiveDmRoom() || !state.activeCall) return;

  const localCamOn = state.settings.cameraEnabled !== false &&
    Boolean(state.localCallStream?.getVideoTracks().some(
      (t) => !(t as any).isDummy && t.readyState === 'live'
    ))
  const hasVideo = localCamOn || [...state.remoteStreams.values()].some((s) =>
    s.getVideoTracks().some((t) => t.enabled && t.readyState === 'live')
  )

  if (hasVideo) {
    dom.dmAvatarArea?.classList.add("hidden");
    dom.videoGrid?.classList.remove("hidden");
  } else {
    dom.dmAvatarArea?.classList.remove("hidden");
    dom.videoGrid?.classList.add("hidden");
  }
}

function showDmCallStage () {
  dom.callStage?.classList.add('flex-1', 'min-h-0')
  dom.callStage?.classList.remove('flex-shrink-0', 'border-b', 'border-quibble-divider')
  hide(dom.chatHeader)
  hide(dom.dmArea)
  hide(dom.messageComposer)

  const friend = getActiveDmRoomFriend()
  const displayName = friend ? (friend.name || friend.key.slice(0, 8)) : 'Someone'
  const friendAvatar = getRemoteDmAvatar()

  if (dom.dmCallPeerName) dom.dmCallPeerName.textContent = displayName

  setAvatarEl(dom.dmCallPeerAvatar, dom.dmCallPeerInitial, displayName, friendAvatar)
  setAvatarEl(dom.dmCallPeerAvatarLg, dom.dmCallPeerInitialLg, displayName, friendAvatar)

  const selfName = state.profile.fullName || state.profile.username || 'You'
  setAvatarEl(dom.dmCallSelfAvatarLg, dom.dmCallSelfInitialLg, selfName, state.profile.avatar || null)

  show(dom.dmCallHeader)
  show(dom.dmCallControls)
  hide(dom.channelVideoBar)

  state.settings.cameraEnabled = Boolean(
    state.localCallStream?.getVideoTracks().some(t => !(t as any).isDummy && t.readyState === 'live')
  )
  updateDmCallStageLayout()
  startSpeakingMonitoring()
}
