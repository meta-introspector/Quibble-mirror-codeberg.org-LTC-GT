// ─── Friends view ─────────────────────────────────────────────────────────────

let friendsActiveTab: 'all' | 'pending' = 'all'

const SVG_MESSAGE = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`
const SVG_CHECK  = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-11"/></svg>`
const SVG_X      = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6l12 12M18 6l-12 12"/></svg>`
const SVG_PEOPLE = `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7" r="4"/><path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2"/><path d="M19 8v6M16 11h6"/></svg>`


function actionCircle (cls: string, title: string, svg: string, colorCls = 'text-quibble-text-m hover:text-quibble-text'): string {
  return `<button class="${cls} w-8 h-8 rounded-full bg-quibble-bg flex items-center justify-center ${colorCls} hover:bg-quibble-serverbar transition-colors" title="${title}">${svg}</button>`
}

function avatarCircle (initial: string, bg: string, size = 'w-9 h-9'): string {
  return `<div class="${size} rounded-full ${bg} flex items-center justify-center text-sm font-semibold text-white select-none">${esc(initial)}</div>`
}

const AVATAR_COLORS = ['bg-quibble-blurple', 'bg-quibble-green', 'bg-quibble-active']
function avatarBg (key: string): string {
  const n = parseInt(key.slice(0, 2), 16) % AVATAR_COLORS.length
  return AVATAR_COLORS[n]
}

function friendAvatar (name: string, avatar: string | null | undefined, bg: string, size = 'w-9 h-9'): string {
  if (avatar) {
    return `<img src="${esc(avatar)}" class="${size} rounded-full object-cover select-none" alt="${esc(name)}">`
  }
  return avatarCircle((name || '?').charAt(0).toUpperCase(), bg, size)
}

function renderFriendsHome () {
  const container = dom.friendRows
  if (!container) return

  const pendingCount = [...state.friends.values()].filter((f) => f.status === 'pending-in' || f.status === 'pending-out').length
  if (dom.friendsPendingBadge) {
    dom.friendsPendingBadge.textContent = String(pendingCount)
    dom.friendsPendingBadge.classList.toggle('hidden', pendingCount === 0)
  }

  const active   = 'px-3 py-1 text-sm font-medium text-quibble-text bg-quibble-active rounded'
  const inactive = 'px-3 py-1 text-sm font-medium text-quibble-text-m hover:text-quibble-text hover:bg-quibble-hover rounded transition-colors'
  if (dom.friendsTabAll)     dom.friendsTabAll.className     = friendsActiveTab === 'all'     ? active : inactive
  if (dom.friendsTabPending) dom.friendsTabPending.className = `relative ${friendsActiveTab === 'pending' ? active : inactive}`

  container.innerHTML = ''
  if (friendsActiveTab === 'all') renderAllTab(container)
  else                            renderPendingTab(container)
}

function renderAllTab (container: HTMLElement) {
  const friends = [...state.friends.entries()].filter(([, f]) => f.status === 'friend')

  if (friends.length === 0 && state.rooms.size === 0) {
    renderFirstTimeEmpty(container)
    return
  }

  if (friends.length === 0) {
    renderEmpty(container, 'No friends yet', 'Join a room to meet people, or add someone with their key.')
    return
  }

  const label = document.createElement('p')
  label.className = 'px-5 pt-4 pb-1 text-xs font-medium text-quibble-text-s uppercase tracking-wide'
  label.textContent = `All friends — ${friends.length}`
  container.appendChild(label)

  for (const [key, friend] of friends) {
    container.appendChild(buildFriendRow(key, friend))
  }
}

