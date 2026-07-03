function showApp () {
  dom.app.classList.remove('hidden')
}

function setConnectionGateProgress (progress: number) {
  const pct = Math.max(0, Math.min(100, Number(progress) || 0))
  dom.connectionGate?.style.setProperty('--connection-gate-progress', `${pct}`)
  if (dom.connectionGateProgressFill) {
    dom.connectionGateProgressFill.style.setProperty('--connection-gate-progress', `${pct}`)
  }
}

function showConnectionGateSpinner () {
  dom.connectionGate?.classList.remove('connection-gate--connected')
  dom.connectionGateProgressFill?.classList.remove('text-quibble-green')
  dom.connectionGateProgressFill?.classList.add('text-quibble-blurple')
  dom.connectionGateIconSpinner?.classList.remove('hidden')
  dom.connectionGateIconSuccess?.classList.add('hidden')
}

function showConnectionGateSuccess () {
  dom.connectionGate?.classList.add('connection-gate--connected')
  dom.connectionGateProgressFill?.classList.remove('text-quibble-blurple')
  dom.connectionGateProgressFill?.classList.add('text-quibble-green')
  dom.connectionGateIconSpinner?.classList.add('hidden')
  dom.connectionGateIconSuccess?.classList.remove('hidden')
}

function updateConnectionGate () {
  if (!dom.connectionGate) return

  const waitingForConnection = !state.boot.connected
  const waitingForIdentity = state.boot.connected && !state.boot.identityReady
  const waitingForDiscovery = state.boot.connected && state.boot.identityReady && !state.boot.roomDiscoveryReady
  const waitingForHistory = state.boot.connected && state.boot.identityReady && state.boot.roomDiscoveryReady && state.boot.pendingRoomHistory.size > 0
  const blocked = waitingForConnection || waitingForIdentity || waitingForDiscovery || waitingForHistory

  if (!blocked) {
    clearConnectionGateTickTimer()
    connectionGateConnectingStartedAt = 0

    if (!bootRefetchDone) {
      bootRefetchDone = true
      scheduleBootRefetch()
    }

    if (connectionGateWasBlocked && !dom.connectionGate.classList.contains('hidden')) {
      clearConnectionGateHideTimer()
      connectionGateWasBlocked = false
      if (dom.connectionGateTitle) dom.connectionGateTitle.textContent = 'Connected'
      if (dom.connectionGateDetail) dom.connectionGateDetail.textContent = 'DAT connection established'
      setConnectionGateProgress(100)
      showConnectionGateSuccess()
      connectionGateHideTimer = setTimeout(() => {
        dom.connectionGate?.classList.add('hidden')
      }, CONNECTION_GATE_SUCCESS_MS)
      return
    }

    connectionGateWasBlocked = false
    dom.connectionGate.classList.add('hidden')
    return
  }

  connectionGateWasBlocked = true
  clearConnectionGateHideTimer()
  dom.connectionGate.classList.remove('hidden')
  showConnectionGateSpinner()

  if (waitingForConnection) {
    beginConnectionGateAttemptTimer()
    ensureConnectionGateTicking()
    const elapsedSeconds = Math.max(0, Math.floor((Date.now() - connectionGateConnectingStartedAt) / 1000))
    const progress = Math.min(22 + (elapsedSeconds * 8), CONNECTION_GATE_MAX_CONNECTING_PROGRESS)
    dom.connectionGateTitle.textContent = 'Waiting for backend service…'
    dom.connectionGateDetail.textContent = `Trying websocket handshake and peer bootstrap (${elapsedSeconds}s)`
    setConnectionGateProgress(progress)
    return
  }

  clearConnectionGateTickTimer()

  if (waitingForIdentity) {
    dom.connectionGateTitle.textContent = 'Authenticating…'
    dom.connectionGateDetail.textContent = 'Loading your identity and room access'
    setConnectionGateProgress(96)
    return
  }

  if (waitingForDiscovery) {
    dom.connectionGateTitle.textContent = 'Discovering rooms…'
    dom.connectionGateDetail.textContent = 'Checking available DAT room feeds'
    setConnectionGateProgress(98)
    return
  }

  dom.connectionGateTitle.textContent = 'Syncing history…'
  const pending = state.boot.pendingRoomHistory.size
  dom.connectionGateDetail.textContent = `Downloading initial message pages for ${pending} room${pending === 1 ? '' : 's'}`
  setConnectionGateProgress(99)
}

function showSetupModal () {
  if (state.profile.setupDone) {
    dom.setupModal.classList.add('hidden')
    return
  }
  dom.setupModal.classList.remove('hidden')
  dom.app.classList.remove('hidden')
  hydrateSetupModal()
  validateSetup()
  dom.setupFullName.focus()
}

function hydrateSetupModal () {
  if (!dom.setupFullName || !dom.setupUsername) return
  if (!state.profile.username) state.profile.username = generateAnonUsername()
  if (!state.profile.fullName) state.profile.fullName = 'Anonymous'
  dom.setupFullName.value = state.profile.fullName || ''
  dom.setupUsername.value = state.profile.username || ''
  if (state.profile.avatar) {
    dom.avatarPreview.innerHTML = `<img src="${state.profile.avatar}" class="w-full h-full object-cover">`
  } else {
    dom.avatarPreview.textContent = (state.profile.fullName || state.profile.username || '?').charAt(0).toUpperCase()
  }
}

