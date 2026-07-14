let composerReplyTarget: ClientMessage | null = null
let composerReplyRoom: string | null = null

/**
 * Enter reply mode: the next sent message will reference `msg` via `replyToId`.
 * Shows the "Replying to …" bar above the composer and focuses the input.
 */
function beginReplyTo (msg: ClientMessage) {
  if (!msg?.id || !state.activeRoom) return
  composerReplyTarget = msg
  composerReplyRoom = state.activeRoom
  if (dom.replyBarText) {
    dom.replyBarText.textContent = `${msg.senderName || 'Unknown'}: ${(msg.text || msg.filename || '').slice(0, 120)}`
  }
  dom.replyBar?.classList.remove('hidden')
  dom.messageInput?.focus()
}

/** Exit reply mode and hide the reply bar. */
function cancelReplyTo () {
  composerReplyTarget = null
  composerReplyRoom = null
  dom.replyBar?.classList.add('hidden')
}

dom.btnCancelReply?.addEventListener('click', () => cancelReplyTo())

dom.messageInput.addEventListener('keydown', (e: KeyboardEvent) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    sendMessage()
    return
  }
  if (e.key === 'Escape' && composerReplyTarget) {
    e.preventDefault()
    cancelReplyTo()
  }
})

/** Resize the message input textarea to fit its content, clamped to [48px, 192px]. */
function updateMessageInputSize () {
  if (!dom.messageInput) return
  const minHeight = 48
  const maxHeight = 192

  dom.messageInput.style.height = `${minHeight}px`
  const nextHeight = Math.min(dom.messageInput.scrollHeight, maxHeight)
  dom.messageInput.style.height = `${nextHeight}px`
  dom.messageInput.style.overflowY = dom.messageInput.scrollHeight > maxHeight ? 'auto' : 'hidden'
}

dom.messageInput.addEventListener('input', () => {
  updateMessageInputSize()
})

/** Queue a textarea resize on the next animation frame (needed after font/layout changes). */
function scheduleMessageInputSizeSync () {
  requestAnimationFrame(() => updateMessageInputSize())
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    scheduleMessageInputSizeSync()
  }, { once: true })
} else {
  scheduleMessageInputSizeSync()
}

window.addEventListener('load', () => {
  scheduleMessageInputSizeSync()
}, { once: true })

document.fonts?.ready
  ?.then(() => {
    scheduleMessageInputSizeSync()
  })
  .catch(() => {})

/** Request older message history when the user scrolls near the top of the list. */
function onMessagesScroll (el: HTMLElement) {
  if (!state.activeRoom) return
  if (el.scrollTop > 120) return
  const cursor = state.historyCursorByRoom.get(state.activeRoom)
  if (cursor == null) return
  requestRoomHistory(state.activeRoom, { count: 100, beforeSeq: cursor as number })
}

dom.messagesScroll?.addEventListener('scroll', () => onMessagesScroll(dom.messagesScroll))
dom.dmMessagesScroll?.addEventListener('scroll', () => onMessagesScroll(dom.dmMessagesScroll))

/** Read the composer input and send a text message to the active channel. */
function sendMessage () {
  const text = dom.messageInput.value.trim()
  if (!text || !state.activeRoom) return
  const room = state.rooms.get(state.activeRoom)
  if (room?.writable === false) {
    appAlert('This room is read-only for this identity. Ask an existing writer to grant write access first.', { title: 'Read-only room' })
    return
  }

  // Only attach the reply reference if the reply was started in the room we are sending to.
  const replyToId = (composerReplyTarget && composerReplyRoom === state.activeRoom)
    ? composerReplyTarget.id
    : undefined

  send({
    type: 'send-message',
    roomKey: state.activeRoom,
    channelId: state.activeTextChannelByRoom.get(state.activeRoom) || 'general',
    text,
    ...(replyToId ? { replyToId } : {})
  })

  cancelReplyTo()
  dom.messageInput.value = ''
  updateMessageInputSize()
}

