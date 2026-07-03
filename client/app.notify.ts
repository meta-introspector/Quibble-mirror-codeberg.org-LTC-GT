// Desktop notifications + unread badge.
// In the Tauri app, window.__TAURI__ bridges to native notifications and the
// dock/taskbar badge; in a plain browser we fall back to the web Notification
// API and a "(n) Quibble" title. Mute filtering happens at the call sites.

let unreadBadgeCount = 0
const baseDocumentTitle = document.title || 'Quibble'

/** Windows taskbar overlay: red bubble with the unread count, drawn on a canvas. */
async function updateWindowsOverlayBadge (win: any, count: number) {
  const ImageCls = (window as any).__TAURI__?.image?.Image
  if (!ImageCls) return
  if (count <= 0) { await win.setOverlayIcon(); return }
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 32
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.fillStyle = '#f23f43'
  ctx.beginPath()
  ctx.arc(16, 16, 16, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#fff'
  ctx.font = 'bold 20px sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(count > 9 ? '9+' : String(count), 16, 17)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) return
  const icon = await ImageCls.fromBytes(new Uint8Array(await blob.arrayBuffer()))
  await win.setOverlayIcon(icon)
}

function updateAppBadge () {
  document.title = unreadBadgeCount > 0 ? `(${unreadBadgeCount}) ${baseDocumentTitle}` : baseDocumentTitle
  try {
    const win = (window as any).__TAURI__?.window?.getCurrentWindow?.()
    if (!win) return
    if (navigator.userAgent.includes('Windows')) {
      updateWindowsOverlayBadge(win, unreadBadgeCount).catch(() => {})
    } else {
      // macOS dock badge; Linux needs a Unity-compatible launcher (no-ops elsewhere)
      win.setBadgeCount(unreadBadgeCount > 0 ? unreadBadgeCount : undefined)?.catch(() => {})
    }
  } catch {}
}

function clearAppBadge () {
  if (unreadBadgeCount === 0) return
  unreadBadgeCount = 0
  updateAppBadge()
}

async function notifyDesktop (title: string, body: string, roomKey?: string) {
  try {
    const tauriNotification = (window as any).__TAURI__?.notification
    if (tauriNotification) {
      let granted = await tauriNotification.isPermissionGranted()
      if (!granted) granted = (await tauriNotification.requestPermission()) === 'granted'
      if (granted) tauriNotification.sendNotification({ title, body })
      return
    }
    if (typeof Notification === 'undefined') return
    if (Notification.permission === 'default') await Notification.requestPermission()
    if (Notification.permission !== 'granted') return
    const n = new Notification(title, { body, icon: 'mascot_icon.webp' })
    n.onclick = () => {
      window.focus()
      if (roomKey && state.rooms.has(roomKey)) selectRoom(roomKey)
      n.close()
    }
  } catch {}
}

/** Notify about an incoming message when the app is hidden or unfocused. */
function notifyMessage (roomKey: string, msg: any) {
  if (!document.hidden && document.hasFocus()) return
  unreadBadgeCount++
  updateAppBadge()
  const room = state.rooms.get(roomKey)
  const sender = String(msg?.senderName || 'Someone')
  const where = room?.type === 'dm' ? '' : ` — ${room?.name || 'Quibble'}`
  const body = msg?.type === 'file' ? '📎 Sent a file' : String(msg?.text || '').slice(0, 140)
  notifyDesktop(`${sender}${where}`, body, roomKey)
}

window.addEventListener('focus', clearAppBadge)
document.addEventListener('visibilitychange', () => { if (!document.hidden) clearAppBadge() })
