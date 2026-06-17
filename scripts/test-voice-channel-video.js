/**
 * E2E test: persistent voice channel with dynamic video activation.
 * Verifies that voice channels are audio-only by default, but show the call stage when camera is toggled.
 *
 * Run: node scripts/test-voice-channel-video.js
 *
 * Exit codes: 0 = PASS, 1 = FAIL
 */

import { spawn, execSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import CDP from 'chrome-remote-interface';

function findChrome () {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  if (process.platform === 'darwin') {
    return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  }
  for (const name of ['google-chrome-stable', 'google-chrome', 'chromium-browser', 'chromium']) {
    try { return execSync(`which ${name}`, { encoding: 'utf8' }).trim(); } catch {}
  }
  return null;
}

const CHROME_PATH = findChrome();

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function log(msg) {
  process.stdout.write(`[${new Date().toISOString().slice(11, 23)}] ${msg}\n`);
}

async function pollUntil(fn, { timeoutMs = 15000, intervalMs = 500, label = '' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await fn();
    if (result) return result;
    await wait(intervalMs);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function evaluate(cdp, expression) {
  const res = await cdp.Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) {
    throw new Error(`CDP evaluate error: ${res.exceptionDetails?.exception?.description || res.exceptionDetails.text}`);
  }
  return res.result?.value;
}

async function run() {
  log('=== Quibble Voice Channel Video E2E Test ===\n');

  // ── Step 1: Clean up leftover processes ─────────────────────────────────
  log('Step 1: Cleaning up leftover processes...');
  try {
    const pids = execSync('lsof -t -i :3003 -i :3004 -i :9222 -i :9223', { encoding: 'utf8' })
      .trim().split('\n').filter(Boolean);
    for (const pid of pids) {
      try { process.kill(Number(pid), 'SIGKILL'); } catch {}
    }
  } catch {}
  try { execSync('pkill -9 -f "remote-debugging-port=9222"', { stdio: 'ignore' }); } catch {}
  try { execSync('pkill -9 -f "remote-debugging-port=9223"', { stdio: 'ignore' }); } catch {}
  try { execSync('pkill -9 -f "dev-dual"', { stdio: 'ignore' }); } catch {}
  try { execSync('pkill -9 -f "dist/server/server.js"', { stdio: 'ignore' }); } catch {}

  // Wait for OS to release file locks
  await wait(1000);

  const devDir = path.resolve('.quibble-dev');
  if (fs.existsSync(devDir)) {
    fs.rmSync(devDir, { recursive: true, force: true });
    log('  Removed stale .quibble-dev storage.');
  }

  // ── Step 2: Local DHT testnet ────────────────────────────────────────────
  log('Step 2: Starting local DHT testnet...');
  let testnet = null;
  try {
    const { default: createTestnet } = await import('hyperdht/testnet.js');
    testnet = await createTestnet(3);
    process.env.QUIBBLE_DHT_BOOTSTRAP = JSON.stringify(testnet.bootstrap);
    log(`  DHT bootstrap: ${JSON.stringify(testnet.bootstrap)}`);
  } catch (err) {
    log(`  WARNING: local DHT testnet unavailable (${err.message}), falling back to public DHT`);
  }

  const cleanup = async (devServer) => {
    log('Shutting down servers and testnet...');
    try {
      if (devServer) devServer.kill('SIGKILL');
    } catch {}
    try { execSync('pkill -9 -f "remote-debugging-port=9222"', { stdio: 'ignore' }); } catch {}
    try { execSync('pkill -9 -f "remote-debugging-port=9223"', { stdio: 'ignore' }); } catch {}
    try { execSync('pkill -9 -f "dev-dual"', { stdio: 'ignore' }); } catch {}
    try { execSync('pkill -9 -f "dist/server/server.js"', { stdio: 'ignore' }); } catch {}
    if (testnet) { try { await testnet.destroy(); } catch {} }
  };

  // ── Step 3: Start dual dev servers ──────────────────────────────────────
  log('Step 3: Launching dev:dual servers (ports 3003 & 3004)...');
  const devServer = spawn('pnpm', ['run', 'dev:dual'], { stdio: 'pipe' });

  process.on('SIGINT', async () => { await cleanup(devServer); process.exit(1); });
  process.on('SIGTERM', async () => { await cleanup(devServer); process.exit(1); });

  let serverAReady = false, serverBReady = false;
  devServer.stdout.on('data', (data) => {
    const text = data.toString();
    if (text.includes('3003')) serverAReady = true;
    if (text.includes('3004')) serverBReady = true;
    process.stdout.write(`  [server] ${text}`);
  });
  devServer.stderr.on('data', (data) => {
    process.stderr.write(`  [server err] ${data.toString()}`);
  });

  try {
    await pollUntil(() => serverAReady && serverBReady, { timeoutMs: 30000, intervalMs: 1000, label: 'servers on 3003+3004' });
  } catch {
    log('FAIL: servers did not start within 30s');
    await cleanup(devServer);
    process.exit(1);
  }
  log('  Servers ready.');

  // ── Step 4: Launch Chrome instances ─────────────────────────────────────
  log('Step 4: Launching Chrome for Alice (9222) and Bob (9223)...');

  if (!CHROME_PATH || !fs.existsSync(CHROME_PATH)) {
    log(`FAIL: Chrome not found. Tried google-chrome-stable, google-chrome, chromium-browser, chromium. Set CHROME_PATH env var to override.`);
    await cleanup(devServer);
    process.exit(1);
  }

  const tmpA = path.join(os.tmpdir(), `quibble-voice-video-test-a-${Date.now()}`);
  const tmpB = path.join(os.tmpdir(), `quibble-voice-video-test-b-${Date.now()}`);
  fs.mkdirSync(tmpA, { recursive: true });
  fs.mkdirSync(tmpB, { recursive: true });

  const isCI = process.env.CI === 'true';
  const chromeFlags = [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=800,700',
    ...(isCI ? ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage'] : []),
  ];

  const chromeA = spawn(CHROME_PATH, [
    `--user-data-dir=${tmpA}`, '--remote-debugging-port=9222',
    '--window-position=0,100', ...chromeFlags, 'http://127.0.0.1:3003'
  ], { detached: true, stdio: 'ignore' });
  chromeA.unref();

  const chromeB = spawn(CHROME_PATH, [
    `--user-data-dir=${tmpB}`, '--remote-debugging-port=9223',
    '--window-position=820,100', ...chromeFlags, 'http://127.0.0.1:3004'
  ], { detached: true, stdio: 'ignore' });
  chromeB.unref();

  await wait(6000); // Chrome needs a moment to open its debugger port

  // ── Step 5: Connect CDP ──────────────────────────────────────────────────
  log('Step 5: Connecting Chrome DevTools Protocol...');
  let cdpA, cdpB;
  try {
    // Retry CDP connection up to 10s — Chrome sometimes takes longer on first launch
    const connectWithRetry = async (port) => {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        try { return await CDP({ port }); } catch {}
        await wait(1000);
      }
      throw new Error(`CDP port ${port} did not open within 10s`);
    };
    cdpA = await connectWithRetry(9222);
    cdpB = await connectWithRetry(9223);
  } catch (err) {
    log(`FAIL: CDP connection failed — ${err.message}`);
    await cleanup(devServer);
    process.exit(1);
  }

  await cdpA.Runtime.enable();
  await cdpA.Page.enable();
  await cdpB.Runtime.enable();
  await cdpB.Page.enable();

  cdpA.Runtime.consoleAPICalled(({ args }) => {
    const text = args.map(a => a.value || a.description || '').join(' ');
    if (text.trim()) log(`  [Alice] ${text}`);
  });
  cdpB.Runtime.consoleAPICalled(({ args }) => {
    const text = args.map(a => a.value || a.description || '').join(' ');
    if (text.trim()) log(`  [Bob] ${text}`);
  });

  // ── Step 6: Onboarding ───────────────────────────────────────────────────
  log('Step 6: Onboarding Alice and Bob...');

  // Wait for the setup modal to appear — confirms we're connected to a fresh Chrome instance.
  // If this times out it means an old Chrome (already onboarded) is on the debug port.
  try {
    await pollUntil(async () => await evaluate(cdpA, `Boolean(document.querySelector('#setupFullName'))`), { timeoutMs: 12000, label: 'Alice setup modal' });
    await pollUntil(async () => await evaluate(cdpB, `Boolean(document.querySelector('#setupFullName'))`), { timeoutMs: 12000, label: 'Bob setup modal' });
  } catch {
    log('FAIL: Setup modal did not appear — stale Chrome instance may be in use. Kill all Chrome processes and retry.');
    await cleanup(devServer);
    process.exit(1);
  }

  const onboardExpression = (name, username) => `
    (() => {
      const n = document.querySelector('#setupFullName');
      const u = document.querySelector('#setupUsername');
      const s = document.querySelector('#setupSubmit');
      if (!n || !u || !s) return 'modal-missing';
      n.value = '${name}'; u.value = '${username}';
      n.dispatchEvent(new Event('input', { bubbles: true }));
      u.dispatchEvent(new Event('input', { bubbles: true }));
      s.click();
      return 'ok';
    })()
  `;

  const aliceOnboard = await evaluate(cdpA, onboardExpression('Alice', 'alice'));
  const bobOnboard = await evaluate(cdpB, onboardExpression('Bob', 'bob'));
  log(`  Alice onboard: ${aliceOnboard}, Bob onboard: ${bobOnboard}`);

  await wait(1500);
  // Dismiss seed backup modals if they appear
  await evaluate(cdpA, `document.querySelector('#btnSeedBackupContinue')?.click()`);
  await evaluate(cdpB, `document.querySelector('#btnSeedBackupContinue')?.click()`);
  await wait(1500);

  // Override ICE configuration to use local loopback only (empty iceServers)
  await evaluate(cdpA, `window.buildClientRtcConfig = () => ({ iceServers: [] })`);
  await evaluate(cdpB, `window.buildClientRtcConfig = () => ({ iceServers: [] })`);
  log('  Overrode WebRTC ICE configuration to optimize loopback connection.');

  // ── Step 7: Create room on Alice ─────────────────────────────────────────
  log('Step 7: Alice creates a room...');
  await evaluate(cdpA, `send({ type: 'create-room', name: 'Voice Stage Room', emoji: '🎙️' })`);

  let roomKey, inviteLink;
  try {
    roomKey = await pollUntil(
      async () => await evaluate(cdpA, 'state.activeRoom'),
      { timeoutMs: 15000, label: 'Alice activeRoom' }
    );
    inviteLink = await evaluate(cdpA, `state.rooms.get('${roomKey}')?.link`);
  } catch {
    log('FAIL: Alice room was not created within timeout.');
    await cleanup(devServer);
    process.exit(1);
  }

  if (!inviteLink) {
    log('FAIL: No invite link obtained from Alice room.');
    await cleanup(devServer);
    process.exit(1);
  }
  log(`  Room key:    ${roomKey}`);
  log(`  Invite link: ${inviteLink}`);

  // ── Step 8: Bob joins room ───────────────────────────────────────────────
  log('Step 8: Bob joins room...');
  await evaluate(cdpB, `send({ type: 'join-room', link: '${inviteLink}' })`);

  try {
    await pollUntil(
      async () => await evaluate(cdpB, `state.rooms.has('${roomKey}')`),
      { timeoutMs: 20000, label: 'Bob room sync' }
    );
  } catch {
    log('FAIL: Bob did not sync room within timeout.');
    await cleanup(devServer);
    process.exit(1);
  }
  log('  Bob synced room.');

  await evaluate(cdpB, `selectRoom('${roomKey}')`);
  
  // Wait for Bob's room to become writable (Alice granted writer access)
  try {
    await pollUntil(
      async () => await evaluate(cdpB, `state.rooms.get('${roomKey}')?.writable`),
      { timeoutMs: 30000, label: "Bob room writable" }
    );
  } catch {
    log('FAIL: Bob room never became writable — writer grant did not propagate.');
    await cleanup(devServer);
    process.exit(1);
  }
  log('  Bob room is writable.');

  // ── Step 8.5: Verify voice channel is empty initially ────────────────────
  log('Step 8.5: Verifying voice channel is empty initially...');
  const aliceInitialParticipants = await evaluate(cdpA, `document.querySelectorAll('.voice-participant-name').length`);
  const bobInitialParticipants   = await evaluate(cdpB, `document.querySelectorAll('.voice-participant-name').length`);
  log(`  Initial participant count: Alice=${aliceInitialParticipants}, Bob=${bobInitialParticipants}`);

  // ── Step 9: Alice starts voice call ─────────────────────────────────────
  log('Step 9: Alice starts voice channel call...');
  await evaluate(cdpA, `startCall('voice', { inlineChannelUi: true, channelId: 'voice-general' })`);

  // Wait for Alice call-start to be tracked on Bob's side
  let activeCallId = null;
  try {
    activeCallId = await pollUntil(
      async () => {
        return await evaluate(cdpB, `
          (() => {
            const msgs = state.messagesByRoom.get('${roomKey}') || [];
            const found = msgs.find(m => m.type === 'system' && m.action === 'call-start' && m.data?.channelId === 'voice-general');
            return found ? found.data.callId : null;
          })()
        `);
      },
      { timeoutMs: 15000, label: 'Bob sees call-start message' }
    );
  } catch {
    log('  WARNING: Bob did not see Alice call-start in room history; using fallback callId.');
    activeCallId = await evaluate(cdpA, `state.activeCall?.id`);
  }

  // Verify voice channel participant list before Bob joins
  await wait(1000);
  const aliceHtml = await evaluate(cdpA, `document.querySelector('#voiceChannelList').innerHTML`);
  const bobHtml = await evaluate(cdpB, `document.querySelector('#voiceChannelList').innerHTML`);
  log(`  Alice voice channel list HTML: \n${aliceHtml}`);
  log(`  Bob voice channel list HTML:   \n${bobHtml}`);

  // Sidebar voice participant list uses .voice-participant-name spans
  const aliceParticipantCountPre = await evaluate(cdpA, `document.querySelectorAll('.voice-participant-name').length`);
  const bobParticipantCountPre   = await evaluate(cdpB, `document.querySelectorAll('.voice-participant-name').length`);
  const aliceSeeSelfPre = aliceParticipantCountPre >= 1;
  const aliceSeeBobPre  = aliceParticipantCountPre > 1;
  const bobSeeAlicePre  = bobParticipantCountPre > 0;
  const bobSeeSelfPre   = bobParticipantCountPre > 1;

  log(`  Pre-join UI check (participant counts: Alice=${aliceParticipantCountPre}, Bob=${bobParticipantCountPre}):`);
  log(`    Alice sees self in sidebar: ${aliceSeeSelfPre} (expected: true)`);
  log(`    Alice sees Bob in sidebar:  ${aliceSeeBobPre} (expected: false)`);
  log(`    Bob sees Alice in sidebar:  ${bobSeeAlicePre} (expected: false)`);
  log(`    Bob sees self in sidebar:   ${bobSeeSelfPre} (expected: false)`);

  // ── Step 10: Bob joins voice channel ────────────────────────────────────
  log('Step 10: Bob joins the voice channel...');
  await evaluate(cdpB, `
    joinCall('${activeCallId}', 'voice', 'voice-general', { scope: 'voice', inlineChannelUi: true })
  `);

  // Verify voice channel participant list after Bob joins
  await wait(1000);
  const aliceParticipantCountPost = await evaluate(cdpA, `document.querySelectorAll('.voice-participant-name').length`);
  const bobParticipantCountPost   = await evaluate(cdpB, `document.querySelectorAll('.voice-participant-name').length`);
  const aliceSeeSelfPost = aliceParticipantCountPost >= 1;
  const aliceSeeBobPost  = aliceParticipantCountPost >= 2;
  const bobSeeAlicePost  = bobParticipantCountPost >= 1;
  const bobSeeSelfPost   = bobParticipantCountPost >= 2;

  log(`  Post-join UI check (participant counts: Alice=${aliceParticipantCountPost}, Bob=${bobParticipantCountPost}):`);
  log(`    Alice sees self in sidebar: ${aliceSeeSelfPost} (expected: true)`);
  log(`    Alice sees Bob in sidebar:  ${aliceSeeBobPost} (expected: true)`);
  log(`    Bob sees Alice in sidebar:  ${bobSeeAlicePost} (expected: true)`);
  log(`    Bob sees self in sidebar:   ${bobSeeSelfPost} (expected: true)`);

  const aliceCallId = await evaluate(cdpA, `state.activeCall?.id`);
  const bobCallId = await evaluate(cdpB, `state.activeCall?.id`);
  log(`  Alice Call ID: ${aliceCallId}`);
  log(`  Bob Call ID:   ${bobCallId}`);
  if (aliceCallId === bobCallId) {
    log(`  [✓] Alice and Bob joined the SAME Call ID: ${aliceCallId}`);
  } else {
    log(`  [FAIL] Call IDs do not match! Alice: ${aliceCallId}, Bob: ${bobCallId}`);
  }

  // Fetch peer IDs now that both are in the call
  const aliceKey = await evaluate(cdpA, `getLocalPeerId()`);
  const bobKey   = await evaluate(cdpB, `getLocalPeerId()`);
  log(`  Alice peer ID: ${aliceKey}`);
  log(`  Bob peer ID:   ${bobKey}`);

  // ── Step 11: Wait for WebRTC PeerConnection to connect ──────────────────
  log('Step 11: Waiting for WebRTC PeerConnection to reach "connected"...');
  let aliceConnected = false, bobConnected = false;

  try {
    await pollUntil(async () => {
      const aliceState = await evaluate(cdpA, `[...state.peerConnections.values()][0]?.connectionState`);
      const bobState   = await evaluate(cdpB, `[...state.peerConnections.values()][0]?.connectionState`);
      aliceConnected = aliceState === 'connected';
      bobConnected   = bobState   === 'connected';
      return aliceConnected && bobConnected;
    }, { timeoutMs: 25000, intervalMs: 1000, label: 'both peers connected' });
  } catch (err) {
    log('  WARNING: PeerConnection did not reach "connected" within 25s.');
  }
  await wait(500);

  // Baseline: both stage and videoGrid should be hidden (voice-only inline mode)
  const aliceStageHidden   = await evaluate(cdpA, `document.querySelector('#callStage').classList.contains('hidden')`);
  const bobStageHidden     = await evaluate(cdpB, `document.querySelector('#callStage').classList.contains('hidden')`);
  const aliceGridHiddenPre = await evaluate(cdpA, `document.querySelector('#videoGrid').classList.contains('hidden')`);
  const bobGridHiddenPre   = await evaluate(cdpB, `document.querySelector('#videoGrid').classList.contains('hidden')`);
  log(`  Baseline: callStage hidden  Alice=${aliceStageHidden}, Bob=${bobStageHidden}`);
  log(`  Baseline: videoGrid hidden  Alice=${aliceGridHiddenPre}, Bob=${bobGridHiddenPre}`);

  // ── Step 12: Alice enables camera — Bob should see video without touching his own ──
  log('Step 12: Alice toggles camera ON (Bob does nothing)...');
  await evaluate(cdpA, `toggleGlobalCamera()`);

  // ── Scenario A: Alice enables camera — Bob should see video WITHOUT touching his own ──
  log('  Waiting for videoGrid to appear on both sides...');
  let aliceStageVisible = false, bobStageVisible = false;
  let aliceGridVisible = false,  bobGridVisible  = false;
  try {
    await pollUntil(async () => {
      aliceStageVisible = await evaluate(cdpA, `!document.querySelector('#callStage').classList.contains('hidden')`);
      bobStageVisible   = await evaluate(cdpB, `!document.querySelector('#callStage').classList.contains('hidden')`);
      aliceGridVisible  = await evaluate(cdpA, `!document.querySelector('#videoGrid').classList.contains('hidden')`);
      bobGridVisible    = await evaluate(cdpB, `!document.querySelector('#videoGrid').classList.contains('hidden')`);
      log(`    callStage: Alice=${aliceStageVisible} Bob=${bobStageVisible} | videoGrid: Alice=${aliceGridVisible} Bob=${bobGridVisible}`);
      return aliceGridVisible && bobGridVisible;
    }, { timeoutMs: 10000, intervalMs: 1000, label: 'videoGrid visible on both sides' });
  } catch {
    log('  videoGrid did not reveal on both sides within timeout — continuing to collect results.');
  }

  await wait(2000);

  const aliceVoiceStageHiddenA = await evaluate(cdpA, `document.getElementById('voiceChannelStage')?.classList.contains('hidden') ?? true`);
  const bobVoiceStageHiddenA   = await evaluate(cdpB, `document.getElementById('voiceChannelStage')?.classList.contains('hidden') ?? true`);

  const aliceVideoInfo = await evaluate(cdpA, `
    (() => {
      const el = document.querySelector('#localVideo');
      return el ? { srcObject: Boolean(el.srcObject), hidden: el.classList.contains('hidden'), width: el.videoWidth } : null;
    })()`);

  const bobVideoInfoA = await evaluate(cdpB, `
    (() => {
      const el = document.querySelector('#remoteVideos video');
      if (!el) return null;
      return { srcObject: Boolean(el.srcObject), width: el.videoWidth, height: el.videoHeight, paused: el.paused };
    })()`);

  log(`  Scenario A results:`);
  log(`    callStage visible  — Alice: ${aliceStageVisible}, Bob: ${bobStageVisible}`);
  log(`    videoGrid visible  — Alice: ${aliceGridVisible},  Bob: ${bobGridVisible}`);
  log(`    voiceChannelStage hidden — Alice: ${aliceVoiceStageHiddenA}, Bob: ${bobVoiceStageHiddenA}`);
  log(`    Alice localVideo: ${JSON.stringify(aliceVideoInfo)}`);
  log(`    Bob remoteVideo:  ${JSON.stringify(bobVideoInfoA)}`);

  // ── Scenario B: Bob also enables camera — both should see each other ──────
  log('\nStep 13 (Scenario B): Bob enables camera too...');
  await evaluate(cdpB, `toggleGlobalCamera()`);
  await wait(3000);

  const aliceRemoteVideoB = await evaluate(cdpA, `
    (() => {
      const el = document.querySelector('#remoteVideos video');
      return el ? { srcObject: Boolean(el.srcObject), width: el.videoWidth } : null;
    })()`);
  const bobLocalVideoB = await evaluate(cdpB, `
    (() => {
      const el = document.querySelector('#localVideo');
      return el ? { srcObject: Boolean(el.srcObject), hidden: el.classList.contains('hidden'), width: el.videoWidth } : null;
    })()`);

  log(`  Scenario B: Alice sees Bob remote video: ${JSON.stringify(aliceRemoteVideoB)}`);
  log(`  Scenario B: Bob local video:             ${JSON.stringify(bobLocalVideoB)}`);

  // ── Scenario C: Alice disables camera — Bob's camera still active ─────────
  log('\nStep 14 (Scenario C): Alice turns camera OFF (Bob still on)...');
  await evaluate(cdpA, `toggleGlobalCamera()`);
  await wait(2000);

  const aliceGridAfterOff = await evaluate(cdpA, `!document.querySelector('#videoGrid').classList.contains('hidden')`);
  const bobGridAfterOff   = await evaluate(cdpB, `!document.querySelector('#videoGrid').classList.contains('hidden')`);
  const aliceLocalHidden  = await evaluate(cdpA, `document.querySelector('#localVideo')?.classList.contains('hidden') ?? true`);

  log(`  Scenario C: videoGrid still visible — Alice: ${aliceGridAfterOff}, Bob: ${bobGridAfterOff}`);
  log(`  Scenario C: Alice local video hidden: ${aliceLocalHidden}`);

  // ── Scenario D: Both cameras off — return to voice-only mode ─────────────
  log('\nStep 15 (Scenario D): Bob turns camera OFF — both cameras off...');
  await evaluate(cdpB, `toggleGlobalCamera()`);
  await wait(2000);

  const aliceGridBothOff = await evaluate(cdpA, `!document.querySelector('#videoGrid').classList.contains('hidden')`);
  const bobGridBothOff   = await evaluate(cdpB, `!document.querySelector('#videoGrid').classList.contains('hidden')`);
  const aliceStageBothOff = await evaluate(cdpA, `document.querySelector('#callStage').classList.contains('hidden')`);
  const bobStageBothOff   = await evaluate(cdpB, `document.querySelector('#callStage').classList.contains('hidden')`);

  log(`  Scenario D: videoGrid hidden   — Alice: ${!aliceGridBothOff}, Bob: ${!bobGridBothOff}`);
  log(`  Scenario D: callStage hidden   — Alice: ${aliceStageBothOff}, Bob: ${bobStageBothOff}`);

  // ── Scenario E: Channel navigation while in voice call ────────────────────
  log('\nStep 16 (Scenario E): Alice switches to a text channel while in the voice call...');
  const textChannelId = await evaluate(cdpA, `
    (() => {
      const channels = state.channelsByRoom.get(state.activeRoom);
      return (channels?.text || [])[0]?.id || 'general';
    })()`);
  log(`  Switching Alice to text channel: ${textChannelId}`);

  await evaluate(cdpA, `
    state.activeTextChannelByRoom.set(state.activeRoom, '${textChannelId}');
    if (typeof renderChannelLists === 'function') renderChannelLists();
  `);
  await wait(1000);

  const aliceCallStillActive = await evaluate(cdpA, `Boolean(state.activeCall)`);
  const alicePeerCount       = await evaluate(cdpA, `state.peerConnections.size`);
  log(`  Alice call still active: ${aliceCallStillActive} (expected: true)`);
  log(`  Alice peer connections:  ${alicePeerCount} (expected: 1)`);

  // Alice re-enables camera while viewing text channel
  log('  Alice enables camera while viewing text channel...');
  await evaluate(cdpA, `toggleGlobalCamera()`);
  await wait(3000);

  const bobGridAfterChannelSwitch = await evaluate(cdpB, `!document.querySelector('#videoGrid').classList.contains('hidden')`);
  const bobVideoAfterSwitch = await evaluate(cdpB, `
    (() => {
      const el = document.querySelector('#remoteVideos video');
      return el ? { srcObject: Boolean(el.srcObject), width: el.videoWidth } : null;
    })()`);

  log(`  Bob videoGrid visible after Alice channel switch + camera: ${bobGridAfterChannelSwitch}`);
  log(`  Bob remote video after switch: ${JSON.stringify(bobVideoAfterSwitch)}`);

  // Alice goes back to the voice channel
  await evaluate(cdpA, `toggleGlobalCamera()`); // off
  await wait(1000);

  // ── Scenario F: Page refresh — peer cleanup ───────────────────────────────
  log('\nStep 17 (Scenario F): Bob refreshes — Alice should see him drop from voice stage...');
  await cdpB.Page.reload();
  await wait(4000);
  await cdpB.Runtime.enable();
  await cdpB.Page.enable();
  await evaluate(cdpB, `window.buildClientRtcConfig = () => ({ iceServers: [] })`);

  await pollUntil(async () => await evaluate(cdpB, 'Boolean(state.identity?.publicKey)'), { timeoutMs: 15000, label: 'Bob identity after reload' });
  await pollUntil(async () => await evaluate(cdpB, `state.rooms.has('${roomKey}')`), { timeoutMs: 20000, label: 'Bob room sync after reload' });
  await evaluate(cdpB, `selectRoom('${roomKey}')`);
  await wait(2000);

  const alicePeerCountAfterRefresh = await evaluate(cdpA, `state.peerConnections.size`);
  log(`  Alice peer connections after Bob refresh: ${alicePeerCountAfterRefresh} (expected: 0)`);

  log('  Bob rejoins the voice channel...');
  await evaluate(cdpB, `
    joinCall('${activeCallId}', 'voice', 'voice-general', { scope: 'voice', inlineChannelUi: true })
  `);
  await wait(2000);

  const alicePeerCountPostRejoin = await evaluate(cdpA, `state.peerConnections.size`);
  const bobPeerCountPostRejoin   = await evaluate(cdpB, `state.peerConnections.size`);
  log(`  Post-rejoin peer counts — Alice: ${alicePeerCountPostRejoin}, Bob: ${bobPeerCountPostRejoin}`);

  // ── Results ───────────────────────────────────────────────────────────────
  log('\n=== Test Results ===');
  const checks = [
    // Baseline
    { name: 'Voice channel empty initially on Alice',        pass: aliceInitialParticipants === 0 },
    { name: 'Voice channel empty initially on Bob',          pass: bobInitialParticipants === 0 },
    { name: 'callStage hidden before any camera (Alice)',    pass: aliceStageHidden },
    { name: 'callStage hidden before any camera (Bob)',      pass: bobStageHidden },
    { name: 'videoGrid hidden before any camera (Alice)',    pass: aliceGridHiddenPre },
    { name: 'videoGrid hidden before any camera (Bob)',      pass: bobGridHiddenPre },
    // Scenario A: Alice cameras only
    { name: '[A] callStage revealed on Alice when she cameras', pass: aliceStageVisible },
    { name: '[A] callStage revealed on Bob when Alice cameras', pass: bobStageVisible },
    { name: '[A] videoGrid visible on Alice',                pass: aliceGridVisible },
    { name: '[A] videoGrid visible on Bob (core bug check)', pass: bobGridVisible },
    { name: '[A] voiceChannelStage hidden on Alice',         pass: aliceVoiceStageHiddenA },
    { name: '[A] voiceChannelStage hidden on Bob',           pass: bobVoiceStageHiddenA },
    { name: '[A] Alice localVideo has stream',               pass: Boolean(aliceVideoInfo && aliceVideoInfo.srcObject) },
    { name: '[A] Bob sees Alice remote video',               pass: Boolean(bobVideoInfoA && bobVideoInfoA.srcObject) },
    { name: '[A] Bob remote video has dimensions',           pass: Boolean(bobVideoInfoA && bobVideoInfoA.width > 0) },
    // Scenario B: both cameras
    { name: '[B] Alice sees Bob remote video',               pass: Boolean(aliceRemoteVideoB && aliceRemoteVideoB.srcObject) },
    { name: '[B] Bob localVideo has stream',                 pass: Boolean(bobLocalVideoB && bobLocalVideoB.srcObject) },
    // Scenario C: Alice off, Bob on
    { name: '[C] videoGrid still shown on Bob (remote still active)', pass: bobGridAfterOff },
    { name: '[C] Alice localVideo hidden after camera off',  pass: aliceLocalHidden },
    // Scenario D: both off
    { name: '[D] videoGrid hidden on both after all cameras off (Alice)', pass: !aliceGridBothOff },
    { name: '[D] videoGrid hidden on both after all cameras off (Bob)',   pass: !bobGridBothOff },
    // Scenario E: channel navigation
    { name: '[E] voice call survives text channel switch',   pass: aliceCallStillActive },
    { name: '[E] peer connection survives channel switch',   pass: alicePeerCount >= 1 },
    { name: '[E] Bob sees video after Alice switches channel then cameras', pass: bobGridAfterChannelSwitch },
    // Scenario F: refresh / rejoin
    { name: '[F] Alice sees Bob drop after his refresh',     pass: alicePeerCountAfterRefresh === 0 },
    { name: '[F] Alice has peer again after Bob rejoins',    pass: alicePeerCountPostRejoin >= 1 },
    { name: '[F] Bob has peer again after rejoining',        pass: bobPeerCountPostRejoin >= 1 },
    // Voice stage UI consistency (pre/post join)
    { name: 'Alice saw self in voice stage pre-join',        pass: aliceSeeSelfPre },
    { name: 'Alice did not see Bob in voice stage pre-join', pass: !aliceSeeBobPre },
    { name: 'Alice saw Bob in voice stage post-join',        pass: aliceSeeBobPost },
    { name: 'Bob saw Alice in voice stage post-join',        pass: bobSeeAlicePost },
  ];

  let passed = 0, failed = 0;
  for (const { name, pass } of checks) {
    const mark = pass ? '✓' : '✗';
    log(`  [${mark}] ${name}`);
    if (pass) passed++; else failed++;
  }

  log(`\n  ${passed} passed, ${failed} failed`);

  if (failed > 0) {
    log('\nFAIL: Voice channel video test did not pass all checks.');
    await cleanup(devServer);
    process.exit(1);
  }

  log('\nPASS: Persistent voice channel video activation verified successfully!');
  await cleanup(devServer);
  process.exit(0);
}

run().catch(async (err) => {
  log(`FAIL: Uncaught error — ${err.message}\n${err.stack}`);
  process.exit(1);
});