function renderPendingTab (container: HTMLElement) {
  const incoming = [...state.friends.entries()].filter(([, f]) => f.status === 'pending-in')
  const outgoing = [...state.friends.entries()].filter(([, f]) => f.status === 'pending-out')

  if (incoming.length === 0 && outgoing.length === 0) {
    renderEmpty(container, 'No pending requests', 'Click Add Friend to send one.')
    return
  }

  if (incoming.length > 0) {
    const label = document.createElement('p')
    label.className = 'px-5 pt-4 pb-1 text-xs font-medium text-quibble-text-s uppercase tracking-wide'
    label.textContent = `Incoming — ${incoming.length}`
    container.appendChild(label)

    for (const [key, req] of incoming) {
      container.appendChild(buildIncomingRow(key, req))
    }
  }

  if (outgoing.length > 0) {
    const label = document.createElement('p')
    label.className = 'px-5 pt-4 pb-1 text-xs font-medium text-quibble-text-s uppercase tracking-wide'
    label.textContent = `Sent — ${outgoing.length}`
    container.appendChild(label)

    for (const [key, req] of outgoing) {
      container.appendChild(buildOutgoingRow(key, req))
    }
  }
}

function buildFriendRow (key: string, friend: { name?: string; avatar?: string | null }): HTMLElement {
  const name    = friend.name || key.slice(0, 8)
  const hasDm   = Boolean(getDmRoomKeyForFriend(key))

  const row = document.createElement('div')
  row.className = 'group flex items-center gap-3 px-4 py-3 border-b border-quibble-divider hover:bg-quibble-hover transition-colors'
  row.innerHTML = `
    <div class="shrink-0">
      ${friendAvatar(name, friend.avatar, avatarBg(key))}
    </div>
    <div class="flex-1 min-w-0">
      <p class="text-sm font-medium text-quibble-text truncate">${esc(name)}</p>
    </div>
    <div class="flex gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
      ${hasDm ? actionCircle('dm-btn', 'Message', SVG_MESSAGE) : ''}
      ${actionCircle('remove-friend-btn', 'Remove Friend', SVG_X, 'text-quibble-red hover:text-quibble-text')}
    </div>
  `
  row.querySelector('.dm-btn')?.addEventListener('click', () => openDmWithFriend(key))
  row.querySelector('.remove-friend-btn')?.addEventListener('click', async () => {
    const confirmed = await appConfirm(
      `Remove ${name} from your friends? Your conversation history will be kept.`,
      { title: 'Remove Friend', confirmText: 'Remove' }
    )
    if (!confirmed) return
    send({ type: 'remove-friend', targetKey: key })
  })
  return row
}

function buildIncomingRow (key: string, req: { name: string; avatar?: string | null }): HTMLElement {
  const name    = req.name || key.slice(0, 8)

  const row = document.createElement('div')
  row.className = 'flex items-center gap-3 px-4 py-3 border-b border-quibble-divider'
  row.innerHTML = `
    <div class="relative shrink-0">
      ${friendAvatar(name, req.avatar, avatarBg(key))}
    </div>
    <div class="flex-1 min-w-0">
      <p class="text-sm font-medium text-quibble-text truncate">${esc(name)}</p>
      <p class="text-xs text-quibble-text-s">Incoming friend request</p>
    </div>
    <div class="flex gap-2">
      ${actionCircle('accept', 'Accept', SVG_CHECK, 'text-quibble-green hover:text-quibble-text')}
      ${actionCircle('decline', 'Ignore', SVG_X, 'text-quibble-red hover:text-quibble-text')}
    </div>
  `
  row.querySelector('.accept')?.addEventListener('click', () => {
    // The server's friend record already carries their name/avatar/dmKey.
    send({ type: 'friend-accept', targetKey: key })
  })
  row.querySelector('.decline')?.addEventListener('click', () => {
    send({ type: 'decline-friend-request', fromKey: key })
    state.friends.delete(key)
    renderFriendsHome()
  })
  return row
}