dom.btnAttachFile.addEventListener('click', () => dom.fileInput.click())
dom.fileInput.addEventListener('change', async (e: Event) => {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (!file || !state.activeRoom) return

  const dataBase64 = await fileToBase64(file)
  const preview = await makeImagePreview(file)
  send({
    type: 'upload-file',
    roomKey: state.activeRoom,
    channelId: state.activeTextChannelByRoom.get(state.activeRoom) || 'general',
    fileName: file.name,
    mimeType: file.type || 'application/octet-stream',
    dataBase64,
    preview
  })

  dom.fileInput.value = ''
})

dom.btnEmoji.addEventListener('click', () => {
  dom.emojiPicker.classList.toggle('hidden')
  renderEmojiPicker()
})

/**
 * Replay custom-emoji-add/remove system messages to rebuild the emoji map for a room.
 * Must be called after new messages are appended so the map stays in sync.
 */
function rebuildRoomEmojiMap (roomKey: string) {
  const map = new Map()
  const msgs = state.messagesByRoom.get(roomKey) || []

  for (const m of msgs) {
    if (m?.type === 'system' && m?.action === 'custom-emoji-add' && m?.data?.name && m?.data?.imageData) {
      map.set(String(m.data.name).toLowerCase(), m.data.imageData)
    }
    if (m?.type === 'system' && m?.action === 'custom-emoji-remove' && m?.data?.name) {
      map.delete(String(m.data.name).toLowerCase())
    }
  }

  state.roomEmojis.set(roomKey, map)
}

let cachedSystemEmojiList: string[] | null = null
/**
 * Return a cached list of renderable system emojis.
 * Scans Unicode ranges 0x2600–0x27BF and 0x1F000–0x1FAFF on first call;
 * subsequent calls return the cached array.
 */
function getSystemEmojiList () {
  if (Array.isArray(cachedSystemEmojiList) && cachedSystemEmojiList.length > 0) return cachedSystemEmojiList

  const list = [...UNICODE_EMOJIS]
  const seen = new Set(list)
  const pushUnique = (emoji: string) => {
    if (!emoji || seen.has(emoji)) return
    seen.add(emoji)
    list.push(emoji)
  }

  const ranges = [
    [0x2600, 0x27BF],
    [0x1F000, 0x1FAFF]
  ]

  for (const [start, end] of ranges) {
    for (let codePoint = start; codePoint <= end; codePoint++) {
      const emoji = String.fromCodePoint(codePoint)
      if (/\p{Emoji_Presentation}/u.test(emoji)) {
        pushUnique(emoji)
      }
    }
  }

  cachedSystemEmojiList = list
  return cachedSystemEmojiList
}

/** Populate the emoji picker panel with server custom emojis and system emojis. */
function renderEmojiPicker () {
  if (!dom.emojiGrid || !dom.customEmojiGrid) return

  dom.customEmojiGrid.innerHTML = ''
  const custom = state.roomEmojis.get(state.activeRoom!) || new Map()
  for (const [name, src] of custom) {
    const b = document.createElement('button')
    b.className = 'h-8 w-8 rounded hover:bg-quibble-hover flex items-center justify-center'
    b.title = `:${name}:`
    b.innerHTML = `<img src="${src}" class="h-6 w-6 rounded" alt=":${name}:">`
    b.addEventListener('click', () => insertAtCursor(dom.messageInput, `:${name}:`))
    dom.customEmojiGrid.appendChild(b)
  }

  dom.emojiGrid.innerHTML = ''
  const allSystemEmojis = getSystemEmojiList()
  const fragment = document.createDocumentFragment()
  for (const emoji of allSystemEmojis) {
    const b = document.createElement('button')
    b.className = 'h-8 w-8 rounded hover:bg-quibble-hover text-xl leading-none'
    b.textContent = emoji
    b.addEventListener('click', () => insertAtCursor(dom.messageInput, emoji))
    fragment.appendChild(b)
  }
  dom.emojiGrid.appendChild(fragment)
}