function validateSetup () {
  const fullName = dom.setupFullName.value.trim()
  const username = sanitizeUsername(dom.setupUsername.value)
  dom.setupSubmit.disabled = !(fullName && username)
}

dom.setupFullName.addEventListener('input', validateSetup)
dom.setupUsername.addEventListener('input', (e: Event) => {
  const target = e.target as HTMLInputElement | null
  const clean = sanitizeUsername(target?.value || '')
  if (target && target.value !== clean) target.value = clean
  validateSetup()
})

dom.setupFullName.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !dom.setupSubmit.disabled) {
    e.preventDefault()
    submitSetup()
  }
})

dom.setupUsername.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !dom.setupSubmit.disabled) {
    e.preventDefault()
    submitSetup()
  }
})

dom.avatarInput.addEventListener('change', async (e: Event) => {
  const target = e.target as HTMLInputElement | null
  const file = target?.files?.[0]
  if (!file) return
  state.profile.avatar = await fileToDataURL(file)
  dom.avatarPreview.innerHTML = `<img src="${state.profile.avatar}" class="w-full h-full object-cover">`
  if (dom.settingsAvatarPreview) {
    dom.settingsAvatarPreview.innerHTML = `<img src="${state.profile.avatar}" class="w-full h-full object-cover">`
  }

  // In post-setup settings flow, changing avatar should propagate immediately.
  const fullName = String(state.profile.fullName || '').trim()
  const username = sanitizeUsername(String(state.profile.username || '').trim())
  if (state.profile.setupDone && fullName && username) {
    send({ type: 'set-profile', fullName, username, avatar: state.profile.avatar ?? null })
  }

  updateUserPanel()
})

dom.setupSubmit.addEventListener('click', submitSetup)
dom.btnSeedBackupContinue?.addEventListener('click', hideSeedBackupModal)
dom.btnSeedBackupCopy?.addEventListener('click', async () => {
  const phrase = String(state.pendingSeedPhrase || '').trim()
  if (!phrase) return

  try {
    await navigator.clipboard.writeText(phrase)
    dom.btnSeedBackupCopy.textContent = 'Copied'
    setTimeout(() => {
      if (dom.btnSeedBackupCopy) dom.btnSeedBackupCopy.textContent = 'Copy Seed Phrase'
    }, 1200)
  } catch {
    await appAlert('Copy failed. You can still use Download Seed Phrase in Local Data settings.', {
      title: 'Clipboard unavailable'
    })
  }
})

function submitSetup () {
  const fullName = dom.setupFullName.value.trim()
  const username = sanitizeUsername(dom.setupUsername.value)
  if (!fullName || !username) return

  send({ type: 'set-profile', fullName, username, avatar: state.profile.avatar })
  state.profile.fullName = fullName
  state.profile.username = username
  state.profile.setupDone = true
  dom.setupModal.classList.add('hidden')
  hydrateSettingsModal()
  updateUserPanel()
}

function closeUsernameConflictModal () {
  dom.usernameConflictModal?.classList.add('hidden')
  if (dom.usernameConflictError) dom.usernameConflictError.textContent = ''
}

function openUsernameConflictModal (roomKey: string, baseUsername: string, suggestions: string[]) {
  if (!dom.usernameConflictModal || !dom.usernameConflictSuggestions) return
  const safeBase = sanitizeUsername(baseUsername) || 'anon'

  dom.usernameConflictText.textContent = `"${safeBase}" is already used in this server. Pick one of these 🙂`
  dom.usernameConflictSuggestions.innerHTML = ''
  dom.usernameConflictCustomInput.value = ''
  dom.usernameConflictError.textContent = ''

  for (const candidate of suggestions.slice(0, 3)) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'rounded-md px-3 py-2 text-left text-sm bg-quibble-serverbar hover:bg-quibble-hover'
    btn.textContent = candidate
    btn.addEventListener('click', () => applyUsernameConflictChoice(roomKey, candidate))
    dom.usernameConflictSuggestions.appendChild(btn)
  }

  dom.usernameConflictModal.classList.remove('hidden')
}

function applyUsernameConflictChoice (roomKey: string, candidate: string) {
  const clean = sanitizeUsername(candidate)
  if (!clean) return
  const conflict = state.usernameConflictByRoom.get(roomKey)
  const taken = new Set(conflict?.taken || [])
  if (taken.has(clean)) {
    dom.usernameConflictError.textContent = 'That username is already taken in this room.'
    return
  }

  const fullName = state.profile.fullName || 'Anonymous'
  state.profile.username = clean
  send({ type: 'set-profile', fullName, username: clean, avatar: state.profile.avatar })
  hydrateSetupModal()
  hydrateSettingsModal()
  updateUserPanel()
  state.usernameConflictByRoom.delete(roomKey)
  closeUsernameConflictModal()
}

dom.btnUsernameConflictApply?.addEventListener('click', () => {
  if (!state.activeRoom) return
  applyUsernameConflictChoice(state.activeRoom, dom.usernameConflictCustomInput?.value || '')
})
