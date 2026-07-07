// Thread side-panel and in-channel thread affordances.
// Threads branch a side discussion off a root message: replies carry
// `threadRootId` and are hidden from the main channel list.

function openThreadPanel (rootId: string) {
  state.activeThreadRootId = rootId
  renderThreadPanel()
}

function closeThreadPanel () {
  state.activeThreadRootId = null
  dom.threadPanel?.classList.add('hidden')
  if (dom.threadMessages) dom.threadMessages.innerHTML = ''
}

function renderThreadPanel () {
  if (!dom.threadPanel) return
  if (!state.activeRoom || !state.activeThreadRootId) {
    dom.threadPanel.classList.add('hidden')
    return
  }

  const roomMsgs = state.messagesByRoom.get(state.activeRoom) || []
  const root = roomMsgs.find((m) => m.id === state.activeThreadRootId)
  if (!root) {
    closeThreadPanel()
    return
  }

  dom.threadPanel.classList.remove('hidden')
  dom.threadRoot.innerHTML = renderThreadMessageRow(root)
  dom.threadMessages.innerHTML = ''

  const replies = roomMsgs.filter((m) => m.threadRootId === state.activeThreadRootId)
  for (const msg of replies) {
    const row = document.createElement('div')
    row.innerHTML = renderThreadMessageRow(msg)
    dom.threadMessages.appendChild(row)
  }
  dom.threadMessages.scrollTop = dom.threadMessages.scrollHeight
}

/** Render a compact avatar + name + time + text row used for both the thread root and replies. */
function renderThreadMessageRow (msg: ClientMessage) {
  return `
    <div class="flex gap-3">
      <div class="w-8 h-8 rounded-full bg-quibble-blurple flex items-center justify-center text-xs font-bold flex-shrink-0 overflow-hidden">${getSenderAvatarMarkup(msg)}</div>
      <div class="min-w-0 flex-1">
        <div class="flex items-baseline gap-2">
          <span class="font-medium text-sm" style="color:${getNameColor(msg.sender)}">${esc(msg.senderName || 'Unknown')}</span>
          <span class="text-[11px] text-quibble-text-m">${formatTimeShort(msg.timestamp)}</span>
        </div>
        <div class="text-sm text-quibble-text-s leading-relaxed break-words">${formatContent(msg.text || msg.filename || '')}</div>
      </div>
    </div>
  `
}

/**
 * Return the "🧵 N replies" link HTML for a message that has thread replies,
 * or `''` if it has none. Clicks are wired via the `.thread-link` class.
 */
function renderThreadLink (msg: ClientMessage) {
  if (!state.activeRoom || !msg?.id) return ''
  const roomMsgs = state.messagesByRoom.get(state.activeRoom) || []
  const replies = roomMsgs.filter((m) => m.threadRootId === msg.id)
  if (replies.length === 0) return ''

  const last = replies[replies.length - 1]
  const label = replies.length === 1 ? '1 reply' : `${replies.length} replies`
  return `
    <button type="button" class="thread-link inline-flex items-center gap-2 mt-1.5 text-[13px] font-semibold text-quibble-blurple hover:underline">
      🧵 ${label}
      <span class="font-normal text-quibble-text-m">Last reply ${formatTimeShort(last.timestamp)}</span>
    </button>
  `
}

/** Read the thread composer and send a reply to the active thread. */
function sendThreadReply () {
  if (!state.activeThreadRootId) return
  const text = (dom.threadInput?.value || '').trim()
  if (!text || !state.activeRoom) return

  send({
    type: 'send-message',
    roomKey: state.activeRoom,
    channelId: state.activeTextChannelByRoom.get(state.activeRoom) || 'general',
    text,
    threadRootId: state.activeThreadRootId
  })
  dom.threadInput.value = ''
}

dom.btnCloseThread?.addEventListener('click', () => closeThreadPanel())
dom.threadInput?.addEventListener('keydown', (e: KeyboardEvent) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    sendThreadReply()
  }
})
