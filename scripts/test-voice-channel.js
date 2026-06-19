/**
 * E2E test: Voice Channel — room creation, member join, presence, WebRTC, camera toggle.
 *
 * 1. Setup & Onboarding
 *    Spins up a local DHT testnet, two dev servers, two Chrome profiles, onboards Alice & Bob.
 *
 * 2. Room & Membership Sharing
 *    Alice creates "Test Server". Alice reads the invite link from state.
 *    Bob pastes it into #joinLinkInput and clicks #btnJoinRoom.
 *    Both navigate to the room via selectRoom().
 *
 * 3. Joining the Voice Channel
 *    Alice clicks the .voice-join button on the "General" voice channel.
 *    Verifies Alice is shown in the voice channel participant list on Alice's side.
 *    Verifies Bob's sidebar shows Alice inside the voice channel (presence update via Autobase).
 *    Bob clicks .voice-join.
 *    Both verify they see each other in the participant list.
 *
 * 4. Connection & Mid-Call Camera Toggle
 *    Waits for WebRTC PeerConnection to reach "connected" via state.callParticipants.
 *    Both click .voice-select to open the full voice stage with participant tiles.
 *    Verifies activeCall.scope === "voice" and local track is audio-only (isDummy=true).
 *    Bob toggles camera on → Bob's [data-voice-video-view] tile becomes visible.
 *    Alice verifies Bob's tile has video → [data-voice-peer=<bobId>] video view not hidden.
 *    Alice toggles camera on → Alice's local tile becomes visible.
 *    Bob verifies Alice's tile has video.
 *    Alice clicks #btnEndCall to leave → Alice cleaned up, Bob still in channel (voice leave is individual).
 *    Bob clicks #btnEndCall → full cleanup verified on both sides.
 *
 * Run: node scripts/test-voice-channel.js
 * Exit codes: 0 = PASS, 1 = FAIL
 */

import { spawn, execSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import CDP from 'chrome-remote-interface'

// ── Logging ───────────────────────────────────────────────────────────────────

let stepCount = 0
const log  = (msg) => process.stdout.write(`[${new Date().toISOString().slice(11,23)}] ${msg}\n`)
const step = (msg) => { stepCount++; log(`\n── Step ${stepCount}: ${msg} ──`) }
const info = (msg) => log(`   ${msg}`)
const dump = (label, obj) => {
  const lines = JSON.stringify(obj, null, 2).split('\n').map(l => `      ${l}`).join('\n')
  log(`   [DUMP] ${label}:\n${lines}`)
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function findChrome () {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  if (process.platform === 'darwin') return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  for (const name of ['google-chrome-stable', 'google-chrome', 'chromium-browser', 'chromium']) {
    try { return execSync(`which ${name}`, { encoding: 'utf8' }).trim() } catch {}
  }
  return null
}

const wait = (ms) => new Promise(r => setTimeout(r, ms))

async function evaluate (cdp, expression) {
  const res = await cdp.Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true })
  if (res.exceptionDetails) {
    const desc = res.exceptionDetails?.exception?.description || res.exceptionDetails.text
    throw new Error(`CDP evaluate: ${desc}`)
  }
  return res.result?.value
}

async function pollUntil (fn, { timeoutMs = 20000, intervalMs = 600, label = '' } = {}) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    try { last = await fn(); if (last) return last } catch (e) { info(`  poll err (${label}): ${e.message}`) }
    await wait(intervalMs)
  }
  throw new Error(`Timeout (${timeoutMs}ms) — ${label}. Last: ${JSON.stringify(last)}`)
}

// ── State helpers ─────────────────────────────────────────────────────────────

async function dumpCallState (cdp, who) {
  const s = await evaluate(cdp, `
    (() => {
      const participants = {}
      for (const [id, p] of (state.callParticipants || new Map())) {
        const vts = p.stream?.getVideoTracks() || []
        const ats = p.stream?.getAudioTracks() || []
        participants[id.slice(0, 12)] = {
          peerConnection: p.peerConnection?.connectionState ?? null,
          iceState: p.peerConnection?.iceConnectionState ?? null,
          cameraActive: p.cameraActive,
          stream: p.stream ? {
            audio: ats.map(t => ({ readyState: t.readyState, enabled: t.enabled })),
            video: vts.map(t => ({ readyState: t.readyState, enabled: t.enabled }))
          } : null
        }
      }
      const lvts = state.localCallStream?.getVideoTracks() || []
      return {
        activeCall: state.activeCall ? { scope: state.activeCall.scope, mode: state.activeCall.mode, channelId: state.activeCall.channelId } : null,
        localMedia: state.localMedia,
        localStream: state.localCallStream ? { video: lvts.map(t => ({ readyState: t.readyState, enabled: t.enabled, isDummy: Boolean(t.isDummy) })) } : null,
        callParticipantsCount: (state.callParticipants || new Map()).size,
        callParticipants: participants
      }
    })()
  `)
  dump(who, s)
  return s
}

