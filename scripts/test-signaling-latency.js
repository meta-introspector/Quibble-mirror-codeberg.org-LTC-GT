/**
 * Signaling latency benchmark for Quibble voice calls.
 *
 * Measures the cost of routing PeerJS OFFER/ANSWER/CANDIDATE frames through
 * Autobase (the DHT replication layer) instead of a direct WebSocket broker.
 * Both browsers run on the same machine so Date.now() is directly comparable.
 *
 * What is measured per trial:
 *   - Per-hop latency for each PeerJS frame type (OFFER, ANSWER, CANDIDATE)
 *     by timestamping sendCallSignal (outbound) and routeInboundPeerjsSignal
 *     (inbound) on both sides.
 *   - Time-to-stream: from callPeer() being called to the remote MediaStream
 *     arriving in wireMediaConnection's 'stream' handler.
 *   - Total setup: from the initiator clicking the call button to both sides
 *     reaching WebRTC connectionState === 'connected'.
 *   - ICE RTT: the actual media round-trip time from RTCPeerConnection.getStats(),
 *     used as a baseline to show how much the signaling overhead adds on top.
 *
 * Runs 3 trials. Reports min / avg / max for each metric.
 *
 * To amplify the Autobase latency and produce a more compelling comparison,
 * run with simulated network delay before starting:
 *
 *   sudo dnctl pipe 1 config delay 200ms
 *   sudo pfctl -e -f - <<< 'dummynet-anchor "test"\nanchor "test"'
 *   sudo pfctl -a test -f - <<< 'dummynet out proto tcp to lo0 pipe 1'
 *   node scripts/test-signaling-latency.js
 *   sudo pfctl -a test -F all && sudo dnctl -f flush
 *
 * Run: node scripts/test-signaling-latency.js
 * Exit codes: 0 = PASS, 1 = FAIL
 */

