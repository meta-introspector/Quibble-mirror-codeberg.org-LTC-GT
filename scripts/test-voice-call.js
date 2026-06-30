/**
 * E2E test: Voice/Video DM call scenarios between two browser instances.
 *
 * Scenario 1 — Voice Call
 *   Alice starts voice call → Bob receives dialog → accepts → WebRTC connects
 *   Verifies: isDummy=true, enabled=false on local video tracks (voice-only)
 *   Verifies: localMedia.cameraEnabled=false, callParticipants connected
 *   Alice ends call → activeCall=null, localMedia=null, callParticipants empty on both
 *
 * Scenario 2 — Video Call
 *   Alice starts video call → Bob accepts → WebRTC connects
 *   Verifies: isDummy=false, enabled=true on local video tracks (real camera)
 *   Verifies: localMedia.cameraEnabled=true, remote participant has live video stream
 *   Alice ends call → full cleanup verified
 *
 * Scenario 3 — Voice Call → Camera Toggle Mid-Call
 *   Starts as voice (cameras disabled) → Bob toggles camera on mid-call
 *   Verifies: Bob local track becomes isDummy=false, enabled=true
 *   Verifies: Alice callParticipants[bob].cameraActive=true (from media-state signal)
 *   Alice toggles camera on → Alice local track becomes real
 *   Verifies: Bob callParticipants[alice].cameraActive=true
 *   Alice ends call → full cleanup verified
 *
 * Run: node scripts/test-voice-call.js
 * Exit codes: 0 = PASS, 1 = FAIL
 */

