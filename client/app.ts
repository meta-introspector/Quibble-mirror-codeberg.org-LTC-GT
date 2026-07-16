const APP_PARTS = [
  "app.bootstrap.core.js",
  "app.bootstrap.dialogs.js",
  "app.bootstrap.settings.js",
  "app.bootstrap.audio.js",
  "app.bootstrap.connection.js",
  "app.bootstrap.connection.ui.js",
  "app.bootstrap.ui.js",
  "app.invite-panel.js",
  "app.chat.rooms.js",
  "app.chat.rooms-messages.js",
  "app.chat.composer.js",
  "app.chat.threads.js",
  "app.chat.media.js",
  "app.chat.admin-channels.js",
  "app.chat.channels-calls.js",
  "app.calls.peerjs-adapter.js",
  "app.calls.dm-stage.js",
  "app.calls.voice-stage.js",
  "app.calls.calling.js",
  "app.calls.calling.ui.js",
  "app.calls.presence-members.js",
  "app.calls.presence-members.ui.js",
  "app.friends.js",
  "app.calls.home-utils.js",
  "ui.desktop.js",
  "ui.mobile.js",
];

async function loadScriptSequentially (src: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = src
    script.onload = () => resolve()
    script.onerror = () => reject(new Error(`Failed to load ${src}`))
    document.head.appendChild(script)
  })
}

async function loadAppParts () {
  for (const src of APP_PARTS) {
    await loadScriptSequentially(src)
  }
}

loadAppParts().catch((err) => {
  console.error(err)
})