import { spawn, execSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import CDP from 'chrome-remote-interface'

// Set to a positive number (ms) to simulate Autobase hop latency without OS-level
// traffic shaping. 0 = baseline (no artificial delay). Pass via env or edit here.
//   SIMULATE_LATENCY_MS=200 node scripts/test-signaling-latency.js
const SIMULATE_LATENCY_MS = Number(process.env.SIMULATE_LATENCY_MS ?? 0)

// ── Logging ───────────────────────────────────────────────────────────────────

let stepCount = 0
const log  = (msg) => process.stdout.write(`[${new Date().toISOString().slice(11, 23)}] ${msg}\n`)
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

async function waitForWebRtcConnect (cdpA, cdpB, label) {
  let aliceOk = false, bobOk = false
  await pollUntil(async () => {
    const a = await evaluate(cdpA, `[...(state.callParticipants?.values()||[])][0]?.peerConnection?.connectionState`)
    const b = await evaluate(cdpB, `[...(state.callParticipants?.values()||[])][0]?.peerConnection?.connectionState`)
    info(`  ${label} — Alice: ${a ?? 'none'}  Bob: ${b ?? 'none'}`)
    aliceOk = a === 'connected'
    bobOk   = b === 'connected'
    return aliceOk && bobOk
  }, { timeoutMs: 30000, intervalMs: 1000, label })
  return { aliceConnected: aliceOk, bobConnected: bobOk }
}

async function waitForCallEnd (cdpA, cdpB) {
  await pollUntil(async () => {
    const a = await evaluate(cdpA, `state.activeCall === null`)
    const b = await evaluate(cdpB, `state.activeCall === null`)
    return a && b
  }, { timeoutMs: 12000, intervalMs: 600, label: 'activeCall null on both' })
}

async function acceptCallDialog (cdp, expectWord, who) {
  await pollUntil(async () => {
    return evaluate(cdp, `!document.querySelector('#appDialogModal')?.classList.contains('hidden')`)
  }, { timeoutMs: 20000, label: `${who} dialog visible` })
  const text = await evaluate(cdp, `document.querySelector('#appDialogMessage')?.textContent`)
  info(`${who} dialog: "${text}"`)
  await evaluate(cdp, `document.querySelector('#appDialogConfirm').click()`)
  return String(text || '').toLowerCase().includes(expectWord)
}

// ── Timing helpers ────────────────────────────────────────────────────────────

/**
 * Inject outbound + inbound signal hooks and a wireMediaConnection stream hook
 * into a browser. Resets window.__sigTimings to an empty array first so the
 * same browser can be re-instrumented between trials without reloading the page.
 */
async function injectTimingHooks (cdp) {
  await evaluate(cdp, `
    window.__sigTimings = []

    // Only wrap once — guard prevents double-wrapping across trials.
    if (!window.__sigHooksInstalled) {
      window.__sigHooksInstalled = true

      const _origSend = sendCallSignal
      const _hopDelay = window.__sigHopDelayMs || 0
      window.sendCallSignal = sendCallSignal = async function (payload) {
        const pj = payload?.pj || payload?.signal?.pj
        if (pj) window.__sigTimings.push({ dir: 'out', type: String(pj.type || ''), t: Date.now() })
        if (_hopDelay > 0) await new Promise(r => setTimeout(r, _hopDelay))
        return _origSend.apply(this, arguments)
      }

      const _origRoute = routeInboundPeerjsSignal
      window.routeInboundPeerjsSignal = routeInboundPeerjsSignal = function (sig) {
        const pj = sig?.pj
        if (pj) window.__sigTimings.push({ dir: 'in', type: String(pj.type || ''), t: Date.now() })
        return _origRoute.apply(this, arguments)
      }

      const _origWire = wireMediaConnection
      window.wireMediaConnection = wireMediaConnection = function (mc) {
        const origOn = mc.on.bind(mc)
        mc.on = function (event, handler) {
          if (event === 'stream') {
            return origOn(event, function (stream) {
              window.__sigTimings.push({ dir: 'stream', type: 'STREAM', t: Date.now() })
              return handler.apply(this, arguments)
            })
          }
          return origOn(event, handler)
        }
        return _origWire.apply(this, arguments)
      }
    }
  `)
}

/** Pull and parse the timing array from a browser. */
async function pullTimings (cdp) {
  const raw = await evaluate(cdp, `JSON.stringify(window.__sigTimings || [])`)
  return JSON.parse(raw || '[]')
}

/**
 * Match outbound frames from the initiator with inbound frames on the receiver
 * for the same PeerJS message type. Returns one { type, sentAt, receivedAt, ms }
 * entry per matched pair (first unmatched inbound of each type wins).
 * Both browsers run on the same machine so the clocks are directly comparable.
 */
function matchHops (sentTimings, receivedTimings) {
  const hops = []
  const usedIdx = new Set()
  for (const sent of sentTimings.filter(t => t.dir === 'out')) {
    const idx = receivedTimings.findIndex((r, i) =>
      !usedIdx.has(i) && r.dir === 'in' && r.type === sent.type && r.t >= sent.t
    )
    if (idx === -1) continue
    usedIdx.add(idx)
    const recv = receivedTimings[idx]
    hops.push({ type: sent.type, sentAt: sent.t, receivedAt: recv.t, ms: recv.t - sent.t })
  }
  return hops
}

/** Read the ICE candidate-pair RTT from RTCPeerConnection.getStats(). */
async function readIceRtt (cdp) {
  return evaluate(cdp, `
    (async () => {
      const p = [...(state.callParticipants?.values() || [])][0]
      if (!p?.peerConnection) return null
      const stats = await p.peerConnection.getStats()
      let rtt = null
      stats.forEach(r => {
        if (r.type === 'candidate-pair' && r.state === 'succeeded' && r.currentRoundTripTime != null) {
          rtt = Math.round(r.currentRoundTripTime * 1000)
        }
      })
      return rtt
    })()
  `)
}

/** Compute min, avg, max over an array of numbers. */
function stats (values) {
  if (!values.length) return { min: null, avg: null, max: null }
  const sorted = [...values].sort((a, b) => a - b)
  const avg = Math.round(values.reduce((s, v) => s + v, 0) / values.length)
  return { min: sorted[0], avg, max: sorted[sorted.length - 1] }
}

// ── Main ──────────────────────────────────────────────────────────────────────

const CHROME_PATH = findChrome()
const checks = []
const check  = (name, pass) => checks.push({ name, pass })
const TRIAL_COUNT = 3

async function run () {
  log('═══════════════════════════════════════════════════════════')
  log(' Quibble — Signaling Latency Benchmark')
  log(`   ${TRIAL_COUNT} trials, DM voice call, same-machine clocks`)
  log('═══════════════════════════════════════════════════════════')

  // ── Cleanup ─────────────────────────────────────────────────────────────────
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

  // ── DHT testnet ─────────────────────────────────────────────────────────────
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

  // ── Servers ──────────────────────────────────────────────────────────────────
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

  // ── Chrome ───────────────────────────────────────────────────────────────────
  step('Launching Chrome (Alice=9222, Bob=9223)')
  if (!CHROME_PATH || !fs.existsSync(CHROME_PATH)) {
    log('FAIL: Chrome not found. Set CHROME_PATH env var.'); await cleanup(devServer); process.exit(1)
  }
  const tmpA = path.join(os.tmpdir(), `quibble-lat-a-${Date.now()}`)
  const tmpB = path.join(os.tmpdir(), `quibble-lat-b-${Date.now()}`)
  fs.mkdirSync(tmpA, { recursive: true }); fs.mkdirSync(tmpB, { recursive: true })

  const isCI = process.env.CI === 'true'
  const flags = [
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required', '--no-first-run', '--no-default-browser-check',
    '--window-size=800,700',
    ...(isCI ? ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage'] : [])
  ]
  spawn(CHROME_PATH, [`--user-data-dir=${tmpA}`, '--remote-debugging-port=9222', '--window-position=0,100',   ...flags, 'http://127.0.0.1:3003'], { detached: true, stdio: 'ignore' }).unref()
  spawn(CHROME_PATH, [`--user-data-dir=${tmpB}`, '--remote-debugging-port=9223', '--window-position=820,100', ...flags, 'http://127.0.0.1:3004'], { detached: true, stdio: 'ignore' }).unref()
  await wait(4000)

  // ── CDP ──────────────────────────────────────────────────────────────────────
  step('Connecting Chrome DevTools Protocol')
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

  // Keep ICE as loopback so WebRTC setup is fast and signaling overhead is the
  // dominant variable — this is the most useful baseline for comparison.
  await evaluate(cdpA, `window.buildClientRtcConfig = () => ({ iceServers: [] })`)
  await evaluate(cdpB, `window.buildClientRtcConfig = () => ({ iceServers: [] })`)
  info('ICE overridden to loopback')

  const aliceKey = await evaluate(cdpA, 'state.identity?.publicKey')
  const bobKey   = await evaluate(cdpB, 'state.identity?.publicKey')
  info(`Alice: ${aliceKey?.slice(0, 16)}…   Bob: ${bobKey?.slice(0, 16)}…`)

  // ── Friend request + DM room ─────────────────────────────────────────────────
  step('Friend request: Alice → Bob → accept')
  await evaluate(cdpA, `send({ type: 'friend-request', targetKey: '${bobKey}', targetName: 'Bob' })`)
  await pollUntil(async () => evaluate(cdpB, `state.friendRequests.has('${aliceKey}')`), { timeoutMs: 20000, label: 'Bob receives request' })
  await evaluate(cdpB, `send({ type: 'friend-accept', targetKey: '${aliceKey}', targetName: 'Alice' })`)
  const dmRoomKey = await pollUntil(async () => evaluate(cdpA, `state.friends.get('${bobKey}')?.dmRoomKey`), { timeoutMs: 25000, label: 'dmRoomKey on Alice' })
  await pollUntil(async () => evaluate(cdpB, `state.friends.get('${aliceKey}')?.dmRoomKey`), { timeoutMs: 25000, label: 'dmRoomKey on Bob' })
  info(`DM room: ${dmRoomKey?.slice(0, 16)}…`)

  step('Selecting DM room on both sides')
  await evaluate(cdpA, `selectRoom('${dmRoomKey}')`)
  await evaluate(cdpB, `selectRoom('${dmRoomKey}')`)
  await pollUntil(async () => evaluate(cdpA, `state.rooms.get('${dmRoomKey}')?.writable`), { timeoutMs: 30000, label: 'Alice DM writable' })
  await pollUntil(async () => evaluate(cdpB, `state.rooms.get('${dmRoomKey}')?.writable`), { timeoutMs: 30000, label: 'Bob DM writable' })
  info('DM room writable on both sides')

  // ── Inject timing hooks (once — they persist across trials) ──────────────────
  step('Injecting timing hooks into both browsers')
  if (SIMULATE_LATENCY_MS > 0) {
    await evaluate(cdpA, `window.__sigHopDelayMs = ${SIMULATE_LATENCY_MS}`)
    await evaluate(cdpB, `window.__sigHopDelayMs = ${SIMULATE_LATENCY_MS}`)
    info(`Simulating ${SIMULATE_LATENCY_MS}ms hop delay on each outbound signal`)
  }
  await injectTimingHooks(cdpA)
  await injectTimingHooks(cdpB)
  info('Hooks installed')

  // ── Trials ───────────────────────────────────────────────────────────────────

  // Accumulated per-trial results
  const trialResults = []

  for (let trial = 1; trial <= TRIAL_COUNT; trial++) {
    log(`\n╔══════════════════════════════════════════════════╗`)
    log(`║  TRIAL ${trial} of ${TRIAL_COUNT}                                    ║`)
    log(`╚══════════════════════════════════════════════════╝`)

    // Reset timing arrays for this trial.
    await evaluate(cdpA, `window.__sigTimings = []`)
    await evaluate(cdpB, `window.__sigTimings = []`)
    await evaluate(cdpA, `state.settings.cameraEnabled = false`)
    await evaluate(cdpB, `state.settings.cameraEnabled = false`)

    // ── Start call (Alice) ────────────────────────────────────────────────────
    step(`[T${trial}] Alice starts voice call`)
    const callStartAt = Date.now()
    await evaluate(cdpA, `document.querySelector('#btnVoice').click()`)

    // ── Bob accepts ───────────────────────────────────────────────────────────
    step(`[T${trial}] Bob accepts call dialog`)
    const dialogOk = await acceptCallDialog(cdpB, 'voice', 'Bob')

    // ── Wait for WebRTC connected ─────────────────────────────────────────────
    step(`[T${trial}] Waiting for WebRTC connection`)
    const connStart = Date.now()
    const conn = await waitForWebRtcConnect(cdpA, cdpB, `trial ${trial}`)
    const connectedAt = Date.now()

    // ── Read ICE RTT from stats ───────────────────────────────────────────────
    const iceRttAlice = await readIceRtt(cdpA)
    const iceRttBob   = await readIceRtt(cdpB)
    info(`ICE RTT — Alice: ${iceRttAlice}ms  Bob: ${iceRttBob}ms`)

    // ── Pull timing arrays ────────────────────────────────────────────────────
    const aliceTimings = await pullTimings(cdpA)
    const bobTimings   = await pullTimings(cdpB)

    // Alice → Bob hops (Alice sent OFFER, Bob received it; Bob sent ANSWER, Alice received it)
    const aliceToBobHops = matchHops(
      aliceTimings.filter(t => t.dir === 'out'),
      bobTimings.filter(t => t.dir === 'in')
    )
    const bobToAliceHops = matchHops(
      bobTimings.filter(t => t.dir === 'out'),
      aliceTimings.filter(t => t.dir === 'in')
    )
    const allHops = [...aliceToBobHops, ...bobToAliceHops]

    const streamEvent = aliceTimings.find(t => t.type === 'STREAM') ||
                        bobTimings.find(t => t.type === 'STREAM')
    const timeToStream = streamEvent ? streamEvent.t - connStart : null
    const totalSetupMs = connectedAt - callStartAt

    // Log this trial's detail
    log(`\n  [T${trial}] Alice → Bob hops:`)
    for (const h of aliceToBobHops) info(`    ${h.type.padEnd(12)} ${h.ms} ms`)
    log(`  [T${trial}] Bob → Alice hops:`)
    for (const h of bobToAliceHops) info(`    ${h.type.padEnd(12)} ${h.ms} ms`)
    log(`  [T${trial}] Totals:`)
    info(`    Total setup (click → connected): ${totalSetupMs} ms`)
    info(`    Time-to-stream:                  ${timeToStream ?? 'n/a'} ms`)
    info(`    ICE RTT (Alice/Bob):             ${iceRttAlice ?? 'n/a'} / ${iceRttBob ?? 'n/a'} ms`)

    trialResults.push({
      trial,
      allHops,
      aliceToBobHops,
      bobToAliceHops,
      totalSetupMs,
      timeToStream,
      iceRttAlice,
      iceRttBob,
      connected: conn.aliceConnected && conn.bobConnected,
      dialogOk
    })

    // ── End call ──────────────────────────────────────────────────────────────
    step(`[T${trial}] Alice ends call`)
    await evaluate(cdpA, `document.querySelector('#btnCallStageEnd').click()`)
    await waitForCallEnd(cdpA, cdpB)

    // Wait for Autobase to settle between trials, then verify both sides are
    // fully clean before proceeding. Logs Bob's state so failures are diagnosable.
    await wait(2500)
    if (trial < TRIAL_COUNT) {
      const aliceReady = await evaluate(cdpA, `JSON.stringify({ activeCall: state.activeCall, activeRoom: state.activeRoom?.slice(0,12) })`)
      const bobReady   = await evaluate(cdpB, `JSON.stringify({ activeCall: state.activeCall, activeRoom: state.activeRoom?.slice(0,12) })`)
      info(`[T${trial}] Post-end Alice state: ${aliceReady}`)
      info(`[T${trial}] Post-end Bob state:   ${bobReady}`)
      if (JSON.parse(aliceReady).activeCall || JSON.parse(bobReady).activeCall) {
        info(`WARNING: activeCall not null after end — trial ${trial + 1} may fail`)
      }
    }
  }

  // ── Aggregate results ─────────────────────────────────────────────────────

  log('\n╔══════════════════════════════════════════════════════════════╗')
  log('║  AGGREGATE RESULTS                                           ║')
  log('╚══════════════════════════════════════════════════════════════╝')

  // Collect all hop latencies by frame type across trials.
  const hopsByType = {}
  for (const r of trialResults) {
    for (const h of r.allHops) {
      if (!hopsByType[h.type]) hopsByType[h.type] = []
      hopsByType[h.type].push(h.ms)
    }
  }

  log('\n  Per-frame-type hop latency (Autobase round-trip cost per message):')
  log('  ' + '─'.repeat(52))
  log('  Frame type   Min      Avg      Max      Samples')
  log('  ' + '─'.repeat(52))
  for (const [type, values] of Object.entries(hopsByType)) {
    const s = stats(values)
    log(`  ${type.padEnd(12)} ${String(s.min).padStart(5)} ms  ${String(s.avg).padStart(5)} ms  ${String(s.max).padStart(5)} ms  (n=${values.length})`)
  }

  const totalSetupStat = stats(trialResults.map(r => r.totalSetupMs))
  const timeToStreamStat = stats(trialResults.map(r => r.timeToStream).filter(v => v != null))
  const iceRttStat = stats([
    ...trialResults.map(r => r.iceRttAlice),
    ...trialResults.map(r => r.iceRttBob)
  ].filter(v => v != null))

  log('\n  End-to-end timings:')
  log('  ' + '─'.repeat(52))
  log(`  Total setup (click → connected)   min=${totalSetupStat.min}ms  avg=${totalSetupStat.avg}ms  max=${totalSetupStat.max}ms`)
  if (timeToStreamStat.avg != null)
    log(`  Time-to-stream (callPeer → stream) min=${timeToStreamStat.min}ms  avg=${timeToStreamStat.avg}ms  max=${timeToStreamStat.max}ms`)
  if (iceRttStat.avg != null)
    log(`  ICE media RTT (getStats)           min=${iceRttStat.min}ms  avg=${iceRttStat.avg}ms  max=${iceRttStat.max}ms`)

  if (iceRttStat.avg != null && Object.keys(hopsByType).length > 0) {
    const worstHopAvg = Math.max(...Object.values(hopsByType).map(v => stats(v).avg))
    const overhead = worstHopAvg - iceRttStat.avg
    log(`\n  Signaling overhead vs. media RTT: worst hop avg (${worstHopAvg}ms) − ICE RTT avg (${iceRttStat.avg}ms) = ${overhead}ms`)
    log('  A positive number means signaling is slower than the network can support.')
  }

  // ── Checks ────────────────────────────────────────────────────────────────

  const allConnected  = trialResults.every(r => r.connected)
  const allDialogsOk  = trialResults.every(r => r.dialogOk)
  const offerHops     = hopsByType['OFFER'] || []
  const worstHopMs    = Object.values(hopsByType).flat().reduce((m, v) => Math.max(m, v), 0)

  check('All trials: WebRTC connected on both sides',   allConnected)
  check('All trials: Bob saw incoming call dialog',     allDialogsOk)
  check('OFFER hop measured in at least one trial',     offerHops.length > 0)
  check('Worst single hop < 5000 ms',                   worstHopMs < 5000)
  check('Average total setup < 10000 ms',               totalSetupStat.avg != null && totalSetupStat.avg < 10000)

  // ── Test results ──────────────────────────────────────────────────────────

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
  log('\nPASS: Signaling latency benchmark complete.')
  process.exit(0)
}

run().catch(async (err) => {
  log(`FAIL: ${err.message}\n${err.stack}`)
  process.exit(1)
})
