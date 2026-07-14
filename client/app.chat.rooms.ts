const ROOM_ICON_FALLBACKS = ['😀', '😎', '🚀', '🎯', '🎮', '🧠', '🛸', '🐳', '🦄', '🌈', '⚡', '🔥', '🫧', '🍀', '🐙', '🦊', '🌙', '⭐']

/** Return a deterministic emoji for a room based on a hash of its key. */
function pickDefaultRoomEmoji (seed = '') {
  const source = String(seed || '')
  let hash = 0
  for (let i = 0; i < source.length; i++) {
    hash = (hash * 31 + source.charCodeAt(i)) >>> 0
  }
  return ROOM_ICON_FALLBACKS[hash % ROOM_ICON_FALLBACKS.length]
}

/**
 * Register a room in local state and refresh the server list.
 * If the room already exists, only its mutable fields (link, writable, type) are updated.
 */
function addRoom (keyHex: string, link: string, opts: { writable?: boolean; type?: 'room' | 'dm'; friendKey?: string | null; peerName?: string | null; peerAvatar?: string | null } = {}) {
  const writable = typeof opts.writable === 'boolean' ? opts.writable : true

  if (state.rooms.has(keyHex)) {
    const room = state.rooms.get(keyHex)
    if (link) room!.link = link
    if (typeof opts.writable === 'boolean') room!.writable = opts.writable
    if (opts.type) room!.type = opts.type
    if (opts.friendKey) room!.friendKey = opts.friendKey
    if (opts.peerName) room!.peerName = opts.peerName
    if (opts.peerAvatar !== undefined) room!.peerAvatar = opts.peerAvatar
    renderServerList()
    if (state.activeRoom === keyHex) updateComposerAccess()
    return
  }

  const roomName = `Room ${state.rooms.size + 1}`
  state.rooms.set(keyHex, {
    link,
    name: roomName,
    iconEmoji: pickDefaultRoomEmoji(keyHex),
    iconImage: null,
    writable,
    type: opts.type ?? 'room',
    friendKey: opts.friendKey ?? null,
    peerName: opts.peerName ?? null,
    peerAvatar: opts.peerAvatar ?? null
  })
  state.messagesByRoom.set(keyHex, state.messagesByRoom.get(keyHex) || [])
  state.seenSeqByRoom.set(keyHex, state.seenSeqByRoom.get(keyHex) || new Set())
  state.historyCursorByRoom.set(keyHex, state.historyCursorByRoom.has(keyHex) ? state.historyCursorByRoom.get(keyHex) ?? null : null)
  state.historyLoadingByRoom.set(keyHex, false)
  state.roomBansByRoom.set(keyHex, state.roomBansByRoom.get(keyHex) || new Map())
  state.channelKicksByRoom.set(keyHex, state.channelKicksByRoom.get(keyHex) || new Map())
  state.roomEmojis.set(keyHex, state.roomEmojis.get(keyHex) || new Map())
  state.messageReactionsByRoom.set(keyHex, state.messageReactionsByRoom.get(keyHex) || new Map())
  state.roomAdmins.set(keyHex, state.roomAdmins.get(keyHex) || new Set([state.identity?.publicKey].filter((x): x is string => Boolean(x))))
  state.roomOwnerByRoom.set(keyHex, state.roomOwnerByRoom.get(keyHex) || state.identity?.publicKey || null)

  if (!state.channelsByRoom.has(keyHex)) {
    state.channelsByRoom.set(keyHex, {
      text: [{ id: 'general', name: 'general' }],
      voice: [{ id: 'voice-general', name: 'General' }]
    })
  }

  if (!state.activeTextChannelByRoom.has(keyHex)) state.activeTextChannelByRoom.set(keyHex, 'general')
  if (!state.activeVoiceChannelByRoom.has(keyHex)) state.activeVoiceChannelByRoom.set(keyHex, 'voice-general')

  renderServerList()
}

