/**
 * Scan message history to find a call-start event in `channelId` that has
 * not yet received a matching call-end. Returns `{ callId, mode }` or null.
 */
function findActiveCallInChannel (channelId: string): { callId: string; mode: string } | null {
  if (!state.activeRoom || !channelId) return null
  const roomMsgs = state.messagesByRoom.get(state.activeRoom) || []
  const endedCalls = new Set<string>()

  for (const msg of roomMsgs) {
    if (msg?.type === 'system' && msg.action === 'call-end' && msg.data?.callId) {
      endedCalls.add(String(msg.data.callId))
    }
  }

  for (let i = roomMsgs.length - 1; i >= 0; i--) {
    const msg = roomMsgs[i]
    if (msg?.type === 'system' && msg.action === 'call-start' && msg.data?.channelId === channelId) {
      const callId = String(msg.data.callId)
      if (!endedCalls.has(callId)) {
        return {
          callId,
          mode: String(msg.data.mode || 'voice')
        }
      }
    }
  }

  return null
}

/**
 * Build the current participant list for `channelId` from message history.
 * Only includes peers confirmed present via a `call-join` message AND either
 * connected in `state.callParticipants` or whose join message is < 3 s old
 * (to handle the window before PeerJS connects).
 */
function getVoiceChannelParticipants (channelId: string) {
  if (!state.activeRoom || !channelId) return []

  const selfKey = state.identity?.publicKey
  const participants = new Map()

  // Find the active call for this channel from message history — works whether
  // or not the local user has joined (enables pre-join presence like Discord).
  const activeCallInfo = findActiveCallInChannel(channelId)
  const callId = activeCallInfo?.callId

  // Whether the local user is currently in this channel's call.
  const inCall = Boolean(
    state.activeCall &&
    state.activeCall.channelId === channelId &&
    state.activeCall.id === callId
  )

  // Add self immediately when in the call (message may not have arrived yet).
  if (inCall && selfKey) {
    participants.set(selfKey, {
      name: state.profile.fullName || state.profile.username || 'You',
      avatar: state.profile.avatar || null,
      isSelf: true
    })
  }

  if (!callId) return []

  const roomMsgs = state.messagesByRoom.get(state.activeRoom) || []
  for (const msg of roomMsgs) {
    if (msg?.type !== 'system') continue
    if (msg.action !== 'call-start' && msg.action !== 'call-join' && msg.action !== 'call-leave') continue
    if (msg.data?.channelId !== channelId) continue
    if (msg.data?.callId !== callId) continue
    if (!msg.sender) continue

    if (msg.action === 'call-leave') {
      participants.delete(msg.sender)
      continue
    }

    const isSelf = msg.sender === selfKey
    if (!isSelf) {
      if (inCall) {
        // When in the call, verify WebRTC connection (allow brief grace window).
        const isConnected = state.callParticipants.has(msg.sender)
        const msgTime = Number(msg.timestamp) || 0
        const isRecent = Date.now() - msgTime < 3000
        if (!isConnected && !isRecent) continue
      }
      // When not yet in the call, show all message senders — pre-join presence.
    }

    participants.set(msg.sender, {
      name: msg.senderName || msg.sender.slice(0, 8),
      avatar: msg.senderAvatar || state.friends.get(msg.sender)?.avatar || null,
      isSelf: isSelf
    })
  }

  return [...participants.entries()].map(([key, meta]) => ({ key, ...meta }))
}

/**
 * Re-render the text and voice channel lists in the left sidebar for the
 * active room. Builds voice channel rows with inline participant tiles and
 * join/select buttons. No-op when not in a room or in a DM.
 */
