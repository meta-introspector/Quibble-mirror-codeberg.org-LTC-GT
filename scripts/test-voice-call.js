/**
 * E2E test: voice channel call between two browser instances.
 *
 * Run: node scripts/test-voice-call.js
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
  log('=== Quibble Voice Call E2E Test ===\n');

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

  const tmpA = path.join(os.tmpdir(), `quibble-voice-test-a-${Date.now()}`);
  const tmpB = path.join(os.tmpdir(), `quibble-voice-test-b-${Date.now()}`);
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

  await wait(4000); // Chrome needs a moment to open its debugger port

  // ── Step 5: Connect CDP ──────────────────────────────────────────────────
  log('Step 5: Connecting Chrome DevTools Protocol...');
  let cdpA, cdpB;
  try {
    cdpA = await CDP({ port: 9222 });
    cdpB = await CDP({ port: 9223 });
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
  await evaluate(cdpA, `send({ type: 'create-room', name: 'Voice Test Room', emoji: '🎙️' })`);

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

  // ── Step 10: Bob joins voice channel ────────────────────────────────────
  log('Step 10: Bob joins the voice channel...');
  await evaluate(cdpB, `
    joinCall('${activeCallId}', 'voice', 'voice-general', { scope: 'voice', inlineChannelUi: true })
  `);

  const aliceCallId = await evaluate(cdpA, `state.activeCall?.id`);
  const bobCallId = await evaluate(cdpB, `state.activeCall?.id`);
  log(`  Alice Call ID: ${aliceCallId}`);
  log(`  Bob Call ID:   ${bobCallId}`);
  if (aliceCallId === bobCallId) {
    log(`  [✓] Alice and Bob joined the SAME Call ID: ${aliceCallId}`);
  } else {
    log(`  [FAIL] Call IDs do not match! Alice: ${aliceCallId}, Bob: ${bobCallId}`);
  }

  // ── Step 11: Wait for WebRTC PeerConnection to connect ──────────────────
  log('Step 11: Waiting for WebRTC PeerConnection to reach "connected"...');
  let aliceConnected = false, bobConnected = false;

  try {
    await pollUntil(async () => {
      const aliceState = await evaluate(cdpA, `[...state.peerConnections.values()][0]?.connectionState`);
      const bobState   = await evaluate(cdpB, `[...state.peerConnections.values()][0]?.connectionState`);
      log(`  ICE: Alice=${aliceState || 'none'}, Bob=${bobState || 'none'}`);
      aliceConnected = aliceState === 'connected';
      bobConnected   = bobState   === 'connected';
      return aliceConnected && bobConnected;
    }, { timeoutMs: 25000, intervalMs: 1000, label: 'both peers connected' });
  } catch {
    log('  WARNING: PeerConnection did not reach "connected" within 25s.');
  }

  // ── Step 12: Verify remote audio stream ─────────────────────────────────
  log('Step 12: Verifying remote audio streams...');

  const aliceRemoteTracks = await evaluate(cdpA, `
    (() => {
      const streams = [...state.remoteStreams.values()];
      return streams.map(s => s.getTracks().map(t => ({ kind: t.kind, readyState: t.readyState, enabled: t.enabled })));
    })()
  `);

  const bobRemoteTracks = await evaluate(cdpB, `
    (() => {
      const streams = [...state.remoteStreams.values()];
      return streams.map(s => s.getTracks().map(t => ({ kind: t.kind, readyState: t.readyState, enabled: t.enabled })));
    })()
  `);

  log(`  Alice remote tracks: ${JSON.stringify(aliceRemoteTracks)}`);
  log(`  Bob   remote tracks: ${JSON.stringify(bobRemoteTracks)}`);

  const aliceHasAudio = aliceRemoteTracks?.flat?.().some(t => t.kind === 'audio' && t.readyState === 'live');
  const bobHasAudio   = bobRemoteTracks?.flat?.().some(t => t.kind === 'audio' && t.readyState === 'live');

  // ── Step 13: Verify call phase ───────────────────────────────────────────
  const aliceInCall = await evaluate(cdpA, 'Boolean(state.activeCall)');
  const bobInCall   = await evaluate(cdpB, 'Boolean(state.activeCall)');
  log(`  Call active: Alice=${aliceInCall}, Bob=${bobInCall}`);

  // ── Step 14: Alice leaves — Bob should remain in the channel ─────────────
  log('Step 14: Alice leaves the voice channel...');
  await evaluate(cdpA, 'endCall(true)');

  let bobStillInCall = false;
  let bobNoAliceConn = false;
  try {
    await pollUntil(async () => {
      bobStillInCall = await evaluate(cdpB, 'Boolean(state.activeCall)');
      bobNoAliceConn = await evaluate(cdpB, 'state.mediaConnections.size === 0');
      return bobStillInCall && bobNoAliceConn;
    }, { timeoutMs: 10000, label: 'Bob cleaned up Alice connection' });
  } catch {
    log('  WARNING: Bob state did not settle within 10s');
    bobStillInCall = await evaluate(cdpB, 'Boolean(state.activeCall)');
    bobNoAliceConn = await evaluate(cdpB, 'state.mediaConnections.size === 0');
  }

  const aliceCallEnded = await evaluate(cdpA, 'state.activeCall === null');
  const aliceNoStreams  = await evaluate(cdpA, 'state.remoteStreams.size === 0');
  const aliceNoConns   = await evaluate(cdpA, 'state.mediaConnections.size === 0');

  // Poll for Alice's removal — call-leave message may arrive slightly after WebRTC closes
  let bobNoAliceInList = false;
  try {
    await pollUntil(async () => {
      bobNoAliceInList = await evaluate(cdpB, `!document.querySelector('#voice-participant-alice')`);
      return bobNoAliceInList;
    }, { timeoutMs: 5000, label: 'Alice removed from Bob participant list' });
  } catch {
    log('  WARNING: Alice still in Bob participant list after 5s');
  }

  log(`  Alice call ended: ${aliceCallEnded}, streams cleared: ${aliceNoStreams}, connections cleared: ${aliceNoConns}`);
  log(`  Bob still in call: ${bobStillInCall}, Alice connection cleared: ${bobNoAliceConn}`);
  log(`  Alice removed from Bob's participant list: ${bobNoAliceInList}`);

  // ── Step 15: Bob leaves — verify full cleanup ─────────────────────────────
  log('Step 15: Bob leaves the voice channel...');
  await evaluate(cdpB, 'endCall(true)');
  await evaluate(cdpB, 'undefined'); // flush

  const bobCallEnded = await evaluate(cdpB, 'state.activeCall === null');
  const bobNoStreams  = await evaluate(cdpB, 'state.remoteStreams.size === 0');
  const bobNoConns   = await evaluate(cdpB, 'state.mediaConnections.size === 0');

  log(`  Bob call ended: ${bobCallEnded}, streams cleared: ${bobNoStreams}, connections cleared: ${bobNoConns}`);

  // ── Results ───────────────────────────────────────────────────────────────
  log('\n=== Test Results ===');
  const checks = [
    { name: 'Alice PeerConnection connected',          pass: aliceConnected },
    { name: 'Bob PeerConnection connected',            pass: bobConnected },
    { name: 'Alice in call',                           pass: aliceInCall },
    { name: 'Bob in call',                             pass: bobInCall },
    { name: 'Alice receives remote audio',             pass: Boolean(aliceHasAudio) },
    { name: 'Bob receives remote audio',               pass: Boolean(bobHasAudio) },
    { name: 'Alice call ended after leave',            pass: aliceCallEnded },
    { name: 'Alice remote streams cleared',            pass: aliceNoStreams },
    { name: 'Alice media connections cleared',         pass: aliceNoConns },
    { name: 'Bob remained in call after Alice left',   pass: bobStillInCall },
    { name: 'Bob cleaned up Alice connection',         pass: bobNoAliceConn },
    { name: 'Alice removed from Bob participant list', pass: bobNoAliceInList },
    { name: 'Bob call ended after leave',              pass: bobCallEnded },
    { name: 'Bob remote streams cleared',              pass: bobNoStreams },
    { name: 'Bob media connections cleared',           pass: bobNoConns },
  ];

  let passed = 0, failed = 0;
  for (const { name, pass } of checks) {
    const mark = pass ? '✓' : '✗';
    log(`  [${mark}] ${name}`);
    if (pass) passed++; else failed++;
  }

  log(`\n  ${passed} passed, ${failed} failed`);

  if (failed > 0) {
    log('\nFAIL: Voice call test did not pass all checks.');
    await cleanup(devServer);
    process.exit(1);
  }

  log('\nPASS: Voice call established, audio streaming, and leave flow verified!');
  await cleanup(devServer);
  process.exit(0);
}

run().catch(async (err) => {
  log(`FAIL: Uncaught error — ${err.message}\n${err.stack}`);
  process.exit(1);
});