/** Evict all room state from memory and optionally navigate to the home screen. */
function removeRoomLocal (roomKey: string, { navigateHome = false } = {}) {
  state.rooms.delete(roomKey)
  state.messagesByRoom.delete(roomKey)
  state.seenSeqByRoom.delete(roomKey)
  state.historyCursorByRoom.delete(roomKey)
  state.historyLoadingByRoom.delete(roomKey)
  state.roomEmojis.delete(roomKey)
  state.messageReactionsByRoom.delete(roomKey)
  state.roomAdmins.delete(roomKey)
  state.roomOwnerByRoom.delete(roomKey)
  state.roomBansByRoom.delete(roomKey)
  state.channelKicksByRoom.delete(roomKey)
  state.channelKicksByRoom.delete(`${roomKey}::room`)
  state.channelsByRoom.delete(roomKey)
  state.activeTextChannelByRoom.delete(roomKey)
  state.activeVoiceChannelByRoom.delete(roomKey)
  state.usernameConflictByRoom.delete(roomKey)

  if (navigateHome) {
    dom.btnHome.click()
  }

  renderServerList()
}

dom.btnLeaveRoom?.addEventListener('click', async () => {
  const roomKey = state.activeRoom
  if (!roomKey) return
  const room = state.rooms.get(roomKey)
  const confirmed = await appConfirm(
    `Leave ${room?.name || 'this room'}? You can rejoin with an invite link.`,
    { title: 'Leave Room', confirmText: 'Leave' }
  )
  if (!confirmed) return
  send({ type: 'leave-room', roomKey })
  removeRoomLocal(roomKey, { navigateHome: true })
})

/** Alert the user that a group was disbanded, then remove it from local state. */
function handleRoomDisband (roomKey: string, msg: ClientMessage) {
  const by = msg?.senderName || 'The owner'
  if (state.activeRoom === roomKey) {
    appAlert(`${by} disbanded this group.`, { title: 'Group disbanded' })
  }
  removeRoomLocal(roomKey, { navigateHome: state.activeRoom === roomKey })
}

/**
 * Switch to a room: update state, render channel list, messages, pins, threads,
 * and update header/composer for DM vs server layout.
 */