function renderChannelLists () {
  if (!state.activeRoom) return
  if (isActiveDmRoom()) {
    dom.textChannelList.innerHTML = ''
    dom.voiceChannelList.innerHTML = ''
    return
  }

  const channels = state.channelsByRoom.get(state.activeRoom) || { text: [], voice: [] }
  const activeText = state.activeTextChannelByRoom.get(state.activeRoom) || 'general'
  const activeVoice = state.activeVoiceChannelByRoom.get(state.activeRoom) || 'voice-general'
  const activeView = state.activeViewByRoom.get(state.activeRoom) || 'text'

  dom.textChannelList.innerHTML = ''
  for (const channel of channels.text) {
    const btn = document.createElement('button')
    const isActive = activeView === 'text' && channel.id === activeText
    btn.className = `w-full flex items-center gap-1.5 px-2 py-1.5 rounded text-left text-sm ${isActive ? 'bg-quibble-active text-quibble-text' : 'text-quibble-text-s hover:text-quibble-text hover:bg-quibble-hover'}`
    btn.innerHTML = `<span class="text-quibble-text-m">#</span><span>${esc(channel.name)}</span>${channel.modOnly ? '<span class="ml-auto text-[10px]">🔒</span>' : ''}`

    btn.addEventListener('click', () => {
      const currentRoom = state.activeRoom
      if (!currentRoom) return
      const prevChannel = state.activeTextChannelByRoom.get(currentRoom)
      if (prevChannel === channel.id) return

      hideVoiceChannelStage()
      dom.callStage?.classList.add('hidden')
      dom.chatArea?.classList.remove('hidden')
      dom.messageComposer?.classList.remove('hidden')

      state.activeTextChannelByRoom.set(currentRoom, channel.id)
      state.activeThreadRootId = null
      clearSearchResultsView()
      dom.chatHeaderTitle.textContent = channel.name
      const roomName = state.rooms.get(currentRoom)?.name || 'Room'
      dom.chatHeaderDesc.textContent = channel.id === 'general'
        ? `${roomName} channel`
        : `#${channel.name}`
      dom.messageInput.placeholder = `Message #${channel.name}`
      renderChannelLists()
      renderMessages()
      renderPinnedBar()
      closeThreadPanel()
      updateComposerAccess()
      updateHeaderActionVisibility()
      scrollToBottom()
    })

    dom.textChannelList.appendChild(btn)
  }

  dom.voiceChannelList.innerHTML = ''
  for (const channel of channels.voice) {
    const row = document.createElement('div')
    const isActive = channel.id === activeVoice
    const isConnectedHere = Boolean(
      state.activeCall &&
      state.activeCall.roomKey === state.activeRoom &&
      state.activeCall.channelId === channel.id
    )
    const participants = getVoiceChannelParticipants(channel.id)
    const blockedVoice = isCurrentUserBannedFromRoom(state.activeRoom) || isCurrentUserKickedFromChannel(state.activeRoom, channel.id)
    const isViewingHere = activeView === 'voice' && isActive
    row.className = `w-full rounded text-left text-sm ${isConnectedHere || isViewingHere ? 'bg-quibble-active text-quibble-text' : 'text-quibble-text-s hover:text-quibble-text hover:bg-quibble-hover'}`
    const participantsHtml = participants.length
      ? `<div class="px-2 pb-1.5 space-y-1">${participants.map((participant) => {
          const avatar = participant.avatar
            ? `<img src="${esc(participant.avatar)}" class="w-full h-full object-cover">`
            : getDefaultAvatar(participant.name)
          return `
            <div class="flex items-center gap-2 pl-6 text-xs text-quibble-text-s">
              <div class="w-5 h-5 rounded-full bg-quibble-blurple flex items-center justify-center text-[10px] font-bold overflow-hidden">${avatar}</div>
              <span id="voice-participant-${esc(participant.name)}" class="truncate voice-participant-name" data-peer="${esc(participant.key)}">${esc(participant.name)}${participant.isSelf ? ' (You)' : ''}</span>
            </div>
          `
        }).join('')}</div>`
      : ''
    row.innerHTML = `
      <div class="flex items-center gap-1.5 px-2 py-1.5">
        <button class="voice-select flex items-center gap-1.5 flex-1 text-left">
          <span class="text-quibble-text-m">🔊</span><span>${esc(channel.name)}</span>
        </button>
        ${channel.modOnly ? '<span class="text-[10px]">🔒</span>' : ''}
        <button class="voice-join px-2 py-0.5 text-[11px] rounded ${blockedVoice ? 'bg-quibble-active text-quibble-text-m' : isConnectedHere ? 'bg-quibble-green text-white' : 'bg-quibble-blurple text-white'}" ${blockedVoice || isConnectedHere ? 'disabled' : ''}>${isConnectedHere ? 'Joined' : 'Join'}</button>
      </div>
      ${participantsHtml}
    `

    const selectBtn = row.querySelector('.voice-select') as HTMLButtonElement | null
    const joinBtn = row.querySelector('.voice-join') as HTMLButtonElement | null

    selectBtn?.addEventListener('click', () => {
      if (!state.activeRoom) return
      state.activeVoiceChannelByRoom.set(state.activeRoom, channel.id)
      dom.callStage?.classList.remove('hidden')
      if (state.activeCall?.scope === 'voice' && state.activeCall.channelId === channel.id) {
        showVoiceChannelStage()
      } else {
        showVoiceChannelPreview(channel.id, getVoiceChannelParticipants(channel.id))
      }
      renderChannelLists()
    })

    // Inline join (sidebar button) — stay in chat, show voice controls at bottom
    const doJoinInline = async () => {
      if (!state.activeRoom) return
      state.activeVoiceChannelByRoom.set(state.activeRoom, channel.id)
      const active = findActiveCallInChannel(channel.id)
      if (active && typeof joinCall === 'function') {
        await joinCall(active.callId, active.mode, channel.id, { scope: 'voice', inlineChannelUi: true })
      } else {
        await startCall('voice', { inlineChannelUi: true })
      }
      renderChannelLists()
    }

    // Stage join (preview buttons) — show the connected voice stage after joining
    const doJoinFromStage = async () => {
      if (!state.activeRoom) return
      state.activeVoiceChannelByRoom.set(state.activeRoom, channel.id)
      const active = findActiveCallInChannel(channel.id)
      if (active && typeof joinCall === 'function') {
        await joinCall(active.callId, active.mode, channel.id, { scope: 'voice' })
      } else {
        await startCall('voice')
      }
      showVoiceChannelStage()
      renderChannelLists()
    }

    joinBtn?.addEventListener('click', async () => { if (!isConnectedHere) await doJoinInline() })

    // Use onclick (not addEventListener) to avoid listener pile-up on re-renders
    if (dom.btnJoinVoiceEmpty) dom.btnJoinVoiceEmpty.onclick = doJoinFromStage
    if (dom.btnJoinVoiceBar)   dom.btnJoinVoiceBar.onclick   = doJoinFromStage

    dom.voiceChannelList.appendChild(row)
  }

  updateComposerAccess()
  if (!dom.adminModal?.classList.contains('hidden')) renderModerationPanel()
}