function buildOutgoingRow (key: string, req: { name: string; avatar?: string | null }): HTMLElement {
  const name    = req.name || key.slice(0, 8)

  const row = document.createElement('div')
  row.className = 'flex items-center gap-3 px-4 py-3 border-b border-quibble-divider'
  row.innerHTML = `
    <div class="relative shrink-0">
      ${friendAvatar(name, req.avatar, 'bg-quibble-active')}
    </div>
    <div class="flex-1 min-w-0">
      <p class="text-sm font-medium text-quibble-text-m truncate">${esc(name)}</p>
      <p class="text-xs text-quibble-text-s">Outgoing · waiting to accept</p>
    </div>
    <div class="flex gap-2">
      ${actionCircle('cancel-request', 'Cancel Request', SVG_X, 'text-quibble-red hover:text-quibble-text')}
    </div>
  `
  row.querySelector('.cancel-request')?.addEventListener('click', () => {
    send({ type: 'cancel-friend-request', targetKey: key })
    state.friends.delete(key)
    renderFriendsHome()
  })
  return row
}


function renderEmpty (container: HTMLElement, heading: string, body: string) {
  container.innerHTML = `
    <div class="flex flex-col items-center justify-center h-full text-center px-8 py-16">
      <p class="text-base font-medium text-quibble-text mb-1">${esc(heading)}</p>
      <p class="text-sm text-quibble-text-s max-w-xs leading-relaxed">${esc(body)}</p>
    </div>
  `
}

function renderFirstTimeEmpty (container: HTMLElement) {
  container.innerHTML = `
    <div class="flex flex-col items-center justify-center h-full text-center px-8 py-16">
      <div class="w-16 h-16 rounded-full bg-quibble-active flex items-center justify-center mb-4 text-quibble-text-s">
        ${SVG_PEOPLE}
      </div>
      <h3 class="text-lg font-semibold mb-2">Grow your circle</h3>
      <p class="text-sm text-quibble-text-s max-w-xs leading-relaxed mb-6">
        Share your friend key, or paste one you received to send a request. Requests travel peer-to-peer — both of you need to be online once to connect.
      </p>
      <div class="flex gap-3">
        <button id="friendsEmptyJoinRoom"
          class="px-4 py-2 rounded text-sm font-medium bg-quibble-active hover:bg-quibble-hover text-quibble-text transition-colors">
          Join a Room
        </button>
        <button id="friendsEmptyAddFriend"
          class="px-4 py-2 rounded text-sm font-medium bg-quibble-green hover:opacity-90 text-white transition-opacity">
          Add Friend
        </button>
      </div>
    </div>
  `
  container.querySelector('#friendsEmptyJoinRoom')?.addEventListener('click', () => dom.btnAddRoom?.click())
  container.querySelector('#friendsEmptyAddFriend')?.addEventListener('click', openAddFriendModal)
}

function renderDmList () {
  const container = dom.dmList
  if (!container) return
  container.innerHTML = ''

  const dmRooms = [...state.rooms.entries()].filter(([, r]) => r.type === 'dm')

  if (dmRooms.length === 0) {
    const p = document.createElement('p')
    p.className = 'px-1 py-2 text-xs text-quibble-text-s'
    p.textContent = 'No direct messages yet'
    container.appendChild(p)
    return
  }

  for (const [roomKey, dmRoom] of dmRooms) {
    const peer        = resolveDmPeer(dmRoom)
    const name        = peer?.name || roomKey.slice(0, 8)
    const avatar      = peer?.avatar ?? null
    const isActive    = state.activeRoom === roomKey
    const bg          = peer ? avatarBg(peer.key) : 'bg-quibble-active'

    const btn = document.createElement('button')
    btn.className = `w-full flex items-center gap-2 px-2 py-1.5 rounded text-left transition-colors ${isActive ? 'bg-quibble-active text-quibble-text' : 'text-quibble-text-m hover:bg-quibble-hover hover:text-quibble-text'}`
    btn.innerHTML = `
      ${avatar ? `<img src="${esc(avatar)}" class="w-7 h-7 rounded-full object-cover select-none shrink-0" alt="${esc(name)}">` : `<div class="w-7 h-7 rounded-full ${bg} flex items-center justify-center text-xs font-semibold text-white select-none shrink-0">${esc(name.charAt(0).toUpperCase())}</div>`}
      <span class="flex-1 text-sm truncate">${esc(name)}</span>
    `
    btn.addEventListener('click', () => selectRoom(roomKey))
    container.appendChild(btn)
  }
}

