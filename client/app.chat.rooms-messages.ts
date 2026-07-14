let inlineEditMessageId: string | null = null
let inlineEditDraft = ''
let activeReactionPicker: HTMLDivElement | null = null

/** Remove the floating reaction picker panel and detach its outside-click listener. */
function closeReactionPicker () {
  if (!activeReactionPicker) return
  activeReactionPicker.remove()
  activeReactionPicker = null
  document.removeEventListener('mousedown', handleReactionPickerOutsideClick, true)
}

/** Close the reaction picker when the user clicks outside of it. */
function handleReactionPickerOutsideClick (event: MouseEvent) {
  if (!activeReactionPicker) return
  if (activeReactionPicker.contains(event.target as Node | null)) return
  closeReactionPicker()
}

/** Trim and validate an emoji value; returns empty string if blank or too long. */
function normalizeReactionEmoji (value: unknown) {
  const emoji = String(value || '').trim()
  if (!emoji || emoji.length > 64) return ''
  return emoji
}

/**
 * Return sorted reaction chip data for a message.
 * Entries are ordered by descending count, then alphabetically by emoji.
 */
function getMessageReactionEntries (roomKey: string, messageId: string) {
  const byMessage = state.messageReactionsByRoom.get(roomKey)
  if (!byMessage || !messageId) return []
  const byEmoji = byMessage.get(String(messageId))
  if (!byEmoji) return []

  const selfKey = state.identity?.publicKey
  return [...byEmoji.entries()]
    .map(([emoji, senders]) => ({
      emoji,
      count: senders.size,
      reacted: Boolean(selfKey && senders.has(selfKey))
    }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count || String(a.emoji).localeCompare(String(b.emoji)))
}

/**
 * Render an emoji as HTML.
 * Custom server emojis (`:name:` tokens) render as `<img>`; system emojis render as `<span>`.
 */
function renderReactionGlyph (emoji: string) {
  const token = String(emoji || '').trim()
  const custom = /^:([a-z0-9_-]+):$/i.exec(token)
  if (custom && state.activeRoom) {
    const src = state.roomEmojis.get(state.activeRoom)?.get(custom[1].toLowerCase())
    if (src) {
      return `<img src="${esc(src)}" alt="${esc(token)}" class="h-4 w-4 rounded">`
    }
  }
  return `<span class="leading-none">${esc(token)}</span>`
}

/** Return the reaction chip row HTML for a message, or `''` if no reactions exist. */
function renderReactionBar (msg: ClientMessage) {
  if (!state.activeRoom || !msg?.id) return ''
  const entries = getMessageReactionEntries(state.activeRoom, msg.id)
  if (entries.length === 0) return ''

  const chips = entries.map((entry) => {
    const stateClasses = entry.reacted
      ? 'bg-quibble-mention border-quibble-blurple text-quibble-text'
      : 'bg-quibble-serverbar text-quibble-text-s border-transparent hover:border-quibble-text-m'

    return `
      <button type="button" class="reaction-chip reaction-pill ${stateClasses}" data-reaction="${esc(entry.emoji)}" aria-pressed="${entry.reacted}">
        ${renderReactionGlyph(entry.emoji)}
        <span class="tabular-nums">${entry.count}</span>
      </button>
    `
  }).join('')

  const addButton = `
    <button type="button" class="reaction-add-btn reaction-pill px-2 border-transparent bg-quibble-serverbar text-quibble-text-m hover:border-quibble-text-m" title="Add reaction" aria-label="Add reaction">＋</button>
  `

  return `<div class="flex flex-wrap gap-1.5 mt-1.5">${chips}${addButton}</div>`
}

/**
 * Return the quoted-preview HTML shown above a message that replies to another
 * (`msg.replyToId`), or `''`. Clicks are wired via the `.reply-preview` class.
 */
function renderReplyPreview (msg: ClientMessage) {
  if (!msg?.replyToId || !state.activeRoom) return ''
  const roomMsgs = state.messagesByRoom.get(state.activeRoom) || []
  const original = roomMsgs.find((m) => m.id === msg.replyToId)
  const name = original ? (original.senderName || 'Unknown') : 'Unknown'
  const excerpt = original ? (original.text || original.filename || '(message)').slice(0, 90) : 'Original message not loaded'
  const miniAvatar = original
    ? `<span class="w-4 h-4 rounded-full bg-quibble-blurple flex items-center justify-center text-[8px] font-bold flex-shrink-0 overflow-hidden">${getSenderAvatarMarkup(original)}</span>`
    : ''
  return `
    <button type="button" class="reply-preview relative flex items-center gap-1.5 max-w-full mb-0.5 text-[12px] text-quibble-text-m hover:text-quibble-text-s" title="Jump to original message">
      <span class="reply-spine" aria-hidden="true"></span>
      ${miniAvatar}
      <span class="font-medium" style="color:${original ? getNameColor(original.sender) : 'inherit'}">${esc(name)}</span>
      <span class="truncate">${esc(excerpt)}</span>
    </button>
  `
}

/** Scroll the message with `msgId` into view and flash-highlight it briefly. */
function jumpToMessage (msgId: string | undefined) {
  if (!msgId) return
  const safeId = CSS?.escape ? CSS.escape(msgId) : msgId
  const el = getMessagesContainer().querySelector(`[data-msg-id="${safeId}"]`) as HTMLElement | null
  if (!el) return
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  el.classList.add('bg-quibble-mention')
  setTimeout(() => el.classList.remove('bg-quibble-mention'), 1500)
}

/** Send a toggle-reaction event to the backend for the given message and emoji. */
function toggleMessageReaction (msg: ClientMessage, emoji: string | undefined) {
  if (!state.activeRoom || !msg?.id) return
  const normalized = normalizeReactionEmoji(emoji)
  if (!normalized) return

  send({
    type: 'toggle-message-reaction',
    roomKey: state.activeRoom,
    messageId: msg.id,
    emoji: normalized
  })
}

/**
 * Create and position a floating emoji picker anchored to `anchor`.
 * Picker is appended to `document.body` and positioned to stay inside the viewport.
 */
function openReactionPicker (anchor: Element, msg: ClientMessage) {
  if (!anchor || !msg?.id || !state.activeRoom) return
  closeReactionPicker()

  const panel = document.createElement('div')
  panel.className = 'fixed z-50 w-72 max-h-64 overflow-y-auto bg-quibble-serverbar border border-quibble-divider rounded-lg shadow-xl p-3'

  const systemEmojis = getSystemEmojiList()
  const custom = [...(state.roomEmojis.get(state.activeRoom) || new Map()).entries()]

  const customTitle = document.createElement('div')
  customTitle.className = 'text-xs uppercase tracking-wide text-quibble-text-m mb-2'
  customTitle.textContent = 'Server Emojis'
  panel.appendChild(customTitle)

  const customGrid = document.createElement('div')
  customGrid.className = 'grid grid-cols-8 gap-1.5'
  for (const [name, src] of custom) {
    const button = document.createElement('button')
    button.className = 'h-8 w-8 rounded hover:bg-quibble-hover flex items-center justify-center'
    button.dataset.emoji = `:${name}:`
    button.title = `:${name}:`
    button.innerHTML = `<img src="${esc(src)}" class="h-6 w-6 rounded" alt=":${esc(name)}:">`
    customGrid.appendChild(button)
  }
  panel.appendChild(customGrid)

  const divider = document.createElement('div')
  divider.className = 'border-b border-quibble-divider mt-2 mb-2'
  panel.appendChild(divider)

  const systemTitle = document.createElement('div')
  systemTitle.className = 'text-xs uppercase tracking-wide text-quibble-text-m mb-2'
  systemTitle.textContent = 'System Emojis'
  panel.appendChild(systemTitle)

  const systemGrid = document.createElement('div')
  systemGrid.className = 'grid grid-cols-8 gap-1.5'
  for (const emoji of systemEmojis) {
    const button = document.createElement('button')
    button.className = 'h-8 w-8 rounded hover:bg-quibble-hover text-xl leading-none'
    button.dataset.emoji = emoji
    button.textContent = emoji
    systemGrid.appendChild(button)
  }
  panel.appendChild(systemGrid)

  document.body.appendChild(panel)
  activeReactionPicker = panel

  panel.querySelectorAll('[data-emoji]').forEach((button) => {
    button.addEventListener('click', () => {
      toggleMessageReaction(msg, (button as HTMLElement).dataset.emoji)
      closeReactionPicker()
    })
  })

  const anchorRect = anchor.getBoundingClientRect()
  const panelRect = panel.getBoundingClientRect()
  const viewportPadding = 8

  let left = anchorRect.right - panelRect.width
  left = Math.max(viewportPadding, Math.min(left, window.innerWidth - panelRect.width - viewportPadding))

  let top = anchorRect.top - panelRect.height - 8
  if (top < viewportPadding) {
    top = Math.min(window.innerHeight - panelRect.height - viewportPadding, anchorRect.bottom + 8)
  }

  panel.style.left = `${left}px`
  panel.style.top = `${top}px`

  requestAnimationFrame(() => {
    document.addEventListener('mousedown', handleReactionPickerOutsideClick, true)
  })
}

/** Attach reaction chip toggle and "add reaction" button listeners to a message container. */
function wireMessageReactionControls (container: HTMLElement, msg: ClientMessage) {
  container.querySelectorAll('.reaction-add-btn').forEach((button) => {
    button.addEventListener('click', (event: Event) => {
      event.stopPropagation()
      openReactionPicker(button, msg)
    })
  })

  container.querySelectorAll('.reaction-chip').forEach((button) => {
    button.addEventListener('click', (event: Event) => {
      event.stopPropagation()
      toggleMessageReaction(msg, (button as HTMLElement).dataset.reaction)
    })
  })
}

/** Return the correct message list container for DM (`dmMessages`) or room (`messages`). */
function getMessagesContainer () {
  return isActiveDmRoom() ? dom.dmMessages : dom.messages
}

/** Return the correct scroll container for DM or room. */
function getScrollContainer () {
  return isActiveDmRoom() ? dom.dmMessagesScroll : dom.messagesScroll
}

/** Fully rebuild the message list from scratch. Closes any open reaction picker first. */
function renderMessages () {
  closeReactionPicker()
  if (!isActiveDmRoom()) updateRoomWelcomeBanner()
  const container = getMessagesContainer()
  container.innerHTML = ''
  const msgs = getVisibleMessagesForActiveTextChannel()
  let lastGroupableSender = null
  let lastGroupableTs = 0

  for (const msg of msgs) {
    const el = createMessageEl(msg, lastGroupableSender, lastGroupableTs)
    if (el) container.appendChild(el)
    if (isGroupableMessage(msg)) {
      lastGroupableSender = msg.sender
      lastGroupableTs = msg.timestamp
    }
  }

  renderThreadPanel()
}

/**
 * Replace a single message element in-place without rebuilding the whole list.
 * Falls back to a full `renderMessages()` if the element cannot be found.
 * Use this instead of `renderMessages()` when only one message has changed
 * (e.g. inline edit enter/cancel, remote edit, reaction update).
 */
function updateMessageEl (msgId: string) {
  if (!msgId) return
  const container = getMessagesContainer()
  const safeId = CSS?.escape ? CSS.escape(msgId) : msgId
  const existing = container.querySelector(`[data-msg-id="${safeId}"]`)
  if (!existing) { renderMessages(); return }

  const msgs = getVisibleMessagesForActiveTextChannel()
  const msgIndex = msgs.findIndex((m) => m.id === msgId)
  if (msgIndex < 0) { renderMessages(); return }

  const msg = msgs[msgIndex]
  const prev = getPreviousGroupableMessage(msgs, msgIndex - 1)
  const newEl = createMessageEl(msg, prev?.sender || null, prev?.timestamp || 0)
  if (!newEl) return

  existing.replaceWith(newEl)
}

/** Update the welcome title and description shown at the top of a text channel. */
function updateRoomWelcomeBanner () {
  if (!dom.roomWelcomeTitle || !dom.roomWelcomeDesc) return

  if (!state.activeRoom) {
    dom.roomWelcomeTitle.textContent = 'Welcome to #general'
    dom.roomWelcomeDesc.textContent = 'This is the start of the room. Share the invite link to let others join.'
    return
  }

  const channelId = state.activeTextChannelByRoom.get(state.activeRoom) || 'general'
  const channel = getChannelById(state.activeRoom, 'text', channelId)
  const channelName = String(channel?.name || 'general')

  dom.roomWelcomeTitle.textContent = `Welcome to #${channelName}`
  dom.roomWelcomeDesc.textContent = channelId === 'general'
    ? 'This is the start of the room. Share the invite link to let others join.'
    : `This is the start of #${channelName}.`
}

/**
 * Append a single new message to the bottom of the visible list.
 * Skips if search results are active, the message belongs to a different channel,
 * or it is a thread reply. This is the fast path for incoming messages.
 */
function appendMessage (msg: ClientMessage) {
  if (state.searchResultsActive) return
  if (!state.activeRoom) return
  const activeText = state.activeTextChannelByRoom.get(state.activeRoom) || 'general'
  if (!messageBelongsToTextChannel(msg, activeText)) return
  if (msg.threadRootId) return

  const visible = getVisibleMessagesForActiveTextChannel()
  const prev = getPreviousGroupableMessage(visible, visible.length - 2)
  const el = createMessageEl(msg, prev?.sender || null, prev?.timestamp || 0)
  if (el) getMessagesContainer().appendChild(el)
}

/** Return true if a message can be visually grouped with the one above it. */
function isGroupableMessage (msg: ClientMessage) {
  return msg?.type === 'text' || msg?.type === 'file'
}

/**
 * Walk backwards from `startIndex` to find the nearest groupable message.
 * Used to determine whether the current message should suppress its avatar/name.
 */
function getPreviousGroupableMessage (messages: ClientMessage[], startIndex: number) {
  for (let index = startIndex; index >= 0; index--) {
    const candidate = messages[index]
    if (isGroupableMessage(candidate)) return candidate
  }
  return null
}

/** Dispatch to the correct typed element builder based on `msg.type`. */
function createMessageEl (msg: ClientMessage, lastSender: string | null, lastTime: number) {
  if (msg._deleted) return createDeletedMessageEl(msg, lastSender, lastTime)
  if (msg.type === 'system') return createSystemMessageEl(msg)
  if (msg.type === 'file') return createFileMessageEl(msg, lastSender, lastTime)
  if (msg.type === 'voice') return createVoiceMessageEl(msg)
  if (msg.type === 'text') return createTextMessageEl(msg, lastSender, lastTime)
  return null
}

/**
 * Build a tombstone row shown in place of a deleted message.
 * Keeps the avatar + sender header when the message starts a group so
 * following grouped messages don't lose their anchor.
 */
function createDeletedMessageEl (msg: ClientMessage, lastSender: string | null, lastTime: number) {
  const grouped = msg.sender === lastSender && (msg.timestamp - lastTime) < 420000
  const div = document.createElement('div')
  div.dataset.msgId = msg.id || ''
  const tombstone = '<div class="text-sm italic text-quibble-text-m leading-relaxed">This message was deleted</div>'

  if (grouped) {
    div.className = 'flex pl-[72px] pr-4 py-0.5'
    div.innerHTML = `<div class="min-w-0 flex-1">${tombstone}</div>`
    return div
  }

  const avatar = getSenderAvatarMarkup(msg)
  div.className = 'flex gap-4 px-4 pt-4 pb-0.5'
  div.innerHTML = `
    <div class="w-10 h-10 rounded-full bg-quibble-blurple flex items-center justify-center text-sm font-bold flex-shrink-0 overflow-hidden mt-0.5">${avatar}</div>
    <div class="min-w-0 flex-1">
      <div class="flex items-baseline gap-2">
        <span class="font-medium text-sm" style="color:${getNameColor(msg.sender)}">${esc(msg.senderName || 'Unknown')}</span>
        <span class="text-[11px] text-quibble-text-m">${formatDate(msg.timestamp)}</span>
      </div>
      ${tombstone}
    </div>
  `
  return div
}

/** Return avatar `<img>` or initials fallback HTML for the message sender. */
function getSenderAvatarMarkup (msg: ClientMessage) {
  const isSelf = msg.sender === state.identity?.publicKey
  const friendAvatar = !isSelf && msg.sender ? (state.friends.get(msg.sender)?.avatar || null) : null
  // Prefer live profile data over embedded message avatar to avoid stale avatars in older history.
  const avatar = isSelf
    ? (state.profile.avatar || msg.senderAvatar || null)
    : (friendAvatar || msg.senderAvatar || null)
  return avatar
    ? `<img src="${avatar}" class="w-full h-full object-cover">`
    : getDefaultAvatar(msg.senderName)
}

/**
 * Build a system event row (join, leave, rename, pin, etc.).
 * Returns null for action types that should not appear in the message list.
 */
function createSystemMessageEl (msg: ClientMessage) {
  if (msg.action === 'call-signal' || msg.action === 'call-start' || msg.action === 'call-join' || msg.action === 'call-end') return null
  if (msg.action === 'message-edit') return null
  if (msg.action === 'presence-set') return null
  if (msg.action === 'friend-request' || msg.action === 'friend-accept') return null

  const div = document.createElement('div')
  div.className = 'flex items-center gap-2 px-1 py-1 text-xs text-quibble-text-m fade-in'

  let text = ''
  if (msg.action === 'join') text = `<span class="font-medium text-quibble-text">${esc(msg.senderName || 'Someone')}</span> joined the room`
  else if (msg.action === 'leave') text = `<span class="font-medium text-quibble-text">${esc(msg.senderName || 'Someone')}</span> left the room`
  else if (msg.action === 'custom-emoji-add') text = `<span class="font-medium text-quibble-text">${esc(msg.senderName || 'Someone')}</span> added emoji :${esc(msg.data?.name || 'emoji')}:`
  else if (msg.action === 'custom-emoji-remove') text = `<span class="font-medium text-quibble-text">${esc(msg.senderName || 'Someone')}</span> removed emoji :${esc(msg.data?.name || 'emoji')}:`
  else if (msg.action === 'room-admin-set') text = `<span class="font-medium text-quibble-text">${esc(msg.senderName || 'Someone')}</span> updated server admins`
  else if (msg.action === 'room-owner-set') {
    if (msg.data?.initial) return null
    text = `<span class="font-medium text-quibble-text">${esc(msg.senderName || 'Someone')}</span> transferred server ownership`
  }
  else if (msg.action === 'room-name-set') text = `<span class="font-medium text-quibble-text">${esc(msg.senderName || 'Someone')}</span> renamed the server to <span class="font-medium text-quibble-text">${esc(msg.data?.name || 'Untitled')}</span>`
  else if (msg.action === 'room-profile-set') text = `<span class="font-medium text-quibble-text">${esc(msg.senderName || 'Someone')}</span> updated the server profile icon`
  else if (msg.action === 'room-disband') text = `<span class="font-medium text-quibble-text">${esc(msg.senderName || 'Someone')}</span> disbanded the group`
  else if (msg.action === 'message-pin') text = `<span class="font-medium text-quibble-text">${esc(msg.senderName || 'Someone')}</span> pinned a message`
  else if (msg.action === 'message-unpin') text = `<span class="font-medium text-quibble-text">${esc(msg.senderName || 'Someone')}</span> unpinned a message`
  else if (msg.action === 'room-kick') text = `<span class="font-medium text-quibble-text">${esc(msg.senderName || 'Someone')}</span> kicked <span class="font-medium text-quibble-text">${esc(msg.data?.targetName || 'a user')}</span> from the server`
  else if (msg.action === 'room-unkick') text = `<span class="font-medium text-quibble-text">${esc(msg.senderName || 'Someone')}</span> restored <span class="font-medium text-quibble-text">${esc(msg.data?.targetName || 'a user')}</span> to the server`
  else if (msg.action === 'channel-add') text = `<span class="font-medium text-quibble-text">${esc(msg.senderName || 'Someone')}</span> created ${esc(msg.data?.kind || 'text')} channel ${esc(msg.data?.name || '')}`
  else return null

  const avatar = getSenderAvatarMarkup(msg)
  div.innerHTML = `
    <div class="w-5 h-5 rounded-full bg-quibble-blurple flex items-center justify-center text-[10px] font-bold overflow-hidden">${avatar}</div>
    <span>${text}</span>
    <span class="ml-auto">${formatTime(msg.timestamp)}</span>
  `
  return div
}

/** Build a legacy voice event row (offer/answer/hangup). */
function createVoiceMessageEl (msg: ClientMessage) {
  const div = document.createElement('div')
  div.className = 'flex items-center gap-2 px-1 py-1 text-xs text-quibble-text-m fade-in'
  if (msg.action === 'offer') {
    div.innerHTML = `<span>🎤</span><span><span class="font-medium text-quibble-text">${esc(msg.senderName || 'Someone')}</span> started legacy voice</span><span class="ml-auto">${formatTime(msg.timestamp)}</span>`
  } else if (msg.action === 'answer') {
    div.innerHTML = `<span>🟢</span><span><span class="font-medium text-quibble-text">${esc(msg.senderName || 'Someone')}</span> joined legacy voice</span><span class="ml-auto">${formatTime(msg.timestamp)}</span>`
  } else {
    div.innerHTML = `<span>🔇</span><span>Legacy voice ended</span><span class="ml-auto">${formatTime(msg.timestamp)}</span>`
  }
  return div
}

/**
 * Build a file attachment row with download, pin, thread, and react buttons.
 * Grouped with the previous message when same sender within 7 minutes.
 */
function createFileMessageEl (msg: ClientMessage, lastSender: string | null, lastTime: number) {
  const grouped = msg.sender === lastSender && (msg.timestamp - lastTime) < 420000
  const wrapper = document.createElement('div')
  wrapper.dataset.msgId = msg.id || ''
  const reactionBar = renderReactionBar(msg)
  const admins = state.roomAdmins.get(state.activeRoom || '') || new Set()
  const canDelete = msg.sender === state.identity?.publicKey || (!!state.identity?.publicKey && admins.has(state.identity.publicKey))

  // Re-validate the preview at render time (defense in depth: old logs or an
  // unpatched peer server could carry records the upload path never checked).
  const previewHtml = isPreviewDataUrl(msg.preview)
    ? `<img src="${msg.preview}" alt="${esc(msg.filename || 'image')}" title="Open full image" class="media-preview rounded-md max-w-[320px] max-h-[320px] mb-1 cursor-pointer object-contain">`
    : ''

  const fileCard = `
    <div class="bg-quibble-serverbar rounded-md px-3 py-2 mt-1 max-w-full">
      ${previewHtml}
      <div class="inline-flex items-center gap-3 max-w-full">
        <span class="text-xl">📎</span>
        <div class="min-w-0">
          <div class="text-sm text-quibble-text truncate">${esc(msg.filename || 'file')}</div>
          <div class="text-xs text-quibble-text-m">${formatBytes(msg.size || 0)}</div>
        </div>
        <button class="download-btn ml-2 px-2 py-1 rounded bg-quibble-blurple text-white text-xs" data-core="${esc(msg.coreKey)}" data-name="${esc(msg.filename || 'download.bin')}" data-mime="${esc(msg.mimeType || 'application/octet-stream')}">Download</button>
        <button class="reply-btn px-2 py-1 rounded bg-quibble-active text-quibble-text text-xs" data-id="${esc(msg.id || '')}">Reply</button>
        <button class="pin-btn px-2 py-1 rounded bg-quibble-active text-quibble-text text-xs" data-id="${esc(msg.id || '')}">Pin</button>
        <button class="thread-btn px-2 py-1 rounded bg-quibble-active text-quibble-text text-xs" data-id="${esc(msg.id || '')}">Thread</button>
        <button class="reaction-add-btn px-2 py-1 rounded bg-quibble-active text-quibble-text text-xs" data-id="${esc(msg.id || '')}">React</button>
        ${canDelete ? `<button class="delete-btn px-2 py-1 rounded bg-quibble-active text-quibble-text text-xs" data-id="${esc(msg.id || '')}">Delete</button>` : ''}
      </div>
      ${reactionBar}
      ${renderThreadLink(msg)}
    </div>
  `

  if (grouped) {
    wrapper.className = 'flex pl-[72px] pr-4 py-0.5 relative group'
    wrapper.innerHTML = `<div class="min-w-0 flex-1">${fileCard}</div>`
  } else {
    const avatar = getSenderAvatarMarkup(msg)

    wrapper.className = 'flex gap-4 px-4 pt-4 pb-0.5'
    wrapper.innerHTML = `
      <div class="w-10 h-10 rounded-full bg-quibble-blurple flex items-center justify-center text-sm font-bold flex-shrink-0 overflow-hidden mt-0.5">${avatar}</div>
      <div class="min-w-0 flex-1">
        <div class="flex items-baseline gap-2">
          <span class="font-medium text-sm" style="color:${getNameColor(msg.sender)}">${esc(msg.senderName || 'Unknown')}</span>
          <span class="text-[11px] text-quibble-text-m">${formatDate(msg.timestamp)}</span>
        </div>
        ${fileCard}
      </div>
    `
  }

  wrapper.querySelector('.media-preview')?.addEventListener('click', () => {
    if (!msg.coreKey) return
    window.open(buildMediaUrl(msg.coreKey, msg.filename || 'file', msg.mimeType || 'application/octet-stream'), '_blank')
  })

  wrapper.querySelector('.download-btn')?.addEventListener('click', (ev) => {
    const btn = ev.currentTarget as HTMLElement
    send({
      type: 'download-file',
      roomKey: state.activeRoom,
      coreKey: btn.dataset.core,
      fileName: btn.dataset.name,
      mimeType: btn.dataset.mime
    })
  })

  wrapper.querySelector('.pin-btn')?.addEventListener('click', (ev) => {
    const id = (ev.currentTarget as HTMLElement).dataset.id
    if (!id || !state.activeRoom) return
    send({ type: 'pin-message', roomKey: state.activeRoom, channelId: state.activeTextChannelByRoom.get(state.activeRoom) || 'general', messageId: id })
  })

  wrapper.querySelector('.delete-btn')?.addEventListener('click', (ev) => {
    const id = (ev.currentTarget as HTMLElement).dataset.id
    if (!id || !state.activeRoom) return
    send({ type: 'delete-message', roomKey: state.activeRoom, messageId: id })
  })

  wrapper.querySelector('.thread-btn')?.addEventListener('click', (ev) => {
    const id = (ev.currentTarget as HTMLElement).dataset.id
    if (!id) return
    openThreadPanel(id)
  })

  wrapper.querySelector('.thread-link')?.addEventListener('click', () => {
    if (msg.id) openThreadPanel(msg.id)
  })

  wrapper.querySelector('.reply-btn')?.addEventListener('click', () => beginReplyTo(msg))

  wireMessageReactionControls(wrapper, msg)

  return wrapper
}

/**
 * Build a text message row with edit, pin, thread, and react buttons.
 * Renders an inline edit input when `inlineEditMessageId` matches `msg.id`.
 * Grouped with the previous message when same sender within 7 minutes.
 */
function createTextMessageEl (msg: ClientMessage, lastSender: string | null, lastTime: number) {
  // Replies never group: they always show the quoted preview + author header.
  const grouped = !msg.replyToId && msg.sender === lastSender && (msg.timestamp - lastTime) < 420000
  const div = document.createElement('div')
  div.dataset.msgId = msg.id || ''
  const reactionBar = renderReactionBar(msg)
  const threadLink = renderThreadLink(msg)
  const replyPreview = renderReplyPreview(msg)
  const previews = renderUrlPreviews(msg)
  const canEdit = msg.sender === state.identity?.publicKey
  const admins = state.roomAdmins.get(state.activeRoom || '') || new Set()
  const canDelete = canEdit || (!!state.identity?.publicKey && admins.has(state.identity.publicKey))
  const isEditing = canEdit && msg.id && msg.id === inlineEditMessageId
  const editedBadge = msg.editedAt ? '<span class="ml-1 text-[11px] text-quibble-text-m">(edited)</span>' : ''
  const editValue = esc(inlineEditDraft || msg.text || '')
  const editField = `
    <div class="mt-1" style="width:min(920px, calc(100vw - 220px)); max-width:100%;">
      <input
        type="text"
        data-inline-edit-input="${esc(msg.id || '')}"
        value="${editValue}"
        placeholder="Edit message"
        class="w-full bg-quibble-serverbar rounded px-2 py-1 text-sm text-quibble-text font-mono focus:outline-none focus:ring-2 focus:ring-quibble-blurple"
        style="white-space: nowrap; overflow-x: auto; overflow-y: hidden;"
      >
      <div class="flex gap-1 mt-1">
        <button class="save-edit-btn px-2 py-0.5 rounded bg-quibble-blurple text-white text-[11px]">Save</button>
        <button class="cancel-edit-btn px-2 py-0.5 rounded bg-quibble-active text-[11px]">Cancel</button>
      </div>
    </div>
  `

  if (grouped) {
    div.className = 'flex pl-[72px] pr-4 py-0.5 relative group hover:bg-white/[0.02]'
    div.innerHTML = `
      <span class="absolute left-4 top-1 text-[10px] text-quibble-text-m opacity-0 group-hover:opacity-100 w-[44px] text-right">${formatTimeShort(msg.timestamp)}</span>
      <div class="min-w-0 flex-1">
        ${isEditing ? editField : `<div class="text-sm text-quibble-text-s leading-relaxed break-words">${formatContent(msg.text || '')}${editedBadge}</div>`}
        ${isEditing ? '' : previews}
        ${isEditing ? '' : reactionBar}
        ${isEditing ? '' : threadLink}
      </div>
      <div class="${isEditing ? 'hidden' : 'hidden group-hover:flex'} absolute -top-3 right-4 gap-0.5 bg-quibble-sidebar border border-quibble-divider rounded-lg p-0.5 shadow-md z-10">
        <button type="button" class="reply-btn msg-action-btn">Reply</button>
        ${canEdit ? '<button type="button" class="edit-btn msg-action-btn">Edit</button>' : ''}
        ${canDelete ? '<button type="button" class="delete-btn msg-action-btn">Delete</button>' : ''}
        <button type="button" class="pin-btn msg-action-btn">Pin</button>
        <button type="button" class="thread-btn msg-action-btn">Thread</button>
        <button type="button" class="reaction-add-btn msg-action-btn">React</button>
      </div>
    `
    div.querySelector('.edit-btn')?.addEventListener('click', () => beginInlineEdit(msg))
    div.querySelector('.delete-btn')?.addEventListener('click', () => {
      if (!msg.id || !state.activeRoom) return
      send({ type: 'delete-message', roomKey: state.activeRoom, messageId: msg.id })
    })
    wireInlineEditEvents(div, msg)
    div.querySelector('.pin-btn')?.addEventListener('click', () => {
      if (!msg.id || !state.activeRoom) return
      send({ type: 'pin-message', roomKey: state.activeRoom, channelId: state.activeTextChannelByRoom.get(state.activeRoom) || 'general', messageId: msg.id })
    })
    div.querySelector('.thread-btn')?.addEventListener('click', () => openThreadPanel(msg.id))
    div.querySelector('.thread-link')?.addEventListener('click', () => openThreadPanel(msg.id))
    div.querySelector('.reply-btn')?.addEventListener('click', () => beginReplyTo(msg))
    wireMessageReactionControls(div, msg)
    return div
  }

  const avatar = getSenderAvatarMarkup(msg)

  div.className = 'flex gap-4 px-4 pt-4 pb-0.5 relative group hover:bg-white/[0.02]'
  div.innerHTML = `
    <div class="w-10 h-10 rounded-full bg-quibble-blurple flex items-center justify-center text-sm font-bold flex-shrink-0 overflow-hidden mt-0.5">${avatar}</div>
    <div class="min-w-0 flex-1">
      ${replyPreview}
      <div class="flex items-baseline gap-2">
        <span class="font-medium text-sm" style="color:${getNameColor(msg.sender)}">${esc(msg.senderName || 'Unknown')}</span>
        <span class="text-[11px] text-quibble-text-m">${formatDate(msg.timestamp)}</span>
      </div>
      ${isEditing ? editField : `<div class="text-sm text-quibble-text-s leading-relaxed break-words">${formatContent(msg.text || '')}${editedBadge}</div>`}
      ${isEditing ? '' : previews}
      ${isEditing ? '' : reactionBar}
      ${isEditing ? '' : threadLink}
    </div>
    <div class="${isEditing ? 'hidden' : 'hidden group-hover:flex'} absolute -top-3 right-4 gap-0.5 bg-quibble-sidebar border border-quibble-divider rounded-lg p-0.5 shadow-md z-10">
      <button type="button" class="reply-btn msg-action-btn">Reply</button>
      ${canEdit ? '<button type="button" class="edit-btn msg-action-btn">Edit</button>' : ''}
      ${canDelete ? '<button type="button" class="delete-btn msg-action-btn">Delete</button>' : ''}
      <button type="button" class="pin-btn msg-action-btn">Pin</button>
      <button type="button" class="thread-btn msg-action-btn">Thread</button>
      <button type="button" class="reaction-add-btn msg-action-btn">React</button>
    </div>
  `

  div.querySelector('.edit-btn')?.addEventListener('click', () => beginInlineEdit(msg))
  div.querySelector('.delete-btn')?.addEventListener('click', () => {
    if (!msg.id || !state.activeRoom) return
    send({ type: 'delete-message', roomKey: state.activeRoom, messageId: msg.id })
  })
  wireInlineEditEvents(div, msg)
  div.querySelector('.pin-btn')?.addEventListener('click', () => {
    if (!msg.id || !state.activeRoom) return
    send({ type: 'pin-message', roomKey: state.activeRoom, channelId: state.activeTextChannelByRoom.get(state.activeRoom) || 'general', messageId: msg.id })
  })
  div.querySelector('.thread-btn')?.addEventListener('click', () => openThreadPanel(msg.id))
  div.querySelector('.thread-link')?.addEventListener('click', () => openThreadPanel(msg.id))
  div.querySelector('.reply-btn')?.addEventListener('click', () => beginReplyTo(msg))
  div.querySelector('.reply-preview')?.addEventListener('click', () => jumpToMessage(msg.replyToId))
  wireMessageReactionControls(div, msg)

  return div
}

/** Wire keyboard (Enter/Escape) and button events to the inline edit input inside `container`. */
function wireInlineEditEvents (container: HTMLElement, msg: ClientMessage) {
  const input = container.querySelector(`[data-inline-edit-input="${esc(msg.id || '')}"]`) as HTMLInputElement | null
  if (!input) return

  const save = () => submitInlineEdit(msg, input.value)

  input.addEventListener('input', () => {
    inlineEditDraft = input.value
  })

  input.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      save()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      cancelInlineEdit()
    }
  })

  container.querySelector('.save-edit-btn')?.addEventListener('click', save)
  container.querySelector('.cancel-edit-btn')?.addEventListener('click', cancelInlineEdit)
}