function getVisibleMessagesForActiveTextChannel () {
  if (!state.activeRoom) return []
  const activeRoom = state.activeRoom
  const roomMsgs = state.messagesByRoom.get(state.activeRoom) || []
  const activeText = state.activeTextChannelByRoom.get(activeRoom) || 'general'
  return roomMsgs.filter((msg) => {
    if (msg?.sender && msg.type !== 'system' && isSenderBlockedForChannel(activeRoom, activeText, msg.sender)) return false
    if (!messageBelongsToTextChannel(msg, activeText)) return false
    if (msg.threadRootId) return false
    return true
  })
}

function messageBelongsToTextChannel (msg: ClientMessage, channelId: string) {
  if (!msg) return false

  if (msg.type === 'text' || msg.type === 'file') {
    return (msg.channelId || 'general') === channelId
  }

  if (msg.type === 'system') {
    if (msg.action === 'channel-add' || msg.action === 'room-admin-set' || msg.action === 'room-owner-set' || msg.action === 'room-name-set' || msg.action === 'room-profile-set' || msg.action === 'room-disband' || msg.action?.startsWith('custom-emoji-')) return true
    if (msg.action === 'message-pin' || msg.action === 'message-unpin') {
      return (msg.data?.channelId || 'general') === channelId
    }
    if (msg.action === 'friend-request' || msg.action === 'friend-accept') return false
    if (msg.action === 'room-ban' || msg.action === 'room-unban' || msg.action === 'room-kick' || msg.action === 'room-unkick' || msg.action === 'channel-kick' || msg.action === 'channel-unkick') return true
    if (msg.action?.startsWith('call-')) return false
    return channelId === 'general'
  }

  if (msg.type === 'voice') return channelId === 'general'
  return true
}

// Calls: voice/video/screen with WebRTC and room-message signaling

