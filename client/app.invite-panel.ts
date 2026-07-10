const INVITE_AVATAR_COLORS = ['#5865f2', '#3ba55c', '#eb459e', '#faa61a', '#ed4245', '#9b59b6']

function inviteAvatarColor (key: string) {
  let h = 0
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) & 0xffff
  return INVITE_AVATAR_COLORS[h % INVITE_AVATAR_COLORS.length]
}

function inviteInitials (name: string) {
  const parts = name.trim().split(/\s+/)
  return parts.length >= 2
    ? (parts[0][0] + parts[1][0]).toUpperCase()
    : name.slice(0, 2).toUpperCase()
}

function renderInvitePanelFriends (query: string) {
  dom.invitePanelFriendList.innerHTML = ''
  const q = query.trim().toLowerCase()
  let count = 0

  for (const [key, friend] of state.friends) {
    if (friend.status !== 'friend') continue
    const name = friend.name || key.slice(0, 8)
    if (q && !name.toLowerCase().includes(q)) continue

    const color = inviteAvatarColor(key)
    const initials = inviteInitials(name)
    const avatar = friend.avatar ? String(friend.avatar) : null
    const avatarMarkup = avatar
      ? `<img src="${esc(avatar)}" class="w-8 h-8 rounded-full object-cover shrink-0" alt="${esc(name)}">`
      : `<div class="w-8 h-8 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0" style="background-color:${color}">${esc(initials)}</div>`

    const row = document.createElement('div')
    row.className = 'flex items-center gap-3 px-2 py-2 rounded-lg hover:bg-quibble-hover transition-colors'
    row.innerHTML = `
      ${avatarMarkup}
      <span class="flex-1 truncate text-sm font-medium">${esc(name)}</span>
      <button class="invite-btn text-xs font-semibold px-3 py-1  border-quibble-blurple text-quibble-blurple
                     hover:bg-quibble-blurple hover:text-white transition-colors shrink-0">
        Invite
      </button>`

    const btn = row.querySelector('.invite-btn') as HTMLButtonElement
    btn.addEventListener('click', () => {
      const dmRoomKey = getDmRoomKeyForFriend(key)
      if (dmRoomKey) {
        send({ type: 'send-message', roomKey: dmRoomKey, channelId: 'general', text: dom.invitePanelLink.value })
        btn.textContent = '✓ Sent'
      } else {
        navigator.clipboard.writeText(dom.invitePanelLink.value).catch(() => {})
        btn.textContent = '✓ Copied'
      }
      btn.classList.add('opacity-50')
      btn.style.pointerEvents = 'none'
      btn.disabled = true
    })

    dom.invitePanelFriendList.appendChild(row)
    count++
  }

  if (count === 0) {
    const empty = document.createElement('p')
    empty.className = 'text-quibble-text-m text-sm px-2 py-3 text-center'
    empty.textContent = q ? 'No matching friends' : 'No friends yet'
    dom.invitePanelFriendList.appendChild(empty)
  }
}

function openInvitePanel () {
  if (!state.activeRoom) return
  const room = state.rooms.get(state.activeRoom)
  if (!room) return

  dom.invitePanelLink.value = room.link
  dom.invitePanelTitle.textContent = `to ${room.name}`
  dom.invitePanelSearch.value = ''
  renderInvitePanelFriends('')
  dom.roomInvitePanel.classList.remove('hidden')
  dom.invitePanelSearch.focus()
}

function closeInvitePanel () {
  dom.roomInvitePanel.classList.add('hidden')
  dom.invitePanelSearch.value = ''
}

dom.btnCloseInvitePanel.addEventListener('click', () => closeInvitePanel())

// close on backdrop click (click on overlay but not on inner card)
dom.roomInvitePanel.addEventListener('click', (e) => {
  if (e.target === dom.roomInvitePanel) closeInvitePanel()
})

dom.btnChannelInvite.addEventListener('click', () => {
  if (dom.roomInvitePanel.classList.contains('hidden')) {
    openInvitePanel()
  } else {
    closeInvitePanel()
  }
})

dom.invitePanelSearch.addEventListener('input', () => {
  renderInvitePanelFriends(dom.invitePanelSearch.value)
})

dom.btnCopyInvitePanel.addEventListener('click', async () => {
  await navigator.clipboard.writeText(dom.invitePanelLink.value)
  dom.btnCopyInvitePanel.textContent = 'Copied!'
  setTimeout(() => { dom.btnCopyInvitePanel.textContent = 'Copy' }, 1400)
})

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeInvitePanel()
})
