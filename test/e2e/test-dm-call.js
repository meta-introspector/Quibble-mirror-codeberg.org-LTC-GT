/**
 * E2E test: DM call between Alice and Bob.
 *
 * Flow:
 *   1. Two servers (3003, 3004) on a local DHT testnet
 *   2. Two Chrome instances, onboard Alice and Bob
 *   3. Friend handshake → DM room writable on both sides
 *   4. Alice starts voice call → assert activeCall set
 *   5. Bob accepts dialog → assert WebRTC connected
 *   6. Alice ends call → assert cleanup on both sides
 *
 * Run: node scripts/test-dm-call.js
 * Exit codes: 0 = pass, 1 = fail
 */

import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

import {
  log, step, info, dump,
  wait, evaluate, pollUntil,
  findChrome, launchChrome, connectCDP, enableCDP,
  startTestnet, startDualServers, makeCleanup, killLeftovers,
  onboard, overrideIce,
  makeChecks
} from './lib/harness.js'

import {
  dumpCallState, localTrackStatus,
  waitForWebRtcConnect, waitForCallEnd, acceptCallDialog
} from './lib/call-helpers.js'

import { setupFriends } from './lib/friends.js'

async function run () {
  log('═══════════════════════════════════════════════════════════')
  log(' Quibble — DM Call E2E Test')
  log('═══════════════════════════════════════════════════════════')

  const { check, printResults } = makeChecks()

  step('Cleanup leftovers')
  await killLeftovers()

  step('Local DHT testnet')
  const testnet = await startTestnet()

  step('Dev:dual servers (3003 & 3004)')
  const devServer = await startDualServers()
  const cleanup = makeCleanup(devServer, testnet)
  process.on('SIGINT',  async () => { await cleanup(); process.exit(1) })
  process.on('SIGTERM', async () => { await cleanup(); process.exit(1) })

  step('Chrome (Alice=9222, Bob=9223)')
  const chromePath = findChrome()
  if (!chromePath || !fs.existsSync(chromePath)) {
    log('FAIL: Chrome not found. Set CHROME_PATH env var.')
    await cleanup(); process.exit(1)
  }
  const tmpA = path.join(os.tmpdir(), `quibble-dm-a-${Date.now()}`)
  const tmpB = path.join(os.tmpdir(), `quibble-dm-b-${Date.now()}`)
  fs.mkdirSync(tmpA, { recursive: true })
  fs.mkdirSync(tmpB, { recursive: true })
  launchChrome(chromePath, { port: 9222, url: 'http://127.0.0.1:3003', userDataDir: tmpA, position: '0,0' })
  launchChrome(chromePath, { port: 9223, url: 'http://127.0.0.1:3004', userDataDir: tmpB, position: '1040,0' })

  step('CDP connection')
  let cdpA, cdpB
  try {
    ;[cdpA, cdpB] = await Promise.all([connectCDP(9222), connectCDP(9223)])
  } catch (err) {
    log(`FAIL: ${err.message}`); await cleanup(); process.exit(1)
  }
  await enableCDP(cdpA, { label: 'Alice' })
  await enableCDP(cdpB, { label: 'Bob' })

  step('Onboarding Alice and Bob')
  const [aliceKey, bobKey] = await Promise.all([
    onboard(cdpA, 'Alice', 'alice'),
    onboard(cdpB, 'Bob', 'bob')
  ])
  info(`Alice: ${aliceKey?.slice(0, 16)}…`)
  info(`Bob:   ${bobKey?.slice(0, 16)}…`)
  await overrideIce(cdpA, cdpB)

  step('Friend handshake + DM room')
  const dmRoomKey = await setupFriends(cdpA, cdpB, { aliceKey, bobKey })

  await evaluate(cdpA, `state.settings.cameraEnabled = false`)
  await evaluate(cdpB, `state.settings.cameraEnabled = false`)

  // ── Call ───────────────────────────────────────────────────────────────────

  step('Alice clicks #btnVoice')
  await evaluate(cdpA, `document.querySelector('#btnVoice').click()`)
  await pollUntil(
    () => evaluate(cdpA, `Boolean(state.activeCall)`),
    { timeoutMs: 10000, label: 'Alice activeCall set' }
  )
  info('Alice activeCall set')
  await dumpCallState(cdpA, 'Alice (post-click)')

  step('Bob receives dialog and accepts')
  let dialog = null
  try {
    dialog = await acceptCallDialog(cdpB, 'Bob', { expectWord: 'voice', timeoutMs: 30000 })
    check('Bob received incoming call dialog', true)
  } catch (err) {
    info(`Bob dialog failed: ${err.message}`)
    check('Bob received incoming call dialog', false)
  }

  if (!dialog) {
    check('Alice WebRTC connected', false)
    check('Bob WebRTC connected', false)
    await cleanup()
    const failed = printResults()
    process.exit(failed > 0 ? 1 : 0)
  }

  step('Waiting for WebRTC connection')
  const conn = await waitForWebRtcConnect(cdpA, cdpB)
  await dumpCallState(cdpA, 'Alice (connected)')
  await dumpCallState(cdpB, 'Bob (connected)')

  step('Verify local tracks (voice-only)')
  const aliceTrack = await localTrackStatus(cdpA)
  const bobTrack   = await localTrackStatus(cdpB)
  dump('Alice local video track', aliceTrack)
  dump('Bob local video track',   bobTrack)

  step('Alice ends call')
  await evaluate(cdpA, `document.querySelector('#btnCallStageEnd').click()`)
  await waitForCallEnd(cdpA, cdpB)
  await wait(500)

  step('Post-cleanup state')
  const aliceEnd      = await dumpCallState(cdpA, 'Alice (end)')
  const bobEnd        = await dumpCallState(cdpB, 'Bob (end)')
  const aliceMediaEnd = await evaluate(cdpA, `state.localMedia`)
  const bobMediaEnd   = await evaluate(cdpB, `state.localMedia`)

  // ── Assertions ──────────────────────────────────────────────────────────────

  check('Dialog contained "voice"',                Boolean(dialog?.hasExpectedWord))
  check('Alice WebRTC connected',                  conn.aliceConnected)
  check('Bob WebRTC connected',                    conn.bobConnected)
  check('Alice local video is dummy (voice-only)', Boolean(aliceTrack?.isDummy))
  check('Alice local video disabled (voice-only)', aliceTrack?.enabled === false)
  check('Bob local video is dummy (voice-only)',   Boolean(bobTrack?.isDummy))
  check('Bob local video disabled (voice-only)',   bobTrack?.enabled === false)
  check('Alice callParticipants empty after end',  aliceEnd.callParticipantsCount === 0)
  check('Bob callParticipants empty after end',    bobEnd.callParticipantsCount === 0)
  check('Alice localMedia null after end',         aliceMediaEnd === null)
  check('Bob localMedia null after end',           bobMediaEnd === null)

  // ── Results ─────────────────────────────────────────────────────────────────

  await cleanup()
  const failed = printResults()
  process.exit(failed > 0 ? 1 : 0)
}

run().catch(async err => {
  log(`\nFATAL: ${err.message}`)
  process.exit(1)
})
