type AppDialogMode = 'alert' | 'confirm' | 'prompt'
type AppDialogRequest = {
  mode: AppDialogMode
  title?: string
  message: string
  confirmText?: string
  cancelText?: string
  placeholder?: string
  defaultValue?: string
  resolve: (value?: string | boolean | null) => void
}

const appDialogQueue: AppDialogRequest[] = []
let activeAppDialog: AppDialogRequest | null = null

function initAppDialogs () {
  if (!dom.appDialogModal || !dom.appDialogConfirm || !dom.appDialogCancel) return

  dom.appDialogConfirm.addEventListener('click', () => resolveActiveAppDialog(true))
  dom.appDialogCancel.addEventListener('click', () => resolveActiveAppDialog(false))
  dom.appDialogModal.addEventListener('click', (event: MouseEvent) => {
    if (event.target !== dom.appDialogModal) return
    if (activeAppDialog?.mode === 'alert') resolveActiveAppDialog(true)
    else resolveActiveAppDialog(false)
  })

  document.addEventListener('keydown', (event: KeyboardEvent) => {
    if (!activeAppDialog || event.key !== 'Escape') return
    event.preventDefault()
    if (activeAppDialog.mode === 'alert') resolveActiveAppDialog(true)
    else resolveActiveAppDialog(false)
  })

  dom.appDialogInput?.addEventListener('keydown', (event: KeyboardEvent) => {
    if (!activeAppDialog) return
    if (event.key === 'Enter') {
      event.preventDefault()
      resolveActiveAppDialog(true)
    }
  })
}

function queueAppDialog (options: Omit<AppDialogRequest, 'resolve'>): Promise<string | boolean | null | void> {
  return new Promise((resolve: (value?: string | boolean | null) => void) => {
    appDialogQueue.push({ ...options, resolve })
    pumpAppDialogQueue()
  })
}

function pumpAppDialogQueue () {
  if (activeAppDialog || appDialogQueue.length === 0 || !dom.appDialogModal) return
  const nextDialog = appDialogQueue.shift()
  if (!nextDialog) return
  activeAppDialog = nextDialog

  const title = String(activeAppDialog.title || 'Quibble')
  const message = String(activeAppDialog.message || '')
  const mode = activeAppDialog.mode || 'alert'
  const showInput = mode === 'prompt'
  const showCancel = mode !== 'alert'

  if (dom.appDialogTitle) dom.appDialogTitle.textContent = title
  if (dom.appDialogMessage) dom.appDialogMessage.textContent = message
  dom.appDialogInputWrap?.classList.toggle('hidden', !showInput)

  if (dom.appDialogInput) {
    dom.appDialogInput.value = showInput ? String(activeAppDialog.defaultValue || '') : ''
    dom.appDialogInput.placeholder = String(activeAppDialog.placeholder || '')
  }

  dom.appDialogCancel?.classList.toggle('hidden', !showCancel)
  if (dom.appDialogCancel) dom.appDialogCancel.textContent = String(activeAppDialog.cancelText || 'Cancel')
  if (dom.appDialogConfirm) dom.appDialogConfirm.textContent = String(activeAppDialog.confirmText || 'OK')

  dom.appDialogModal.classList.remove('hidden')
  dom.appDialogModal.classList.add('flex')

  requestAnimationFrame(() => {
    if (!activeAppDialog) return
    if (showInput && dom.appDialogInput) {
      dom.appDialogInput.focus()
      dom.appDialogInput.select()
      return
    }
    dom.appDialogConfirm?.focus()
  })
}

function resolveActiveAppDialog (confirmed: boolean) {
  if (!activeAppDialog) return
  const current = activeAppDialog
  activeAppDialog = null

  if (dom.appDialogModal) {
    dom.appDialogModal.classList.add('hidden')
    dom.appDialogModal.classList.remove('flex')
  }

  if (current.mode === 'confirm') {
    current.resolve(Boolean(confirmed))
  } else if (current.mode === 'prompt') {
    if (!confirmed) current.resolve(null)
    else current.resolve(String(dom.appDialogInput?.value || ''))
  } else {
    current.resolve()
  }

  pumpAppDialogQueue()
}

function appAlert (message: string, options: DialogOptions = {}) {
  return queueAppDialog({
    mode: 'alert',
    title: options.title || 'Quibble',
    message,
    confirmText: options.confirmText || 'OK'
  })
}

function appConfirm (message: string, options: DialogOptions = {}) {
  return queueAppDialog({
    mode: 'confirm',
    title: options.title || 'Quibble',
    message,
    confirmText: options.confirmText || 'OK',
    cancelText: options.cancelText || 'Cancel'
  })
}

function appPrompt (message: string, options: DialogOptions = {}) {
  return queueAppDialog({
    mode: 'prompt',
    title: options.title || 'Quibble',
    message,
    defaultValue: options.defaultValue || '',
    placeholder: options.placeholder || '',
    confirmText: options.confirmText || 'OK',
    cancelText: options.cancelText || 'Cancel'
  })
}

initAppDialogs()