import { spawn, execSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import CDP from 'chrome-remote-interface'

// ── Logging ───────────────────────────────────────────────────────────────────

let stepCount = 0

function log (msg) {
  process.stdout.write(`[${new Date().toISOString().slice(11, 23)}] ${msg}\n`)
}
function step (msg) {
  stepCount++
  log(`\n── Step ${stepCount}: ${msg} ──`)
}
function info (msg) { log(`   ${msg}`) }
function dump (label, obj) {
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

// ── State snapshots ───────────────────────────────────────────────────────────

/** Full call-relevant state dump for one browser. */
async function dumpCallState (cdp, who) {
  const state = await evaluate(cdp, `
    (() => {
      const participants = {}
      for (const [id, p] of (state.callParticipants || new Map())) {
        const vts = p.stream?.getVideoTracks() || []
        const ats = p.stream?.getAudioTracks() || []
        participants[id.slice(0, 12)] = {
          peerConnection: p.peerConnection?.connectionState ?? null,
          iceState: p.peerConnection?.iceConnectionState ?? null,
          cameraActive: p.cameraActive,
          screenShareActive: p.screenShareActive,
          stream: p.stream ? {
            audioTracks: ats.map(t => ({ readyState: t.readyState, enabled: t.enabled })),
            videoTracks: vts.map(t => ({ readyState: t.readyState, enabled: t.enabled, muted: t.muted }))
          } : null
        }
      }
      const lvts = state.localCallStream?.getVideoTracks() || []
      const lats = state.localCallStream?.getAudioTracks() || []
      return {
        activeCall: state.activeCall ? {
          id: state.activeCall.id?.slice(0, 12),
          scope: state.activeCall.scope,
          mode: state.activeCall.mode
        } : null,
        localMedia: state.localMedia,
        localStream: state.localCallStream ? {
          videoTracks: lvts.map(t => ({ readyState: t.readyState, enabled: t.enabled, isDummy: Boolean(t.isDummy) })),
          audioTracks: lats.map(t => ({ readyState: t.readyState, enabled: t.enabled }))
        } : null,
        callParticipantsCount: (state.callParticipants || new Map()).size,
        callParticipants: participants
      }
    })()
  `)
  dump(`${who}`, state)
  return state
}

/** Local video track status only. */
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

/** Remote participant video status (first participant). */
async function remoteTrackStatus (cdp) {
  return evaluate(cdp, `
    (() => {
      const p = [...(state.callParticipants?.values() || [])][0]
      if (!p) return { hasParticipant: false }
      const vt = p.stream?.getVideoTracks()[0]
      return {
        hasParticipant: true,
        cameraActive: p.cameraActive,
        peerConnectionState: p.peerConnection?.connectionState ?? null,
        videoTrack: vt ? { readyState: vt.readyState, enabled: vt.enabled } : null
      }
    })()
  `)
}

/** Wait for WebRTC to connect on both sides via callParticipants. */
async function waitForWebRtcConnect (cdpA, cdpB, label) {
  let aliceOk = false, bobOk = false
  await pollUntil(async () => {
    const a = await evaluate(cdpA, `[...(state.callParticipants?.values()||[])][0]?.peerConnection?.connectionState`)
    const b = await evaluate(cdpB, `[...(state.callParticipants?.values()||[])][0]?.peerConnection?.connectionState`)
    info(`  ${label} — Alice: ${a ?? 'none'}  Bob: ${b ?? 'none'}`)
    aliceOk = a === 'connected'
    bobOk   = b === 'connected'
    return aliceOk && bobOk
  }, { timeoutMs: 25000, intervalMs: 1500, label: `WebRTC ${label}` })
  return { aliceConnected: aliceOk, bobConnected: bobOk }
}

/** Wait for call cleanup on both sides. */
async function waitForCallEnd (cdpA, cdpB) {
  await pollUntil(async () => {
    const a = await evaluate(cdpA, `state.activeCall === null`)
    const b = await evaluate(cdpB, `state.activeCall === null`)
    info(`  Alice ended: ${a}  Bob ended: ${b}`)
    return a && b
  }, { timeoutMs: 10000, intervalMs: 600, label: 'call ended on both sides' })
}

/** Accept a call dialog on a browser, asserting the dialog text. */
async function acceptCallDialog (cdp, expectWord, who) {
  await pollUntil(async () => {
    const visible = await evaluate(cdp, `!document.querySelector('#appDialogModal')?.classList.contains('hidden')`)
    return visible
  }, { timeoutMs: 20000, label: `${who} dialog visible` })

  const text = await evaluate(cdp, `document.querySelector('#appDialogMessage')?.textContent`)
  info(`${who} dialog: "${text}"`)
  const hasWord = String(text).toLowerCase().includes(expectWord)
  info(`Dialog contains "${expectWord}": ${hasWord}`)

  await evaluate(cdp, `document.querySelector('#appDialogConfirm').click()`)
  info(`${who} accepted`)
  return { dialogText: text, hasExpectedWord: hasWord }
}

// ── Main ──────────────────────────────────────────────────────────────────────

const CHROME_PATH = findChrome()
const checks = []   // { name, pass } accumulated across all scenarios

function check (name, pass) {
  checks.push({ name, pass })
}

async function run () {
  log('═══════════════════════════════════════════════════════')
  log(' Quibble — Voice/Video Call E2E Test (Scenarios 1-3)')
  log('═══════════════════════════════════════════════════════')

  // ── 1. Cleanup ─────────────────────────────────────────────────────────────
  step('Cleaning up leftover processes and stale storage')
  try {
    const pids = execSync('lsof -t -i :3003 -i :3004 -i :9222 -i :9223', { encoding: 'utf8' })
      .trim().split('\n').filter(Boolean)
    for (const pid of pids) { try { process.kill(Number(pid), 'SIGKILL') } catch {} }
  } catch {}
  for (const p of ['remote-debugging-port=9222', 'remote-debugging-port=9223', 'dev-dual', 'dist/server/server.js']) {
    try { execSync(`pkill -9 -f "${p}"`, { stdio: 'ignore' }) } catch {}
  }
  await wait(800)
  const devDir = path.resolve('.quibble-dev')
  if (fs.existsSync(devDir)) { fs.rmSync(devDir, { recursive: true, force: true }); info('Removed .quibble-dev') }

  // ── 2. DHT testnet ─────────────────────────────────────────────────────────
  step('Starting local DHT testnet')
  let testnet = null
  try {
    const { default: createTestnet } = await import('hyperdht/testnet.js')
    testnet = await createTestnet(3)
    process.env.QUIBBLE_DHT_BOOTSTRAP = JSON.stringify(testnet.bootstrap)
    info(`Bootstrap: ${JSON.stringify(testnet.bootstrap)}`)
  } catch (err) { info(`WARNING: DHT testnet unavailable (${err.message}) — using public DHT`) }

  const cleanup = async (devServer) => {
    log('\nShutting down…')
    try { devServer?.kill('SIGKILL') } catch {}
    for (const p of ['remote-debugging-port=9222', 'remote-debugging-port=9223', 'dev-dual', 'dist/server/server.js']) {
      try { execSync(`pkill -9 -f "${p}"`, { stdio: 'ignore' }) } catch {}
    }
    try { await testnet?.destroy() } catch {}
  }

  // ── 3. Servers ─────────────────────────────────────────────────────────────
  step('Starting dev:dual servers (3003 & 3004)')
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

  // ── 4. Chrome ──────────────────────────────────────────────────────────────
  step('Launching Chrome (Alice=9222, Bob=9223)')
  if (!CHROME_PATH || !fs.existsSync(CHROME_PATH)) {
    log('FAIL: Chrome not found. Set CHROME_PATH env var.'); await cleanup(devServer); process.exit(1)
  }
  const tmpA = path.join(os.tmpdir(), `quibble-call-test-a-${Date.now()}`)
  const tmpB = path.join(os.tmpdir(), `quibble-call-test-b-${Date.now()}`)
  fs.mkdirSync(tmpA, { recursive: true }); fs.mkdirSync(tmpB, { recursive: true })

  const isCI = process.env.CI === 'true'
  const flags = [
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required', '--no-first-run', '--no-default-browser-check',
    '--window-size=800,700', ...(isCI ? ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage'] : [])
  ]
  spawn(CHROME_PATH, [`--user-data-dir=${tmpA}`, '--remote-debugging-port=9222', '--window-position=0,100',   ...flags, 'http://127.0.0.1:3003'], { detached: true, stdio: 'ignore' }).unref()
  spawn(CHROME_PATH, [`--user-data-dir=${tmpB}`, '--remote-debugging-port=9223', '--window-position=820,100', ...flags, 'http://127.0.0.1:3004'], { detached: true, stdio: 'ignore' }).unref()
  await wait(2000)

  // ── 5. CDP ─────────────────────────────────────────────────────────────────
  step('Connecting Chrome DevTools Protocol')
  let cdpA, cdpB
  {
    const deadline = Date.now() + 16000
    while (true) {
      try { cdpA = await CDP({ port: 9222 }); cdpB = await CDP({ port: 9223 }); break }
      catch (err) {
        if (Date.now() >= deadline) { log(`FAIL: CDP — ${err.message}`); await cleanup(devServer); process.exit(1) }
        info(`  CDP not ready yet, retrying… (${err.message})`)
        await wait(1000)
      }
    }
  }

  await Promise.all([cdpA.Runtime.enable(), cdpA.Page.enable(), cdpB.Runtime.enable(), cdpB.Page.enable()])
  cdpA.Runtime.consoleAPICalled(({ args }) => { const t = args.map(a => a.value ?? a.description ?? '').join(' '); if (t.trim()) info(`[Alice] ${t}`) })
  cdpB.Runtime.consoleAPICalled(({ args }) => { const t = args.map(a => a.value ?? a.description ?? '').join(' '); if (t.trim()) info(`[Bob] ${t}`) })
  info('CDP connected')

  // ── 6. Onboarding ──────────────────────────────────────────────────────────
  step('Onboarding Alice and Bob')
  const onboard = (name, u) => `
    (() => {
      const n=document.querySelector('#setupFullName'), u=document.querySelector('#setupUsername'), s=document.querySelector('#setupSubmit')
      if (!n||!u||!s) return 'modal-missing'
      n.value='${name}'; u.value='${u}'
      n.dispatchEvent(new Event('input',{bubbles:true})); u.dispatchEvent(new Event('input',{bubbles:true})); s.click()
      return 'ok'
    })()`

  info(`Alice onboard: ${await evaluate(cdpA, onboard('Alice', 'alice'))}`)
  info(`Bob onboard:   ${await evaluate(cdpB, onboard('Bob', 'bob'))}`)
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

  // ── 7. Friend request ──────────────────────────────────────────────────────
  step('Friend request: Alice → Bob → accept')
  await evaluate(cdpA, `send({ type:'friend-request', targetKey:'${bobKey}', targetName:'Bob' })`)
  await pollUntil(async () => evaluate(cdpB, `state.friendRequests.has('${aliceKey}')`), { timeoutMs: 20000, label: 'Bob receives request' })
  await evaluate(cdpB, `send({ type:'friend-accept', targetKey:'${aliceKey}', targetName:'Alice' })`)
  const dmRoomKey = await pollUntil(async () => evaluate(cdpA, `state.friends.get('${bobKey}')?.dmRoomKey`), { timeoutMs: 25000, label: 'dmRoomKey on Alice' })
  await pollUntil(async () => evaluate(cdpB, `state.friends.get('${aliceKey}')?.dmRoomKey`), { timeoutMs: 25000, label: 'dmRoomKey on Bob' })
  info(`DM room: ${dmRoomKey?.slice(0,16)}…`)

  // ── 8. Select DM room ──────────────────────────────────────────────────────
  step('Selecting DM room on both sides')
  await evaluate(cdpA, `selectRoom('${dmRoomKey}')`)
  await evaluate(cdpB, `selectRoom('${dmRoomKey}')`)
  await pollUntil(async () => evaluate(cdpA, `state.rooms.get('${dmRoomKey}')?.writable`), { timeoutMs: 30000, label: 'Alice DM writable' })
  await pollUntil(async () => evaluate(cdpB, `state.rooms.get('${dmRoomKey}')?.writable`), { timeoutMs: 30000, label: 'Bob DM writable' })
  info('DM room writable on both sides')

  // ══════════════════════════════════════════════════════════════════════════
  // SCENARIO 1 — Voice Call
  // ══════════════════════════════════════════════════════════════════════════

  log('\n╔══════════════════════════════════════════════════╗')
  log('║  SCENARIO 1 — Voice Call                        ║')
  log('╚══════════════════════════════════════════════════╝')

  await evaluate(cdpA, `state.settings.cameraEnabled = false`)
  await evaluate(cdpB, `state.settings.cameraEnabled = false`)
  info('Camera disabled on both sides (voice-only)')

  step('[S1] Alice clicks #btnVoice')
  await evaluate(cdpA, `document.querySelector('#btnVoice').click()`)
  await wait(400)
  info('State immediately after click:')
  await dumpCallState(cdpA, 'Alice (post click)')

  step('[S1] Bob receives dialog and accepts')
  const s1Dialog = await acceptCallDialog(cdpB, 'voice', 'Bob')

  step('[S1] Waiting for WebRTC connection')
  const s1Conn = await waitForWebRtcConnect(cdpA, cdpB, 'S1 voice')

  step('[S1] Full state dump — post connect')
  const s1AliceState = await dumpCallState(cdpA, 'Alice')
  const s1BobState   = await dumpCallState(cdpB, 'Bob')

  step('[S1] Verifying local video tracks and localMedia')
  const s1AliceTrack  = await localTrackStatus(cdpA)
  const s1BobTrack    = await localTrackStatus(cdpB)
  const s1AliceMedia  = await evaluate(cdpA, `state.localMedia`)
  const s1BobMedia    = await evaluate(cdpB, `state.localMedia`)
  dump('Alice local track', s1AliceTrack)
  dump('Bob local track',   s1BobTrack)
  dump('Alice localMedia',  s1AliceMedia)
  dump('Bob localMedia',    s1BobMedia)

  step('[S1] Alice ends call via #btnCallStageEnd')
  info(`#btnCallStageEnd exists: ${await evaluate(cdpA, `Boolean(document.querySelector('#btnCallStageEnd'))`) }`)
  await evaluate(cdpA, `document.querySelector('#btnCallStageEnd').click()`)
  await waitForCallEnd(cdpA, cdpB)
  await wait(600)

  step('[S1] Post-cleanup verification')
  const s1AliceEnd = await dumpCallState(cdpA, 'Alice (end)')
  const s1BobEnd   = await dumpCallState(cdpB, 'Bob (end)')
  const s1AliceMediaEnd = await evaluate(cdpA, `state.localMedia`)
  const s1BobMediaEnd   = await evaluate(cdpB, `state.localMedia`)
  info(`Alice localMedia after end: ${JSON.stringify(s1AliceMediaEnd)}`)
  info(`Bob localMedia after end:   ${JSON.stringify(s1BobMediaEnd)}`)

  check('[S1] Dialog contained "voice"',                            s1Dialog.hasExpectedWord)
  check('[S1] Alice WebRTC connected (callParticipants)',           s1Conn.aliceConnected)
  check('[S1] Bob WebRTC connected (callParticipants)',             s1Conn.bobConnected)
  check('[S1] Alice has localCallStream',                           Boolean(s1AliceTrack.hasStream))
  check('[S1] Alice local video isDummy=true (voice-only)',         Boolean(s1AliceTrack.isDummy))
  check('[S1] Alice local video enabled=false (voice-only)',        s1AliceTrack.enabled === false)
  check('[S1] Bob local video isDummy=true (voice-only)',           Boolean(s1BobTrack.isDummy))
  check('[S1] Bob local video enabled=false (voice-only)',          s1BobTrack.enabled === false)
  check('[S1] Alice localMedia.cameraEnabled=false',                s1AliceMedia?.cameraEnabled === false)
  check('[S1] Bob localMedia.cameraEnabled=false',                  s1BobMedia?.cameraEnabled === false)
  check('[S1] Alice callParticipants.size=0 after end',            s1AliceEnd.callParticipantsCount === 0)
  check('[S1] Alice localMedia=null after end',                     s1AliceMediaEnd === null)
  check('[S1] Bob localMedia=null after end',                       s1BobMediaEnd === null)

  await wait(1500)

  // ══════════════════════════════════════════════════════════════════════════
  // SCENARIO 2 — Video Call
  // ══════════════════════════════════════════════════════════════════════════

  log('\n╔══════════════════════════════════════════════════╗')
  log('║  SCENARIO 2 — Video Call                        ║')
  log('╚══════════════════════════════════════════════════╝')

  await evaluate(cdpA, `state.settings.cameraEnabled = true`)
  await evaluate(cdpB, `state.settings.cameraEnabled = true`)
  info('Camera enabled on both sides')

  step('[S2] Alice clicks #btnVideoCall')
  await evaluate(cdpA, `document.querySelector('#btnVideoCall').click()`)
  await wait(400)
  info('State immediately after click:')
  await dumpCallState(cdpA, 'Alice (post click)')

  step('[S2] Bob receives dialog and accepts')
  const s2Dialog = await acceptCallDialog(cdpB, 'video', 'Bob')

  step('[S2] Waiting for WebRTC connection')
  const s2Conn = await waitForWebRtcConnect(cdpA, cdpB, 'S2 video')

  step('[S2] Full state dump — post connect')
  const s2AliceState = await dumpCallState(cdpA, 'Alice')
  const s2BobState   = await dumpCallState(cdpB, 'Bob')

  step('[S2] Verifying local video tracks and localMedia')
  const s2AliceTrack   = await localTrackStatus(cdpA)
  const s2BobTrack     = await localTrackStatus(cdpB)
  const s2AliceMedia   = await evaluate(cdpA, `state.localMedia`)
  const s2BobMedia     = await evaluate(cdpB, `state.localMedia`)
  const s2AliceRemote  = await remoteTrackStatus(cdpA)
  const s2BobRemote    = await remoteTrackStatus(cdpB)
  dump('Alice local track',  s2AliceTrack)
  dump('Bob local track',    s2BobTrack)
  dump('Alice localMedia',   s2AliceMedia)
  dump('Bob localMedia',     s2BobMedia)
  dump('Alice remote (Bob)', s2AliceRemote)
  dump('Bob remote (Alice)', s2BobRemote)

  step('[S2] Alice ends call via #btnCallStageEnd')
  await evaluate(cdpA, `document.querySelector('#btnCallStageEnd').click()`)
  await waitForCallEnd(cdpA, cdpB)
  await wait(600)

  step('[S2] Post-cleanup verification')
  const s2AliceEnd = await dumpCallState(cdpA, 'Alice (end)')
  const s2BobEnd   = await dumpCallState(cdpB, 'Bob (end)')
  const s2AliceMediaEnd = await evaluate(cdpA, `state.localMedia`)
  const s2BobMediaEnd   = await evaluate(cdpB, `state.localMedia`)
  info(`Alice localMedia after end: ${JSON.stringify(s2AliceMediaEnd)}`)
  info(`Bob localMedia after end:   ${JSON.stringify(s2BobMediaEnd)}`)

  check('[S2] Dialog contained "video"',                           s2Dialog.hasExpectedWord)
  check('[S2] Alice WebRTC connected (callParticipants)',          s2Conn.aliceConnected)
  check('[S2] Bob WebRTC connected (callParticipants)',            s2Conn.bobConnected)
  check('[S2] Alice local video isDummy=false (real camera)',      s2AliceTrack.isDummy === false)
  check('[S2] Alice local video enabled=true (camera on)',         s2AliceTrack.enabled === true)
  check('[S2] Bob local video isDummy=false (real camera)',        s2BobTrack.isDummy === false)
  check('[S2] Bob local video enabled=true (camera on)',           s2BobTrack.enabled === true)
  check('[S2] Alice localMedia.cameraEnabled=true',               s2AliceMedia?.cameraEnabled === true)
  check('[S2] Bob localMedia.cameraEnabled=true',                 s2BobMedia?.cameraEnabled === true)
  check('[S2] Alice sees Bob in callParticipants',                 s2AliceRemote.hasParticipant)
  check('[S2] Alice remote video track is live',                   s2AliceRemote.videoTrack?.readyState === 'live')
  check('[S2] Bob sees Alice in callParticipants',                 s2BobRemote.hasParticipant)
  check('[S2] Bob remote video track is live',                     s2BobRemote.videoTrack?.readyState === 'live')
  check('[S2] Alice callParticipants.size=0 after end',            s2AliceEnd.callParticipantsCount === 0)
  check('[S2] Alice localMedia=null after end',                    s2AliceMediaEnd === null)
  check('[S2] Bob localMedia=null after end',                      s2BobMediaEnd === null)

  await wait(1500)

  // ══════════════════════════════════════════════════════════════════════════
  // SCENARIO 3 — Voice Call → Camera Toggle Mid-Call
  // ══════════════════════════════════════════════════════════════════════════

  log('\n╔══════════════════════════════════════════════════╗')
  log('║  SCENARIO 3 — Voice → Video Mid-Call            ║')
  log('╚══════════════════════════════════════════════════╝')

  await evaluate(cdpA, `state.settings.cameraEnabled = false`)
  await evaluate(cdpB, `state.settings.cameraEnabled = false`)
  info('Camera disabled on both sides (voice-only start)')

  step('[S3] Alice starts voice call')
  await evaluate(cdpA, `document.querySelector('#btnVoice').click()`)

  step('[S3] Bob receives dialog and accepts')
  const s3Dialog = await acceptCallDialog(cdpB, 'voice', 'Bob')

  step('[S3] Waiting for WebRTC connection')
  const s3Conn = await waitForWebRtcConnect(cdpA, cdpB, 'S3 initial voice')

  step('[S3] Verify initial tracks are dummy (voice-only)')
  const s3AlicePreTrack = await localTrackStatus(cdpA)
  const s3BobPreTrack   = await localTrackStatus(cdpB)
  const s3AlicePreMedia = await evaluate(cdpA, `state.localMedia`)
  const s3BobPreMedia   = await evaluate(cdpB, `state.localMedia`)
  dump('Alice local track (pre-toggle)', s3AlicePreTrack)
  dump('Bob local track (pre-toggle)',   s3BobPreTrack)
  dump('Alice localMedia (pre-toggle)',  s3AlicePreMedia)
  dump('Bob localMedia (pre-toggle)',    s3BobPreMedia)

  // ── Bob toggles camera on ──────────────────────────────────────────────────
  step('[S3] Bob toggles camera on via #btnCallStageCamera')
  info(`#btnCallStageCamera visible on Bob: ${await evaluate(cdpB, `Boolean(document.querySelector('#btnCallStageCamera'))`) }`)
  await evaluate(cdpB, `document.querySelector('#btnCallStageCamera').click()`)
  info('Bob camera toggle clicked')

  step('[S3] Waiting for Bob local track to become real camera')
  let s3BobPostTrack = null
  await pollUntil(async () => {
    s3BobPostTrack = await localTrackStatus(cdpB)
    info(`  Bob local isDummy=${s3BobPostTrack.isDummy} enabled=${s3BobPostTrack.enabled} readyState=${s3BobPostTrack.readyState}`)
    return s3BobPostTrack.hasTrack && !s3BobPostTrack.isDummy && s3BobPostTrack.enabled
  }, { timeoutMs: 12000, intervalMs: 800, label: 'Bob camera active' })
  dump('Bob local track (post-toggle)', s3BobPostTrack)

  const s3BobPostMedia = await evaluate(cdpB, `state.localMedia`)
  dump('Bob localMedia (post-toggle)', s3BobPostMedia)

  step('[S3] Verify Alice receives Bob camera-active signal')
  // media-state signal sets cameraActive=true on Alice's callParticipants entry for Bob
  let s3AliceSeesCamera = null
  await pollUntil(async () => {
    s3AliceSeesCamera = await remoteTrackStatus(cdpA)
    info(`  Alice remote: cameraActive=${s3AliceSeesCamera.cameraActive} videoTrack=${JSON.stringify(s3AliceSeesCamera.videoTrack)}`)
    return s3AliceSeesCamera.cameraActive === true
  }, { timeoutMs: 8000, intervalMs: 800, label: 'Alice sees Bob cameraActive=true' })
  dump('Alice remote (post Bob toggle)', s3AliceSeesCamera)

  // ── Alice toggles camera on ────────────────────────────────────────────────
  step('[S3] Alice toggles camera on via #btnCallStageCamera')
  info(`#btnCallStageCamera visible on Alice: ${await evaluate(cdpA, `Boolean(document.querySelector('#btnCallStageCamera'))`) }`)
  await evaluate(cdpA, `document.querySelector('#btnCallStageCamera').click()`)
  info('Alice camera toggle clicked')

  step('[S3] Waiting for Alice local track to become real camera')
  let s3AlicePostTrack = null
  await pollUntil(async () => {
    s3AlicePostTrack = await localTrackStatus(cdpA)
    info(`  Alice local isDummy=${s3AlicePostTrack.isDummy} enabled=${s3AlicePostTrack.enabled} readyState=${s3AlicePostTrack.readyState}`)
    return s3AlicePostTrack.hasTrack && !s3AlicePostTrack.isDummy && s3AlicePostTrack.enabled
  }, { timeoutMs: 12000, intervalMs: 800, label: 'Alice camera active' })
  dump('Alice local track (post-toggle)', s3AlicePostTrack)

  const s3AlicePostMedia = await evaluate(cdpA, `state.localMedia`)
  dump('Alice localMedia (post-toggle)', s3AlicePostMedia)

  step('[S3] Verify Bob receives Alice camera-active signal')
  let s3BobSeesCamera = null
  await pollUntil(async () => {
    s3BobSeesCamera = await remoteTrackStatus(cdpB)
    info(`  Bob remote: cameraActive=${s3BobSeesCamera.cameraActive} videoTrack=${JSON.stringify(s3BobSeesCamera.videoTrack)}`)
    return s3BobSeesCamera.cameraActive === true
  }, { timeoutMs: 8000, intervalMs: 800, label: 'Bob sees Alice cameraActive=true' })
  dump('Bob remote (post Alice toggle)', s3BobSeesCamera)

  step('[S3] Full state dump — post both toggles')
  await dumpCallState(cdpA, 'Alice (both cameras on)')
  await dumpCallState(cdpB, 'Bob (both cameras on)')

  step('[S3] Alice ends call via #btnCallStageEnd')
  await evaluate(cdpA, `document.querySelector('#btnCallStageEnd').click()`)
  await waitForCallEnd(cdpA, cdpB)
  await wait(600)

  step('[S3] Post-cleanup verification')
  const s3AliceEnd = await dumpCallState(cdpA, 'Alice (end)')
  const s3BobEnd   = await dumpCallState(cdpB, 'Bob (end)')
  const s3AliceMediaEnd = await evaluate(cdpA, `state.localMedia`)
  const s3BobMediaEnd   = await evaluate(cdpB, `state.localMedia`)
  info(`Alice localMedia after end: ${JSON.stringify(s3AliceMediaEnd)}`)
  info(`Bob localMedia after end:   ${JSON.stringify(s3BobMediaEnd)}`)

  check('[S3] Dialog contained "voice"',                              s3Dialog.hasExpectedWord)
  check('[S3] Alice WebRTC connected initially',                      s3Conn.aliceConnected)
  check('[S3] Bob WebRTC connected initially',                        s3Conn.bobConnected)
  check('[S3] Alice pre-toggle: isDummy=true (voice-only)',           Boolean(s3AlicePreTrack.isDummy))
  check('[S3] Alice pre-toggle: enabled=false (voice-only)',          s3AlicePreTrack.enabled === false)
  check('[S3] Bob pre-toggle: isDummy=true (voice-only)',             Boolean(s3BobPreTrack.isDummy))
  check('[S3] Bob pre-toggle: enabled=false (voice-only)',            s3BobPreTrack.enabled === false)
  check('[S3] Bob post-toggle: isDummy=false (real camera)',          s3BobPostTrack?.isDummy === false)
  check('[S3] Bob post-toggle: enabled=true',                        s3BobPostTrack?.enabled === true)
  check('[S3] Bob localMedia.cameraEnabled=true after toggle',       s3BobPostMedia?.cameraEnabled === true)
  check('[S3] Alice sees Bob cameraActive=true (media-state signal)', s3AliceSeesCamera?.cameraActive === true)
  check('[S3] Alice remote video track live after Bob toggle',        s3AliceSeesCamera?.videoTrack?.readyState === 'live')
  check('[S3] Alice post-toggle: isDummy=false (real camera)',        s3AlicePostTrack?.isDummy === false)
  check('[S3] Alice post-toggle: enabled=true',                      s3AlicePostTrack?.enabled === true)
  check('[S3] Alice localMedia.cameraEnabled=true after toggle',     s3AlicePostMedia?.cameraEnabled === true)
  check('[S3] Bob sees Alice cameraActive=true (media-state signal)', s3BobSeesCamera?.cameraActive === true)
  check('[S3] Bob remote video track live after Alice toggle',        s3BobSeesCamera?.videoTrack?.readyState === 'live')
  check('[S3] Alice callParticipants.size=0 after end',              s3AliceEnd.callParticipantsCount === 0)
  check('[S3] Alice localMedia=null after end',                      s3AliceMediaEnd === null)
  check('[S3] Bob localMedia=null after end',                        s3BobMediaEnd === null)

  // ══════════════════════════════════════════════════════════════════════════
  // RESULTS
  // ══════════════════════════════════════════════════════════════════════════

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
  log('\nPASS: All scenarios verified.')
  process.exit(0)
}

run().catch(async (err) => {
  log(`FAIL: ${err.message}\n${err.stack}`)
  process.exit(1)
})
