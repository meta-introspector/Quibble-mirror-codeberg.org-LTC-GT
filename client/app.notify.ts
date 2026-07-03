// Desktop notifications + unread badge.
// In the Tauri app, window.__TAURI__ bridges to native notifications and the
// dock/taskbar badge; in a plain browser we fall back to the web Notification
// API and a "(n) Quibble" title. Mute filtering happens at the call sites.

let unreadBadgeCount = 0
const baseDocumentTitle = document.title || 'Quibble'

function updateAppBadge () {
  document.title = unreadBadgeCount > 0 ? `(${unreadBadgeCount}) ${baseDocumentTitle}` : baseDocumentTitle
  try {
    // ponytail: dock badge is macOS/Linux only; on Windows the title count covers the taskbar
    const win = (window as any).__TAURI__?.window?.getCurrentWindow?.()
    win?.setBadgeCount(unreadBadgeCount > 0 ? unreadBadgeCount : undefined)?.catch(() => {})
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
