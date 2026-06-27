const CLIENT_SETTINGS_KEY = 'quibble-client-settings-v1'
const LEGACY_CLIENT_SETTINGS_KEY = 'quibble-client-settings-v0'
const PRESENCE_STATUSES = ['active', 'away']
let localDbResetPending = false

function loadClientSettings () {
  try {
    const raw = localStorage.getItem(CLIENT_SETTINGS_KEY) || localStorage.getItem(LEGACY_CLIENT_SETTINGS_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw)
    state.settings = {
      ...state.settings,
      cameraId: String(parsed.cameraId || ''),
      micId: String(parsed.micId || ''),
      cameraEnabled: parsed.cameraEnabled !== false,
      micEnabled: parsed.micEnabled !== false,
      presenceStatus: PRESENCE_STATUSES.includes(parsed.presenceStatus)
        ? parsed.presenceStatus
        : (parsed.presenceStatus === 'online' ? 'active' : 'away'),
      echoCancellation: parsed.echoCancellation !== undefined ? parsed.echoCancellation !== false : parsed.noiseCancellation !== false,
      noiseSuppression: parsed.noiseSuppression !== undefined ? parsed.noiseSuppression !== false : parsed.noiseCancellation !== false,
      autoGainControl: parsed.autoGainControl !== undefined ? parsed.autoGainControl !== false : true,
      enableHD: parsed.enableHD !== false,
      recordSelfInCall: parsed.recordSelfInCall !== false,
      callBitrateMode: (String(parsed.callBitrateMode || 'auto').toLowerCase() === 'auto' || Number(parsed.callBitrateMode) > 0)
        ? String(parsed.callBitrateMode || 'auto').toLowerCase()
        : 'auto',
      notificationTone: String(parsed.notificationTone || 'chime'),
      ringtone: String(parsed.ringtone || 'ring-bell'),
      stunPreset: String(parsed.stunPreset || 'cloudflare') === 'mozilla' ? 'cloudflare' : String(parsed.stunPreset || 'cloudflare'),
      customStunUrl: String(parsed.customStunUrl || ''),
      turnUrl: String(parsed.turnUrl || ''),
      turnUsername: String(parsed.turnUsername || ''),
      turnCredential: String(parsed.turnCredential || '')
    }
  } catch {}
}

function saveClientSettings () {
  try {
    localStorage.setItem(CLIENT_SETTINGS_KEY, JSON.stringify({
      cameraId: state.settings.cameraId,
      micId: state.settings.micId,
      cameraEnabled: state.settings.cameraEnabled !== false,
      micEnabled: state.settings.micEnabled !== false,
      presenceStatus: state.settings.presenceStatus || 'active',
      echoCancellation: state.settings.echoCancellation,
      noiseSuppression: state.settings.noiseSuppression,
      autoGainControl: state.settings.autoGainControl,
      enableHD: state.settings.enableHD !== false,
      recordSelfInCall: state.settings.recordSelfInCall !== false,
      callBitrateMode: String(state.settings.callBitrateMode || 'auto'),
      notificationTone: state.settings.notificationTone,
      ringtone: state.settings.ringtone,
      stunPreset: state.settings.stunPreset || 'cloudflare',
      customStunUrl: state.settings.customStunUrl || '',
      turnUrl: state.settings.turnUrl || '',
      turnUsername: state.settings.turnUsername || '',
      turnCredential: state.settings.turnCredential || ''
    }))
  } catch {}
}

function hideSeedBackupModal () {
  dom.seedBackupModal?.classList.add('hidden')
}

function showSeedBackupModal (payload: { seedPhrase?: string } | null | undefined) {
  const phrase = String(payload?.seedPhrase || '').trim()
  state.pendingSeedPhrase = phrase
  if (dom.seedPhraseText) dom.seedPhraseText.textContent = phrase
  dom.seedBackupModal?.classList.remove('hidden')
}

function setResetButtonBusy (busy: boolean) {
  if (!dom.btnResetLocalDB) return
  dom.btnResetLocalDB.disabled = busy
  dom.btnResetLocalDB.classList.toggle('opacity-60', busy)
  dom.btnResetLocalDB.classList.toggle('cursor-not-allowed', busy)
  dom.btnResetLocalDB.textContent = busy ? 'Deleting…' : 'Delete Local DB & Restart'
}

function handleLocalDbResetReady () {
  localDbResetPending = false
  setResetButtonBusy(false)

  try {
    localStorage.removeItem(CLIENT_SETTINGS_KEY)
  } catch {}

  closeUserSettings()
  dom.userStatusMenu?.classList.add('hidden')

  appAlert('Local DB was deleted. Quibble will close now. Relaunch the app to continue with Introduce yourself.', {
    title: 'Reset complete',
    confirmText: 'Close'
  }).finally(() => {
    setTimeout(() => {
      try { window.close() } catch {}
    }, 120)
  })
}

function downloadTextFile (fileName: string, content: string) {
  const blob = new Blob([String(content || '')], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = String(fileName || 'seed-phrase.txt')
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

function parseSeedPhraseInput (raw: unknown): string {
  const text = String(raw || '').trim()
  if (!text) return ''

  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed.seedPhrase === 'string') {
      return String(parsed.seedPhrase).trim()
    }
  } catch {}

  return text
}

loadClientSettings()