async function localTrackStatus (cdp) {
  return evaluate(cdp, `
    (() => {
      const stream = state.localCallStream
      if (!stream) return { hasStream: false, hasTrack: false }
      const vt = stream.getVideoTracks()[0]
      if (!vt) return { hasStream: true, hasTrack: false }
      return { hasStream: true, hasTrack: true, isDummy: Boolean(vt.isDummy), enabled: vt.enabled, readyState: vt.readyState }
    })()
  `)
}

async function waitForWebRtcConnect (cdpA, cdpB, label) {
  let aliceOk = false, bobOk = false
  await pollUntil(async () => {
    const a = await evaluate(cdpA, `[...(state.callParticipants?.values()||[])][0]?.peerConnection?.connectionState`)
    const b = await evaluate(cdpB, `[...(state.callParticipants?.values()||[])][0]?.peerConnection?.connectionState`)
    info(`  ${label} — Alice: ${a ?? 'none'}  Bob: ${b ?? 'none'}`)
    aliceOk = a === 'connected'
    bobOk   = b === 'connected'
    return aliceOk && bobOk
  }, { timeoutMs: 30000, intervalMs: 1500, label })
  return { aliceConnected: aliceOk, bobConnected: bobOk }
}

async function waitForCallEnd (cdpA, cdpB) {
  await pollUntil(async () => {
    const a = await evaluate(cdpA, `state.activeCall === null`)
    const b = await evaluate(cdpB, `state.activeCall === null`)
    info(`  Alice ended: ${a}  Bob ended: ${b}`)
    return a && b
  }, { timeoutMs: 12000, intervalMs: 600, label: 'activeCall null on both' })
}

/** Check if a voice tile's video view is visible (not .hidden). */
async function voiceTileVideoVisible (cdp, peerId) {
  return evaluate(cdp, `
    (() => {
      const id = ${JSON.stringify(peerId)}
      const tile = document.querySelector('[data-voice-peer="' + CSS.escape(id) + '"]')
      if (!tile) return { tileExists: false, videoVisible: false }
      const videoView = tile.querySelector('[data-voice-video-view]')
      const avatarView = tile.querySelector('[data-voice-avatar-view]')
      return {
        tileExists: true,
        videoVisible: videoView ? !videoView.classList.contains('hidden') : false,
        avatarVisible: avatarView ? !avatarView.classList.contains('hidden') : false
      }
    })()
  `)
}

// ── Main ──────────────────────────────────────────────────────────────────────

const CHROME_PATH = findChrome()
const checks = []
const check  = (name, pass) => checks.push({ name, pass })