function selectRoom (keyHex: string) {
  if (state.activeRoom === keyHex) {
    renderServerList()
    return
  }

  if (typeof closeInvitePanel === 'function') closeInvitePanel()
  state.activeRoom = keyHex
  state.activeSearchChannelId = null
  state.activeThreadRootId = null
  const room = state.rooms.get(keyHex)
  if (!room) return

  dom.noRoomSelected.classList.add('hidden')
  dom.welcomeState.classList.add('hidden')
  dom.messageComposer.classList.remove('hidden')
  dom.chatHeaderDesc.classList.remove('hidden')
  dom.headerHashIcon?.classList.remove('hidden')
  dom.headerPeopleIcon?.classList.add('hidden')
  clearSearchResultsView({ clearInput: true })

  const dmFriend = getActiveDmRoomFriend()
  if (dmFriend) {
    const displayName = dmFriend.name || dmFriend.key.slice(0, 8)
    const initial = displayName.charAt(0).toUpperCase()

    dom.chatArea.classList.add('hidden')
    dom.dmArea.classList.remove('hidden')
    closeThreadPanel()

    dom.roomTitle.textContent = `@${displayName}`
    dom.channelItems.classList.add('hidden')
    dom.btnChannelInvite.classList.add('hidden')
    dom.chatHeaderTitle.textContent = `@${displayName}`
    dom.chatHeaderDesc.textContent = 'Direct Message'
    dom.messageInput.placeholder = `Message @${displayName}`

    if (dom.dmWelcomeAvatar) {
      if (dmFriend.avatar) {
        dom.dmWelcomeAvatar.innerHTML = `<img src="${esc(dmFriend.avatar)}" class="w-full h-full object-cover rounded-full" alt="${esc(displayName)}">`
      } else {
        dom.dmWelcomeAvatar.textContent = initial
      }
    }
    if (dom.dmWelcomeName) dom.dmWelcomeName.textContent = `@${displayName}`
    if (dom.dmWelcomeDesc) dom.dmWelcomeDesc.textContent = `This is the beginning of your direct message history with @${displayName}.`
  } else {
    dom.dmArea.classList.add('hidden')
    dom.chatArea.classList.remove('hidden')

    dom.roomTitle.textContent = room.name
    dom.channelItems.classList.remove('hidden')
    dom.btnChannelInvite.classList.remove('hidden')

    const channels = state.channelsByRoom.get(keyHex) || { text: [{ id: 'general', name: 'general' }], voice: [] }
    let textId = state.activeTextChannelByRoom.get(keyHex) || 'general'
    if (!channels.text.some((c) => c.id === textId)) {
      textId = channels.text[0]?.id || 'general'
      state.activeTextChannelByRoom.set(keyHex, textId)
    }
    const channel = getChannelById(keyHex, 'text', textId)
    dom.chatHeaderTitle.textContent = channel?.name || 'general'
    dom.chatHeaderDesc.textContent = textId === 'general'
      ? `${room.name} channel`
      : `#${channel?.name || 'general'}`
    dom.messageInput.placeholder = `Message #${channel?.name || 'general'}`
  }

  if (state.membersVisible) dom.membersSidebar.classList.remove('hidden')

  updateAdminControls()
  renderChannelLists()
  renderMessages()
  renderPinnedBar()
  renderThreadPanel()
  renderCallEventFeed()
  renderServerList()
  renderDmList()
  renderEmojiPicker()
  renderAdminPanel()
  updateMemberList()
  updateComposerAccess()
  updateSecurityStatus()
  updateHeaderActionVisibility()
  scrollToBottom()
  clearUnread(keyHex)
  ensureUsernameUniquenessForRoom(keyHex)
}

/** Return true if the currently active room is a direct message conversation. */
function isActiveDmRoom (): boolean {
  if (!state.activeRoom) return false
  return state.rooms.get(state.activeRoom)?.type === 'dm'
}

/** Return the key of the DM room shared with a friend, or null if none exists. */
function getDmRoomKeyForFriend (friendKey: string): string | null {
  if (!friendKey) return null
  for (const [roomKey, room] of state.rooms) {
    if (room.type === 'dm' && room.friendKey === friendKey) return roomKey
  }
  return null
}

/**
 * Single source of truth for "who is this DM room with?". Every surface that
 * shows a DM peer's name/avatar must go through this so the precedence can't
 * diverge between the header, the DM list, friend rows, etc.
 *
 * Precedence for name/avatar:
 *   1. live friend entry           — current while you're friends
 *   2. latest message they sent    — immutable, self-correcting from history
 *   3. room record snapshot        — frozen at removal, survives unfriending
 *   4. friend-key prefix           — last-ditch fallback
 *
 * `removed` is derived (friend entry absent), never stored.
 */
function resolveDmPeer (room: ClientRoomMeta | undefined): { key: string; name: string; avatar: string | null; removed: boolean } | null {
  if (room?.type !== 'dm' || !room.friendKey) return null
  const friendKey = room.friendKey
  const friend = state.friends.get(friendKey)

  let lastMsgName: string | null = null
  let lastMsgAvatar: string | null = null
  const dmRoomKey = getDmRoomKeyForFriend(friendKey)
  if (dmRoomKey) {
    const msgs = state.messagesByRoom.get(dmRoomKey) || []
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i]?.sender === friendKey && msgs[i]?.senderName) {
        lastMsgName = msgs[i].senderName || null
        lastMsgAvatar = msgs[i].senderAvatar ?? null
        break
      }
    }
  }

  return {
    key: friendKey,
    name: friend?.name || lastMsgName || room.peerName || friendKey.slice(0, 8),
    avatar: friend?.avatar ?? lastMsgAvatar ?? room.peerAvatar ?? null,
    removed: friend?.status !== 'friend'
  }
}

