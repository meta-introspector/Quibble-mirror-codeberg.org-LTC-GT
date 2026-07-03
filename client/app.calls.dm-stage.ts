/** Return the remote friend's avatar URL from recent message history, or null. */
function getRemoteDmAvatar(): string | null {
  const friend = getActiveDmRoomFriend();
  if (!friend || !state.activeRoom) return null;
  if (friend.avatar) return friend.avatar;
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

/**
 * Analyse a stream's audio level at 100 ms intervals and call `onVolume`
 * with a boolean indicating whether the participant is currently speaking.
 * Returns a `{ stop }` handle to cancel monitoring, or null if the stream
 * has no audio tracks or the Web Audio API is unavailable.
 */
function monitorStreamVolume(
  stream: MediaStream,
  onVolume: (speaking: boolean) => void,
): { stop: () => void } | null {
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
        try { source.disconnect(); } catch {}
        try { analyser.disconnect(); } catch {}
        try { audioContext.close(); } catch {}
      },
    };
  } catch (e) {
    console.warn("Failed to start volume monitor", e);
    return null;
  }
}

/**
 * Start per-participant speaking monitors for the DM call stage.
 * Highlights the local or remote avatar container when audio is detected.
 * Safe to call repeatedly — stops previous monitors first.
 */
function startSpeakingMonitoring(): void {
  stopSpeakingMonitoring();

  const localStream = state.localCallStream;
  if (localStream) {
    const monitor = monitorStreamVolume(localStream, (speaking) => {
      dom.dmCallSelfAvatarContainer?.classList.toggle('speaking', speaking);
    });
    if (monitor) activeSpeakerIntervals.local = monitor;
  }

  // Use the first remote participant's stream for the remote avatar indicator.
  const firstRemote = [...state.callParticipants.values()].find(p => p.stream);
  if (firstRemote?.stream) {
    const monitor = monitorStreamVolume(firstRemote.stream, (speaking) => {
      dom.dmCallRemoteAvatarContainer?.classList.toggle('speaking', speaking);
    });
    if (monitor) activeSpeakerIntervals.remote = monitor;
  }
}

/** Stop all active DM speaking monitors. */
function stopSpeakingMonitoring(): void {
  if (activeSpeakerIntervals.local) {
    activeSpeakerIntervals.local.stop();
    activeSpeakerIntervals.local = undefined;
  }
  if (activeSpeakerIntervals.remote) {
    activeSpeakerIntervals.remote.stop();
    activeSpeakerIntervals.remote = undefined;
  }
}

/**
 * Set `avatarEl` to the given image URL, or fall back to showing `initialEl`
 * with the first character of `name` as a text initial.
 */
function setAvatarEl(
  avatarEl: HTMLElement | null,
  initialEl: HTMLElement | null,
  name: string,
  avatarUrl: string | null,
): void {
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

/**
 * Show the DM call stage, populating peer name/avatar and calling
 * `renderDmCallStage` to set the initial video/avatar layout.
 * Does NOT write `state.settings.cameraEnabled` — camera state is
 * owned by `state.localMedia.cameraEnabled`.
 */
function showDmCallStage(): void {
  dom.callStage?.classList.add('flex-1', 'min-h-0');
  dom.callStage?.classList.remove('flex-shrink-0', 'border-b', 'border-quibble-divider');
  hide(dom.chatHeader);
  hide(dom.dmArea);
  hide(dom.messageComposer);

  const friend = getActiveDmRoomFriend();
  const displayName = friend ? (friend.name || friend.key.slice(0, 8)) : 'Someone';
  const friendAvatar = getRemoteDmAvatar();

  if (dom.dmCallPeerName) dom.dmCallPeerName.textContent = displayName;

  setAvatarEl(dom.dmCallPeerAvatar, dom.dmCallPeerInitial, displayName, friendAvatar);
  setAvatarEl(dom.dmCallPeerAvatarLg, dom.dmCallPeerInitialLg, displayName, friendAvatar);

  const selfName = state.profile.fullName || state.profile.username || 'You';
  setAvatarEl(dom.dmCallSelfAvatarLg, dom.dmCallSelfInitialLg, selfName, state.profile.avatar || null);

  show(dom.dmCallHeader);
  show(dom.dmCallControls);
  hide(dom.channelVideoBar);

  renderDmCallStage();
  startSpeakingMonitoring();
}
