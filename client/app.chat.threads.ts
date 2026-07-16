/**
 * Memoized per-root reply summary for a room: rootMsgId -> { count, lastTs }
 * of non-deleted replies. The message log is append-only (edits, deletes, and
 * reactions all arrive as appended records), so `(roomKey, length)` is an exact
 * version key — the cache can never go stale and needs no manual invalidation.
 */
let threadSummaryCache: { roomKey: string, length: number, byRoot: Map<string, { count: number, lastTs: number }> } | null = null

function getThreadSummary (roomKey: string) {
  const roomMsgs = state.messagesByRoom.get(roomKey) || []
  if (threadSummaryCache && threadSummaryCache.roomKey === roomKey && threadSummaryCache.length === roomMsgs.length) {
    return threadSummaryCache.byRoot
  }

  const byRoot = new Map<string, { count: number, lastTs: number }>()
  for (const m of roomMsgs) {
    if (!m?.threadRootId || m._deleted) continue
    const rootId = String(m.threadRootId)
    const entry = byRoot.get(rootId) || { count: 0, lastTs: 0 }
    entry.count += 1
    entry.lastTs = Math.max(entry.lastTs, m.timestamp || 0)
    byRoot.set(rootId, entry)
  }

  threadSummaryCache = { roomKey, length: roomMsgs.length, byRoot }
  return byRoot
}

function openThreadPanel (rootId: string) {
  state.activeThreadRootId = rootId
  renderThreadPanel()
}

function closeThreadPanel () {
  state.activeThreadRootId = null
  dom.threadPanel?.classList.add('hidden')
  if (dom.threadMessages) dom.threadMessages.innerHTML = ''
}

/** The thread root shown on the previous render, to detect switching threads. */
let lastRenderedThreadRootId: string | null = null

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

  const scroller = dom.threadMessages
  const isFreshView = dom.threadPanel.classList.contains('hidden') || lastRenderedThreadRootId !== state.activeThreadRootId
  const wasNearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48
  const prevScrollTop = scroller.scrollTop

  dom.threadPanel.classList.remove('hidden')
  lastRenderedThreadRootId = state.activeThreadRootId
  dom.threadRoot.innerHTML = ''
  dom.threadRoot.appendChild(createThreadMessageEl(root))
  scroller.innerHTML = ''

  const replies = roomMsgs.filter((m) => m.threadRootId === state.activeThreadRootId)
  for (const msg of replies) {
    scroller.appendChild(createThreadMessageEl(msg))
  }
  scroller.scrollTop = (isFreshView || wasNearBottom) ? scroller.scrollHeight : prevScrollTop
}

/**
 * Build an interactive thread row (root or reply): compact header + content,
 * reaction chips, and a hover bar with React and (when allowed) Delete.
 */
function createThreadMessageEl (msg: ClientMessage) {
  const admins = state.roomAdmins.get(state.activeRoom || '') || new Set()
  const canDelete = msg.sender === state.identity?.publicKey || (!!state.identity?.publicKey && admins.has(state.identity.publicKey))
  const editedBadge = msg.editedAt ? '<span class="ml-1 text-[11px] text-quibble-text-m">(edited)</span>' : ''
  const body = msg._deleted
    ? '<div class="text-sm italic text-quibble-text-m leading-relaxed">This message was deleted</div>'
    : `<div class="text-sm text-quibble-text-s leading-relaxed break-words">${formatContent(msg.text || msg.filename || '')}${editedBadge}</div>`
  const actionBar = msg._deleted ? '' : `
    <div class="hidden group-hover:flex absolute -top-3 right-2 gap-0.5 bg-quibble-sidebar border border-quibble-divider rounded-lg p-0.5 shadow-md z-10">
      <button type="button" class="reaction-add-btn msg-action-btn">React</button>
      ${canDelete ? '<button type="button" class="delete-btn msg-action-btn">Delete</button>' : ''}
    </div>
  `

  const row = document.createElement('div')
  row.dataset.msgId = msg.id || ''
  row.className = 'relative group rounded px-1 py-1 hover:bg-white/[0.02]'
  row.innerHTML = `
    <div class="flex gap-3">
      <div class="w-8 h-8 rounded-full bg-quibble-blurple flex items-center justify-center text-xs font-bold flex-shrink-0 overflow-hidden">${getSenderAvatarMarkup(msg)}</div>
      <div class="min-w-0 flex-1">
        <div class="flex items-baseline gap-2">
          <span class="font-medium text-sm" style="color:${getNameColor(msg.sender)}">${esc(msg.senderName || 'Unknown')}</span>
          <span class="text-[11px] text-quibble-text-m">${formatTimeShort(msg.timestamp)}</span>
        </div>
        ${body}
        ${msg._deleted ? '' : renderReactionBar(msg)}
      </div>
    </div>
    ${actionBar}
  `

  row.querySelector('.delete-btn')?.addEventListener('click', () => {
    if (!msg.id || !state.activeRoom) return
    send({ type: 'delete-message', roomKey: state.activeRoom, messageId: msg.id })
  })
  wireMessageReactionControls(row, msg)

  return row
}

/**
 * Return the "🧵 N replies" link HTML for a message that has thread replies,
 * or `''` if it has none. Clicks are wired via the `.thread-link` class.
 */
function renderThreadLink (msg: ClientMessage) {
  if (!state.activeRoom || !msg?.id) return ''
  const summary = getThreadSummary(state.activeRoom).get(msg.id)
  if (!summary) return ''

  const label = summary.count === 1 ? '1 reply' : `${summary.count} replies`
  return `
    <button type="button" class="thread-link inline-flex items-center gap-2 mt-1.5 text-[13px] font-semibold text-quibble-blurple hover:underline">
      🧵 ${label}
      <span class="font-normal text-quibble-text-m">Last reply ${formatTimeShort(summary.lastTs)}</span>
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