/** Enter inline edit mode for a message, rendering its input field and focusing it. */
function beginInlineEdit (msg: ClientMessage) {
  if (!msg?.id) return
  inlineEditMessageId = msg.id
  inlineEditDraft = String(msg.text || '')
  updateMessageEl(msg.id)

  requestAnimationFrame(() => {
    const safeId = CSS?.escape ? CSS.escape(String(msg.id)) : String(msg.id)
    const input = document.querySelector(`[data-inline-edit-input="${safeId}"]`) as HTMLInputElement
    if (!input) return
    input.focus()
    input.setSelectionRange(input.value.length, input.value.length)
  })
}

/** Exit inline edit mode without saving, restoring the message to its original display. */
function cancelInlineEdit () {
  const id = inlineEditMessageId
  inlineEditMessageId = null
  inlineEditDraft = ''
  if (id) updateMessageEl(id)
}

/**
 * Clear edit state and send the edited text to the backend.
 * The UI update happens immediately (edit field is hidden); the message text
 * updates when the server echoes back a `message-edit` system message.
 */
function submitInlineEdit (msg: ClientMessage, nextValue: string) {
  if (!msg?.id || !state.activeRoom) return
  const current = String(msg.text || '')
  const text = String(nextValue || '').trim()
  if (!text || text === current) return

  inlineEditMessageId = null
  inlineEditDraft = ''
  updateMessageEl(msg.id)

  send({
    type: 'edit-message',
    roomKey: state.activeRoom,
    channelId: state.activeTextChannelByRoom.get(state.activeRoom) || 'general',
    messageId: msg.id,
    text
  })
}