// ─── Navigation helper ────────────────────────────────────────────────────────

function openDmWithFriend (friendKey: string) {
  const dmRoomKey = getDmRoomKeyForFriend(friendKey)
  if (dmRoomKey) selectRoom(dmRoomKey)
}

// ─── Add Friend modal ─────────────────────────────────────────────────────────

function openAddFriendModal () {
  const modal = dom.addFriendModal
  if (!modal) return
  if (dom.addFriendMyLink) {
    dom.addFriendMyLink.value = state.identity?.publicKey || ''
  }
  if (dom.addFriendTheirLink) dom.addFriendTheirLink.value = ''
  modal.style.display = 'flex'
}

function closeAddFriendModal () {
  if (dom.addFriendModal) dom.addFriendModal.style.display = 'none'
}

dom.btnAddFriend?.addEventListener('click', openAddFriendModal)
dom.btnCloseAddFriend?.addEventListener('click', closeAddFriendModal)
dom.addFriendModal?.addEventListener('click', (e) => {
  if (e.target === dom.addFriendModal) closeAddFriendModal()
})

// ─── Tab handlers ─────────────────────────────────────────────────────────────

dom.friendsTabAll?.addEventListener('click', () => { friendsActiveTab = 'all'; renderFriendsHome() })
dom.friendsTabPending?.addEventListener('click', () => { friendsActiveTab = 'pending'; renderFriendsHome() })

// ─── Friend key exchange ──────────────────────────────────────────────────────

function parseFriendLink (raw: string) {
  const bare = String(raw || '').trim().toLowerCase()
  if (/^[a-f0-9]{64}$/.test(bare)) return bare
  return null
}

dom.btnCopyAddFriend?.addEventListener('click', async () => {
  const key = state.identity?.publicKey || ''
  if (!key) {
    appAlert('Identity not available yet. Please wait for P2P connection.', { title: 'Error' })
    return
  }
  try {
    await navigator.clipboard.writeText(key)
    const btn = dom.btnCopyAddFriend
    const orig = btn.textContent
    btn.textContent = 'Copied!'
    setTimeout(() => { btn.textContent = orig }, 1500)
  } catch {
    appAlert(key, { title: 'Your Friend Key' })
  }
})

dom.btnSendFriendRequest?.addEventListener('click', async () => {
  const input = dom.addFriendTheirLink
  if (!input) return

  let text = ((input as unknown) as HTMLInputElement).value.trim()
  if (!text) {
    try { text = await navigator.clipboard.readText() } catch { /* ignore */ }
  }

  const friendKey = parseFriendLink(text)
  if (!friendKey) {
    appAlert('Invalid key. Expected a 64-character hex public key.', { title: 'Invalid Key' })
    return
  }
  if (friendKey === state.identity?.publicKey) {
    appAlert("That's your own public key!", { title: 'Oops' })
    return
  }
  if (state.friends.get(friendKey)?.status === 'friend') {
    appAlert('You are already friends with this user.', { title: 'Already Friends' })
    openDmWithFriend(friendKey)
    closeAddFriendModal()
    return
  }

  // The server echoes friend-updated (pending-out, or straight to friend when
  // they had already requested us); this set is just optimistic UI.
  send({ type: 'friend-request', targetKey: friendKey })
  state.friends.set(friendKey, { status: 'pending-out', name: friendKey.slice(0, 8), avatar: null })
  closeAddFriendModal()
  friendsActiveTab = 'pending'
  renderFriendsHome()
  appAlert('Friend request sent!', { title: 'Request Sent' })
})

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeAddFriendModal()
})