async function run () {
  log('═══════════════════════════════════════════════════════════')
  log(' Quibble — Voice Channel E2E Test')
  log('═══════════════════════════════════════════════════════════')

  // ── Cleanup ─────────────────────────────────────────────────────────────────
  step('Cleanup')
  try {
    const pids = execSync('lsof -t -i :3003 -i :3004 -i :9222 -i :9223', { encoding: 'utf8' }).trim().split('\n').filter(Boolean)
    for (const pid of pids) { try { process.kill(Number(pid), 'SIGKILL') } catch {} }
  } catch {}
  for (const p of ['remote-debugging-port=9222','remote-debugging-port=9223','dev-dual','dist/server/server.js']) {
    try { execSync(`pkill -9 -f "${p}"`, { stdio: 'ignore' }) } catch {}
  }
  await wait(800)
  const devDir = path.resolve('.quibble-dev')
  if (fs.existsSync(devDir)) { fs.rmSync(devDir, { recursive: true, force: true }); info('Removed .quibble-dev') }

  // ── DHT testnet ─────────────────────────────────────────────────────────────
  step('Local DHT testnet')
  let testnet = null
  try {
    const { default: createTestnet } = await import('hyperdht/testnet.js')
    testnet = await createTestnet(3)
    process.env.QUIBBLE_DHT_BOOTSTRAP = JSON.stringify(testnet.bootstrap)
    info(`Bootstrap: ${JSON.stringify(testnet.bootstrap)}`)
  } catch (err) { info(`WARNING: DHT unavailable (${err.message}) — using public DHT`) }

  const cleanup = async (devServer) => {
    log('\nShutting down…')
    try { devServer?.kill('SIGKILL') } catch {}
    for (const p of ['remote-debugging-port=9222','remote-debugging-port=9223','dev-dual','dist/server/server.js']) {
      try { execSync(`pkill -9 -f "${p}"`, { stdio: 'ignore' }) } catch {}
    }
    try { await testnet?.destroy() } catch {}
  }

  // ── Servers ──────────────────────────────────────────────────────────────────
  step('Dev:dual servers (3003 & 3004)')
  const devServer = spawn('pnpm', ['run', 'dev:dual'], { stdio: 'pipe' })
  process.on('SIGINT',  async () => { await cleanup(devServer); process.exit(1) })
  process.on('SIGTERM', async () => { await cleanup(devServer); process.exit(1) })
  let serverAReady = false, serverBReady = false
  devServer.stdout.on('data', d => {
    const t = d.toString()
    if (t.includes('3003')) serverAReady = true
    if (t.includes('3004')) serverBReady = true
    process.stdout.write(`  [server] ${t}`)
  })
  devServer.stderr.on('data', d => process.stderr.write(`  [server err] ${d}`))
  await pollUntil(() => serverAReady && serverBReady, { timeoutMs: 30000, intervalMs: 1000, label: 'servers ready' })
  info('Both servers ready')

  // ── Chrome ───────────────────────────────────────────────────────────────────
  step('Chrome (Alice=9222, Bob=9223)')
  if (!CHROME_PATH || !fs.existsSync(CHROME_PATH)) {
    log('FAIL: Chrome not found. Set CHROME_PATH.'); await cleanup(devServer); process.exit(1)
  }
  const tmpA = path.join(os.tmpdir(), `quibble-vc-a-${Date.now()}`)
  const tmpB = path.join(os.tmpdir(), `quibble-vc-b-${Date.now()}`)
  fs.mkdirSync(tmpA, { recursive: true }); fs.mkdirSync(tmpB, { recursive: true })
  const isCI = process.env.CI === 'true'
  const flags = [
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required', '--no-first-run', '--no-default-browser-check',
    '--window-size=1024,768', ...(isCI ? ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage'] : [])
  ]
  spawn(CHROME_PATH, [`--user-data-dir=${tmpA}`, '--remote-debugging-port=9222', '--window-position=0,0',    ...flags, 'http://127.0.0.1:3003'], { detached: true, stdio: 'ignore' }).unref()
  spawn(CHROME_PATH, [`--user-data-dir=${tmpB}`, '--remote-debugging-port=9223', '--window-position=1040,0', ...flags, 'http://127.0.0.1:3004'], { detached: true, stdio: 'ignore' }).unref()
  await wait(4000)

  // ── CDP ──────────────────────────────────────────────────────────────────────
  step('CDP connection')
  let cdpA, cdpB
  try { cdpA = await CDP({ port: 9222 }); cdpB = await CDP({ port: 9223 }) }
  catch (err) { log(`FAIL: CDP — ${err.message}`); await cleanup(devServer); process.exit(1) }
  await Promise.all([cdpA.Runtime.enable(), cdpA.Page.enable(), cdpB.Runtime.enable(), cdpB.Page.enable()])
  cdpA.Runtime.consoleAPICalled(({ args }) => { const t = args.map(a => a.value ?? a.description ?? '').join(' '); if (t.trim()) info(`[Alice] ${t}`) })
  cdpB.Runtime.consoleAPICalled(({ args }) => { const t = args.map(a => a.value ?? a.description ?? '').join(' '); if (t.trim()) info(`[Bob] ${t}`) })
  info('CDP connected')

  // ── Onboarding ───────────────────────────────────────────────────────────────
  step('Onboarding Alice and Bob')
  const onboard = (name, u) => `
    (() => {
      const n=document.querySelector('#setupFullName'), u=document.querySelector('#setupUsername'), s=document.querySelector('#setupSubmit')
      if (!n||!u||!s) return 'modal-missing'
      n.value='${name}'; u.value='${u}'
      n.dispatchEvent(new Event('input',{bubbles:true})); u.dispatchEvent(new Event('input',{bubbles:true})); s.click()
      return 'ok'
    })()`
  info(`Alice: ${await evaluate(cdpA, onboard('Alice', 'alice'))}`)
  info(`Bob:   ${await evaluate(cdpB, onboard('Bob',   'bob'))}`)
  await wait(1500)
  await evaluate(cdpA, `document.querySelector('#btnSeedBackupContinue')?.click()`)
  await evaluate(cdpB, `document.querySelector('#btnSeedBackupContinue')?.click()`)
  await wait(1500)
  await evaluate(cdpA, `window.buildClientRtcConfig = () => ({ iceServers: [] })`)
  await evaluate(cdpB, `window.buildClientRtcConfig = () => ({ iceServers: [] })`)
  info('ICE overridden to loopback')
  const aliceKey = await evaluate(cdpA, 'state.identity?.publicKey')
  const bobKey   = await evaluate(cdpB, 'state.identity?.publicKey')
  info(`Alice: ${aliceKey?.slice(0,16)}…   Bob: ${bobKey?.slice(0,16)}…`)

  // ════════════════════════════════════════════════════════════════════════════
  // PHASE 1 — Room creation
  // ════════════════════════════════════════════════════════════════════════════

  log('\n╔══════════════════════════════════════════════════╗')
  log('║  PHASE 1 — Room & Membership                    ║')
  log('╚══════════════════════════════════════════════════╝')

  step('Alice creates "Test Server"')
  // Open room modal
  const addRoomBtn = await evaluate(cdpA, `Boolean(document.querySelector('#btnAddRoom'))`)
  info(`#btnAddRoom exists: ${addRoomBtn}`)
  await evaluate(cdpA, `document.querySelector('#btnAddRoom').click()`)
  await wait(400)

  // Switch to create step
  await evaluate(cdpA, `document.querySelector('#btnCreateRoom')?.click()`)
  await wait(300)

  // Fill room name
  await evaluate(cdpA, `
    const input = document.querySelector('#createRoomNameInput')
    input.value = 'Test Server'
    input.dispatchEvent(new Event('input', { bubbles: true }))
  `)
  await wait(200)

  // Submit
  const continueEnabled = await evaluate(cdpA, `!document.querySelector('#btnCreateRoomContinue')?.disabled`)
  info(`#btnCreateRoomContinue enabled: ${continueEnabled}`)
  await evaluate(cdpA, `document.querySelector('#btnCreateRoomContinue')?.click()`)

  // Wait for room to appear in state
  const roomKey = await pollUntil(async () => {
    return evaluate(cdpA, `
      (() => {
        for (const [k, r] of state.rooms) {
          if (r.name === 'Test Server') return k
        }
        return null
      })()
    `)
  }, { timeoutMs: 15000, label: 'Test Server room in state' })
  info(`Room key: ${roomKey?.slice(0,16)}…`)

  // Select the room on Alice's side so channels are visible
  await evaluate(cdpA, `selectRoom('${roomKey}')`)
  await wait(800)

  // ── Get invite link from room state (more reliable than clicking through UI) ─
  step('Alice reads invite link from room state')
  const inviteLink = await evaluate(cdpA, `state.rooms.get('${roomKey}')?.link`)
  info(`Invite link: ${inviteLink?.slice(0, 60)}…`)
  check('Alice created room (link exists)', Boolean(inviteLink))

  // ── Bob joins via invite link ──────────────────────────────────────────────
  step('Bob pastes invite link and joins the room')
  await evaluate(cdpB, `
    const input = document.querySelector('#joinLinkInput')
    input.value = '${inviteLink}'
    input.dispatchEvent(new Event('input', { bubbles: true }))
  `)
  await wait(400)
  const joinBtnEnabled = await evaluate(cdpB, `!document.querySelector('#btnJoinRoom')?.disabled`)
  info(`#btnJoinRoom enabled: ${joinBtnEnabled}`)
  await evaluate(cdpB, `document.querySelector('#btnJoinRoom').click()`)

  // Wait for Bob's room to appear
  await pollUntil(async () => {
    return evaluate(cdpB, `state.rooms.has('${roomKey}')`)
  }, { timeoutMs: 30000, label: 'Bob has room in state' })
  info('Bob joined the room')

  // Both navigate to the room
  await evaluate(cdpA, `selectRoom('${roomKey}')`)
  await evaluate(cdpB, `selectRoom('${roomKey}')`)

  // Wait for both to have writable access
  await pollUntil(async () => evaluate(cdpA, `state.rooms.get('${roomKey}')?.writable`), { timeoutMs: 30000, label: 'Alice room writable' })
  await pollUntil(async () => evaluate(cdpB, `state.rooms.get('${roomKey}')?.writable`), { timeoutMs: 30000, label: 'Bob room writable' })
  info('Room writable on both sides')
  check('Bob joined room (writable)', true)

  // ════════════════════════════════════════════════════════════════════════════
  // PHASE 2 — Voice Channel Join & Presence
  // ════════════════════════════════════════════════════════════════════════════

  log('\n╔══════════════════════════════════════════════════╗')
  log('║  PHASE 2 — Voice Channel Join & Presence        ║')
  log('╚══════════════════════════════════════════════════╝')

  step('Alice clicks Join on the General voice channel')
  await evaluate(cdpA, `state.settings.cameraEnabled = false`)
  await evaluate(cdpB, `state.settings.cameraEnabled = false`)

  const voiceJoinExists = await evaluate(cdpA, `Boolean(document.querySelector('.voice-join'))`)
  info(`Alice .voice-join button exists: ${voiceJoinExists}`)
  await evaluate(cdpA, `document.querySelector('.voice-join').click()`)
  await wait(600)

  const aliceCallState = await dumpCallState(cdpA, 'Alice (after join)')
  const aliceJoinedVoice = aliceCallState?.activeCall?.scope === 'voice'
  info(`Alice activeCall.scope === 'voice': ${aliceJoinedVoice}`)
  check('Alice activeCall.scope === "voice" after joining', aliceJoinedVoice)

  // ── Verify Alice appears in Alice's own sidebar participant list ────────────
  step('Verify Alice listed in voice channel sidebar on Alice side')
  // Use data-peer selector (reliable) — the id uses the display name which varies by profile format
  await pollUntil(async () => {
    return evaluate(cdpA, `Boolean(document.querySelector('.voice-participant-name[data-peer="${aliceKey}"]'))`)
  }, { timeoutMs: 8000, label: 'Alice participant row on Alice side' })
  const aliceSelfRow = await evaluate(cdpA, `document.querySelector('.voice-participant-name[data-peer="${aliceKey}"]')?.textContent?.trim()`)
  info(`Alice self row text: "${aliceSelfRow}"`)
  check('Alice appears in her own voice channel sidebar', Boolean(aliceSelfRow))

  // ── Verify Alice appears in Bob's sidebar ─────────────────────────────────
  step('Verify Alice listed in Bob\'s voice channel sidebar (presence via Autobase)')
  await pollUntil(async () => {
    return evaluate(cdpB, `Boolean(document.querySelector('.voice-participant-name[data-peer="${aliceKey}"]'))`)
  }, { timeoutMs: 20000, label: 'Alice participant shown on Bob side' })
  const aliceRowOnBob = await evaluate(cdpB, `document.querySelector('.voice-participant-name[data-peer="${aliceKey}"]')?.textContent?.trim()`)
  info(`Alice row on Bob's sidebar: "${aliceRowOnBob}"`)
  check('Alice visible in Bob\'s voice channel sidebar (Autobase presence)', Boolean(aliceRowOnBob))

  // ── Bob joins ─────────────────────────────────────────────────────────────
  step('Bob clicks Join on the General voice channel')
  const bobVoiceJoinExists = await evaluate(cdpB, `Boolean(document.querySelector('.voice-join'))`)
  info(`Bob .voice-join button exists: ${bobVoiceJoinExists}`)
  await evaluate(cdpB, `document.querySelector('.voice-join').click()`)
  await wait(600)

  const bobCallState = await dumpCallState(cdpB, 'Bob (after join)')
  check('Bob activeCall.scope === "voice" after joining', bobCallState?.activeCall?.scope === 'voice')

  // ── Verify both in sidebar after Bob joins ────────────────────────────────
  step('Verify both Alice and Bob listed in voice channel sidebar')

  // Alice's sidebar should show Bob
  await pollUntil(async () => {
    return evaluate(cdpA, `Boolean(document.querySelector('.voice-participant-name[data-peer="${bobKey}"]'))`)
  }, { timeoutMs: 20000, label: 'Bob in Alice\'s sidebar' })
  const bobRowOnAlice = await evaluate(cdpA, `document.querySelector('.voice-participant-name[data-peer="${bobKey}"]')?.textContent?.trim()`)
  info(`Bob row on Alice's sidebar: "${bobRowOnAlice}"`)

  // Bob's sidebar should show Alice
  const aliceStillOnBob = await evaluate(cdpB, `document.querySelector('.voice-participant-name[data-peer="${aliceKey}"]')?.textContent?.trim()`)
  info(`Alice row on Bob's sidebar: "${aliceStillOnBob}"`)

  check('Alice visible in Bob\'s sidebar after Bob joins',  Boolean(aliceStillOnBob))
  check('Bob visible in Alice\'s sidebar after Bob joins',   Boolean(bobRowOnAlice))

  // ════════════════════════════════════════════════════════════════════════════
  // PHASE 3 — WebRTC Connection & Voice Stage
  // ════════════════════════════════════════════════════════════════════════════

  log('\n╔══════════════════════════════════════════════════╗')
  log('║  PHASE 3 — WebRTC & Camera Toggle               ║')
  log('╚══════════════════════════════════════════════════╝')

  step('Waiting for WebRTC PeerConnection to connect')
  const conn = await waitForWebRtcConnect(cdpA, cdpB, 'voice channel WebRTC')
  check('Alice WebRTC connected (callParticipants)', conn.aliceConnected)
  check('Bob WebRTC connected (callParticipants)',   conn.bobConnected)

  step('Full state dump — post WebRTC connect')
  const postConnAlice = await dumpCallState(cdpA, 'Alice (connected)')
  const postConnBob   = await dumpCallState(cdpB, 'Bob (connected)')

  // ── Open voice stage on both sides ────────────────────────────────────────
  step('Both open the voice stage by clicking .voice-select')
  await evaluate(cdpA, `document.querySelector('.voice-select')?.click()`)
  await wait(400)
  await evaluate(cdpB, `document.querySelector('.voice-select')?.click()`)
  await wait(400)

  // Verify stage is visible and tiles rendered
  const aliceStageTiles = await evaluate(cdpA, `document.querySelectorAll('[data-voice-peer]').length`)
  const bobStageTiles   = await evaluate(cdpB, `document.querySelectorAll('[data-voice-peer]').length`)
  info(`Alice voice stage tiles: ${aliceStageTiles}  (expect 2: local + remote)`)
  info(`Bob voice stage tiles: ${bobStageTiles}  (expect 2: local + remote)`)
  check('Alice voice stage has 2 tiles (local + remote)', aliceStageTiles === 2)
  check('Bob voice stage has 2 tiles (local + remote)',   bobStageTiles   === 2)

  // ── Verify initial audio-only (voice-only) track state ───────────────────
  step('Verify initial state: audio-only, local tile shows avatar not video')
  const alicePreTrack = await localTrackStatus(cdpA)
  const bobPreTrack   = await localTrackStatus(cdpB)
  dump('Alice local track (pre-toggle)', alicePreTrack)
  dump('Bob local track (pre-toggle)',   bobPreTrack)

  const aliceLocalTileInitial = await voiceTileVideoVisible(cdpA, 'local')
  const bobLocalTileInitial   = await voiceTileVideoVisible(cdpB, 'local')
  dump('Alice local tile initial', aliceLocalTileInitial)
  dump('Bob local tile initial',   bobLocalTileInitial)

  check('Alice initial: isDummy=true (voice-only)',       Boolean(alicePreTrack.isDummy))
  check('Alice initial: enabled=false (voice-only)',      alicePreTrack.enabled === false)
  check('Bob initial: isDummy=true (voice-only)',         Boolean(bobPreTrack.isDummy))
  check('Bob initial: enabled=false (voice-only)',        bobPreTrack.enabled === false)
  check('Alice local tile initially shows avatar (no video)', !aliceLocalTileInitial.videoVisible)
  check('Bob local tile initially shows avatar (no video)',   !bobLocalTileInitial.videoVisible)

  // ── Get PeerJS IDs for tile selectors ─────────────────────────────────────
  step('Reading PeerJS peer IDs from callParticipants')
  // Alice's callParticipants key is Bob's PeerJS ID (and vice-versa)
  const bobPeerJsId   = await evaluate(cdpA, `[...(state.callParticipants?.keys()||[])][0]`)
  const alicePeerJsId = await evaluate(cdpB, `[...(state.callParticipants?.keys()||[])][0]`)
  info(`Bob's PeerJS ID (from Alice's callParticipants): ${bobPeerJsId?.slice(0,16)}…`)
  info(`Alice's PeerJS ID (from Bob's callParticipants): ${alicePeerJsId?.slice(0,16)}…`)
  check('Bob PeerJS ID visible in Alice\'s callParticipants', Boolean(bobPeerJsId))
  check('Alice PeerJS ID visible in Bob\'s callParticipants', Boolean(alicePeerJsId))

  // ── Bob toggles camera on ─────────────────────────────────────────────────
  step('Bob toggles camera on via #btnCallStageCamera')
  info(`#btnCallStageCamera on Bob: ${await evaluate(cdpB, `Boolean(document.querySelector('#btnCallStageCamera'))`) }`)
  await evaluate(cdpB, `document.querySelector('#btnCallStageCamera').click()`)
  info('Bob camera toggle clicked')

  step('Waiting for Bob local track → real camera (isDummy=false, enabled=true)')
  let bobPostTrack = null
  await pollUntil(async () => {
    bobPostTrack = await localTrackStatus(cdpB)
    info(`  Bob: isDummy=${bobPostTrack.isDummy} enabled=${bobPostTrack.enabled}`)
    return bobPostTrack.hasTrack && !bobPostTrack.isDummy && bobPostTrack.enabled
  }, { timeoutMs: 12000, intervalMs: 800, label: 'Bob camera active' })
  dump('Bob local track (post-toggle)', bobPostTrack)

  const bobLocalMedia = await evaluate(cdpB, `state.localMedia`)
  dump('Bob localMedia (post-toggle)', bobLocalMedia)
  check('Bob localMedia.cameraEnabled=true after toggle', bobLocalMedia?.cameraEnabled === true)
  check('Bob local track isDummy=false (real camera)',    bobPostTrack?.isDummy === false)
  check('Bob local track enabled=true',                  bobPostTrack?.enabled === true)

  step('Verify Bob\'s local voice tile shows video view')
  let bobLocalTile = null
  await pollUntil(async () => {
    bobLocalTile = await voiceTileVideoVisible(cdpB, 'local')
    info(`  Bob local tile: videoVisible=${bobLocalTile.videoVisible}`)
    return bobLocalTile.videoVisible
  }, { timeoutMs: 8000, intervalMs: 600, label: 'Bob local tile video visible' })
  dump('Bob local tile (post-toggle)', bobLocalTile)
  check('Bob local voice tile video view visible after toggle', bobLocalTile?.videoVisible)

  step('Verify Alice sees Bob\'s video tile (via media-state signal + cameraActive)')
  let aliceSeesBosTile = null
  await pollUntil(async () => {
    aliceSeesBosTile = await voiceTileVideoVisible(cdpA, bobPeerJsId)
    const cameraActive = await evaluate(cdpA, `[...(state.callParticipants?.values()||[])][0]?.cameraActive`)
    info(`  Alice callParticipants[bob].cameraActive=${cameraActive}  tile.videoVisible=${aliceSeesBosTile?.videoVisible}`)
    return aliceSeesBosTile?.videoVisible
  }, { timeoutMs: 10000, intervalMs: 600, label: 'Alice sees Bob video tile' })
  dump('Alice → Bob tile (post Bob toggle)', aliceSeesBosTile)
  check('Alice sees Bob\'s video tile after Bob toggles camera', aliceSeesBosTile?.videoVisible)

  // ── Alice toggles camera on ───────────────────────────────────────────────
  step('Alice toggles camera on via #btnCallStageCamera')
  info(`#btnCallStageCamera on Alice: ${await evaluate(cdpA, `Boolean(document.querySelector('#btnCallStageCamera'))`) }`)
  await evaluate(cdpA, `document.querySelector('#btnCallStageCamera').click()`)
  info('Alice camera toggle clicked')

  step('Waiting for Alice local track → real camera')
  let alicePostTrack = null
  await pollUntil(async () => {
    alicePostTrack = await localTrackStatus(cdpA)
    info(`  Alice: isDummy=${alicePostTrack.isDummy} enabled=${alicePostTrack.enabled}`)
    return alicePostTrack.hasTrack && !alicePostTrack.isDummy && alicePostTrack.enabled
  }, { timeoutMs: 12000, intervalMs: 800, label: 'Alice camera active' })
  dump('Alice local track (post-toggle)', alicePostTrack)

  const aliceLocalMedia = await evaluate(cdpA, `state.localMedia`)
  dump('Alice localMedia (post-toggle)', aliceLocalMedia)
  check('Alice localMedia.cameraEnabled=true after toggle', aliceLocalMedia?.cameraEnabled === true)
  check('Alice local track isDummy=false (real camera)',    alicePostTrack?.isDummy === false)
  check('Alice local track enabled=true',                  alicePostTrack?.enabled === true)

  step('Verify Alice\'s local voice tile shows video view')
  let aliceLocalTile = null
  await pollUntil(async () => {
    aliceLocalTile = await voiceTileVideoVisible(cdpA, 'local')
    info(`  Alice local tile: videoVisible=${aliceLocalTile.videoVisible}`)
    return aliceLocalTile.videoVisible
  }, { timeoutMs: 8000, intervalMs: 600, label: 'Alice local tile video visible' })
  dump('Alice local tile (post-toggle)', aliceLocalTile)
  check('Alice local voice tile video view visible after toggle', aliceLocalTile?.videoVisible)

  step('Verify Bob sees Alice\'s video tile')
  let bobSeesAliceTile = null
  await pollUntil(async () => {
    bobSeesAliceTile = await voiceTileVideoVisible(cdpB, alicePeerJsId)
    const cameraActive = await evaluate(cdpB, `[...(state.callParticipants?.values()||[])][0]?.cameraActive`)
    info(`  Bob callParticipants[alice].cameraActive=${cameraActive}  tile.videoVisible=${bobSeesAliceTile?.videoVisible}`)
    return bobSeesAliceTile?.videoVisible
  }, { timeoutMs: 10000, intervalMs: 600, label: 'Bob sees Alice video tile' })
  dump('Bob → Alice tile (post Alice toggle)', bobSeesAliceTile)
  check('Bob sees Alice\'s video tile after Alice toggles camera', bobSeesAliceTile?.videoVisible)

  step('Full state dump — both cameras on')
  await dumpCallState(cdpA, 'Alice (both cameras on)')
  await dumpCallState(cdpB, 'Bob (both cameras on)')

  // ── Alice leaves (voice channel leave is individual — Bob stays) ──────────
  step('Alice leaves the voice channel via #btnEndCall')
  const endBtnExists = await evaluate(cdpA, `Boolean(document.querySelector('#btnEndCall'))`)
  info(`#btnEndCall exists on Alice: ${endBtnExists}`)
  await evaluate(cdpA, `document.querySelector('#btnEndCall').click()`)

  // Wait only for Alice's call to end; Bob stays in the channel
  await pollUntil(async () => {
    const a = await evaluate(cdpA, `state.activeCall === null`)
    info(`  Alice ended: ${a}`)
    return a
  }, { timeoutMs: 8000, intervalMs: 400, label: 'Alice activeCall null after leave' })
  await wait(800)

  step('Verify Alice ended, Bob is now alone (callParticipants empty)')
  const aliceMid = await dumpCallState(cdpA, 'Alice (after leave)')
  const bobMid   = await dumpCallState(cdpB, 'Bob (alone in channel)')
  const aliceMediaMid = await evaluate(cdpA, `state.localMedia`)
  info(`Alice localMedia: ${JSON.stringify(aliceMediaMid)}`)
  info(`Bob activeCall: ${JSON.stringify(bobMid?.activeCall)}  callParticipantsCount: ${bobMid?.callParticipantsCount}`)

  check('#btnEndCall existed on Alice',                    endBtnExists)
  check('Alice activeCall=null after leave',               aliceMid?.activeCall === null)
  check('Alice localMedia=null after leave',               aliceMediaMid === null)
  check('Alice callParticipants.size=0 after leave',       aliceMid?.callParticipantsCount === 0)
  check('Bob callParticipants.size=0 (Alice was removed)', bobMid?.callParticipantsCount === 0)

  // ── Bob leaves ────────────────────────────────────────────────────────────
  step('Bob leaves the voice channel via #btnEndCall')
  const bobEndBtnExists = await evaluate(cdpB, `Boolean(document.querySelector('#btnEndCall'))`)
  info(`#btnEndCall exists on Bob: ${bobEndBtnExists}`)
  await evaluate(cdpB, `document.querySelector('#btnEndCall').click()`)

  await pollUntil(async () => {
    const b = await evaluate(cdpB, `state.activeCall === null`)
    info(`  Bob ended: ${b}`)
    return b
  }, { timeoutMs: 8000, intervalMs: 400, label: 'Bob activeCall null after leave' })
  await wait(400)

  step('Post-cleanup verification (both have left)')
  const aliceEnd = await dumpCallState(cdpA, 'Alice (end)')
  const bobEnd   = await dumpCallState(cdpB, 'Bob (end)')
  const bobMediaEnd = await evaluate(cdpB, `state.localMedia`)
  info(`Bob localMedia: ${JSON.stringify(bobMediaEnd)}`)

  check('#btnEndCall existed on Bob',                  bobEndBtnExists)
  check('Bob activeCall=null after leave',             bobEnd?.activeCall === null)
  check('Bob localMedia=null after leave',             bobMediaEnd === null)
  check('Bob callParticipants.size=0 after leave',     bobEnd?.callParticipantsCount === 0)

  // ── Results ───────────────────────────────────────────────────────────────
  log('\n╔══════════════════════════════════════════════════╗')
  log('║  TEST RESULTS                                    ║')
  log('╚══════════════════════════════════════════════════╝')
  let passed = 0, failed = 0
  for (const { name, pass } of checks) {
    log(`  [${pass ? '✓' : '✗'}] ${name}`)
    if (pass) passed++; else failed++
  }
  log(`\n  ${passed} passed, ${failed} failed out of ${checks.length} checks`)

  await cleanup(devServer)
  if (failed > 0) { log('\nFAIL'); process.exit(1) }
  log('\nPASS: Voice Channel E2E verified.')
  process.exit(0)
}

run().catch(async (err) => {
  log(`FAIL: ${err.message}\n${err.stack}`)
  process.exit(1)
})