/** Return the peer of the currently active DM room, or null if not a DM. */
function getActiveDmRoomFriend (): { key: string; name: string; avatar?: string | null; removed?: boolean } | null {
  if (!state.activeRoom) return null
  return resolveDmPeer(state.rooms.get(state.activeRoom))
}

/** Rebuild the server icon sidebar from `state.rooms`. DM rooms are excluded. */
function renderServerList () {
  dom.serverList.innerHTML = ''

  for (const [keyHex, room] of state.rooms) {
    if (room.type === 'dm') continue
    const initial = (room.name || 'R').charAt(0).toUpperCase()
    const iconEmoji = room.iconEmoji || pickDefaultRoomEmoji(keyHex)
    const iconMarkup = room.iconImage
      ? `<img src="${room.iconImage}" class="w-10 h-10 rounded-[35%] object-cover" alt="${esc(room.name || 'Room icon')}">`
      : `<span class="text-xl leading-none">${esc(iconEmoji || initial)}</span>`
    const isActive = state.activeRoom === keyHex
    const isMutedRoom = state.mutedRooms.has(keyHex)
    const muteLabel = isMutedRoom ? 'Unmute room' : 'Mute room'

    const div = document.createElement('div')
    div.className = 'relative group'
    div.dataset.roomKey = keyHex
    div.innerHTML = `
      <div class="absolute left-0 top-1/2 -translate-y-1/2 -translate-x-1 w-1 rounded-r-full server-pill transition-all ${isActive ? 'h-10 bg-white' : 'h-5 bg-white opacity-0 group-hover:opacity-100'}"></div>
      <button class="server-icon relative z-0 w-12 h-12 ${isActive ? 'rounded-[35%] bg-quibble-blurple' : 'rounded-[50%] bg-quibble-bg hover:bg-quibble-blurple'} ${isMutedRoom ? 'opacity-70' : ''} flex items-center justify-center transition-all text-white font-semibold overflow-hidden" title="${esc(room.name)}">${iconMarkup}</button>
      <button class="mute-room-btn absolute bottom-0 left-0 z-20 w-4 h-4 rounded-full border border-quibble-divider bg-quibble-serverbar text-[10px] leading-none text-quibble-text-s hover:text-quibble-text" title="${muteLabel}" aria-label="${muteLabel}">${isMutedRoom ? '🔕' : '🔔'}</button>
      <div class="unread-dot absolute top-0 right-0 w-2 h-2 bg-white rounded-full hidden"></div>
    `

    div.querySelector('.server-icon')?.addEventListener('click', () => selectRoom(keyHex))
    div.querySelector('.mute-room-btn')?.addEventListener('click', (event) => {
      event.stopPropagation()
      if (state.mutedRooms.has(keyHex)) {
        send({ type: 'preferences-unmute-room', roomKey: keyHex })
      } else {
        send({ type: 'preferences-mute-room', roomKey: keyHex })
      }
    })
    dom.serverList.appendChild(div)
  }
}

/** Show the unread dot on the server icon for `roomKey`. */
function markUnread (roomKey: string) {
  const row = Array.from(dom.serverList.children).find((n) => (n as HTMLElement).dataset.roomKey === roomKey) as HTMLElement | undefined
  const dot = row?.querySelector('.unread-dot')
  if (dot) dot.classList.remove('hidden')
}

/** Hide the unread dot on the server icon for `roomKey`. */
function clearUnread (roomKey: string) {
  const row = Array.from(dom.serverList.children).find((n) => (n as HTMLElement).dataset.roomKey === roomKey) as HTMLElement | undefined
  const dot = row?.querySelector('.unread-dot')
  if (dot) dot.classList.add('hidden')
}