dom.btnVoice?.addEventListener('click', async () => { await startCall('voice') })
dom.btnVideoCall?.addEventListener('click', async () => { await startCall('video') })
dom.btnEndCall?.addEventListener('click', async () => { await endCall(true) })
dom.btnCallStageMic?.addEventListener('click', () => { toggleGlobalMicrophone() })
dom.btnCallStageCamera?.addEventListener('click', async () => { await toggleGlobalCamera() })
dom.btnCallStageScreen?.addEventListener('click', async () => { await toggleCallScreenShare() })
dom.btnCallStageEnd?.addEventListener('click', async () => { await endCall(true) })
dom.btnCallControls?.addEventListener('click', (e) => {
  e.stopPropagation()
  dom.callControlsMenu?.classList.toggle('hidden')
  if (!dom.callControlsMenu?.classList.contains('hidden') && typeof refreshCallControlsMenu === 'function') {
    refreshCallControlsMenu()
  }
})
dom.btnCallScreenShare?.addEventListener('click', async () => { await toggleCallScreenShare() })
dom.btnCallTheater?.addEventListener('click', () => {
  state.callTheater = !state.callTheater
  dom.callStage?.classList.toggle('fixed', state.callTheater)
  dom.callStage?.classList.toggle('inset-0', state.callTheater)
  dom.callStage?.classList.toggle('z-40', state.callTheater)
  dom.callStage?.classList.toggle('bg-quibble-bg', state.callTheater)
  dom.callStage?.classList.toggle('call-stage-expanded', state.callTheater || document.fullscreenElement === dom.callStage)
  refreshCallControlsMenu?.()
})
dom.btnCallFullscreen?.addEventListener('click', async () => {
  if (!document.fullscreenElement) await dom.callStage?.requestFullscreen?.()
  else await document.exitFullscreen?.()
  dom.callStage?.classList.toggle('call-stage-expanded', state.callTheater || document.fullscreenElement === dom.callStage)
  refreshCallControlsMenu?.()
})
dom.callBitrate?.addEventListener('change', () => {
  const mode = String(dom.callBitrate.value || 'auto')
  if (typeof setCallBitrateMode === 'function') setCallBitrateMode(mode)
  else applyCallBitrate(mode)
})
dom.callBitrateMenu?.addEventListener('change', () => {
  const mode = String(dom.callBitrateMenu.value || 'auto')
  if (dom.callBitrate) dom.callBitrate.value = mode
  if (typeof setCallBitrateMode === 'function') setCallBitrateMode(mode)
  else applyCallBitrate(mode)
})
dom.btnCallMicMenu?.addEventListener('click', () => {
  toggleGlobalMicrophone()
  refreshCallControlsMenu?.()
})
dom.btnCallCameraMenu?.addEventListener('click', async () => {
  await toggleGlobalCamera()
  refreshCallControlsMenu?.()
})
dom.btnCallScreenShareMenu?.addEventListener('click', async () => {
  await toggleCallScreenShare()
  refreshCallControlsMenu?.()
})
dom.btnCallRecordMenu?.addEventListener('click', async () => {
  await toggleCallRecording?.()
  refreshCallControlsMenu?.()
})
dom.btnCallTheaterMenu?.addEventListener('click', () => {
  dom.btnCallTheater?.click()
  refreshCallControlsMenu?.()
})
dom.btnCallFullscreenMenu?.addEventListener('click', () => {
  dom.btnCallFullscreen?.click()
  refreshCallControlsMenu?.()
})

document.addEventListener('click', (e: MouseEvent) => {
  if (!dom.channelSearchDropdown || !dom.channelSearch) return
  const target = e.target as Node | null
  if (dom.channelSearchDropdown.contains(target) || target === dom.channelSearch || target === dom.btnChannelSearchSubmit) return
  hideSearchDropdown()

  const clickedCallControlsButton = Boolean(dom.btnCallControls && (target === dom.btnCallControls || dom.btnCallControls.contains(target)))
  if (!clickedCallControlsButton && dom.callControlsMenu && !dom.callControlsMenu.contains(target)) {
    dom.callControlsMenu.classList.add('hidden')
  }
})

document.addEventListener('fullscreenchange', () => {
  dom.callStage?.classList.toggle('call-stage-expanded', state.callTheater || document.fullscreenElement === dom.callStage)
  refreshCallControlsMenu?.()
})

updateMessageInputSize()

