/**
 * E2E test: DM video call between two browser instances.
 *
 * Run: node scripts/test-dm-call.js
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
  log('=== Quibble DM Video Call E2E Test ===\n');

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

  const tmpA = path.join(os.tmpdir(), `quibble-dm-test-a-${Date.now()}`);
  const tmpB = path.join(os.tmpdir(), `quibble-dm-test-b-${Date.now()}`);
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

  // Get public keys of Alice and Bob
  const aliceKey = await evaluate(cdpA, 'state.identity?.publicKey');
  const bobKey   = await evaluate(cdpB, 'state.identity?.publicKey');
  log(`  Alice public key: ${aliceKey}`);
  log(`  Bob public key:   ${bobKey}`);

  // ── Step 7: Friend System Integration ────────────────────────────────────
  log('Step 7: Friend Request Flow...');
  log('  Alice sends friend request to Bob...');
  await evaluate(cdpA, `send({ type: 'friend-request', targetKey: '${bobKey}', targetName: 'Bob' })`);

  log('  Bob waits to receive Alice\'s friend request...');
  await pollUntil(
    async () => await evaluate(cdpB, `state.friendRequests.has('${aliceKey}')`),
    { timeoutMs: 20000, label: 'Bob receives Alice friend request' }
  );

  log('  Bob accepts Alice\'s friend request...');
  await evaluate(cdpB, `send({ type: 'friend-accept', targetKey: '${aliceKey}', targetName: 'Alice' })`);

  log('  Waiting for friend connections to save and DM room to establish...');
  const dmRoomKey = await pollUntil(
    async () => await evaluate(cdpA, `state.friends.get('${bobKey}')?.dmRoomKey`),
    { timeoutMs: 25000, label: 'Alice friend saved with dmRoomKey' }
  );
  await pollUntil(
    async () => await evaluate(cdpB, `state.friends.get('${aliceKey}')?.dmRoomKey`),
    { timeoutMs: 25000, label: 'Bob friend saved with dmRoomKey' }
  );
  log(`  DM Room established: ${dmRoomKey}`);

  // ── Step 8: Select DM Room ────────────────────────────────────────────────
  log('Step 8: Selecting DM room on both clients...');
  await evaluate(cdpA, `selectRoom('${dmRoomKey}')`);
  await evaluate(cdpB, `selectRoom('${dmRoomKey}')`);

  // Wait for the room to become writable on both sides
  await pollUntil(
    async () => await evaluate(cdpA, `state.rooms.get('${dmRoomKey}')?.writable`),
    { timeoutMs: 30000, label: "Alice DM room writable" }
  );
  await pollUntil(
    async () => await evaluate(cdpB, `state.rooms.get('${dmRoomKey}')?.writable`),
    { timeoutMs: 30000, label: "Bob DM room writable" }
  );
  log('  DM Room is writable for both clients.');

  // ── Step 9: Alice starts call ───────────────────────────────────────────
  log('Step 9: Alice starts DM video call...');
  await evaluate(cdpA, `startCall('video', { inlineChannelUi: false })`);

  // ── Step 10: Bob accepts call via browser popup dialog ──────────────────
  log('Step 10: Bob waits for incoming call popup and accepts...');
  await pollUntil(
    async () => await evaluate(cdpB, `!document.querySelector('#appDialogModal')?.classList.contains('hidden')`),
    { timeoutMs: 20000, label: 'Bob incoming call popup' }
  );
  log('  Bob accepts the call by clicking "Join"...');
  await evaluate(cdpB, `document.querySelector('#appDialogConfirm')?.click()`);

  // Verify the popup was dismissed after Bob clicked "Join"
  let bobAcceptedCallPopup = false;
  try {
    await pollUntil(
      async () => await evaluate(cdpB, `document.querySelector('#appDialogModal')?.classList.contains('hidden')`),
      { timeoutMs: 5000, label: 'Bob call popup dismissed after accept' }
    );
    bobAcceptedCallPopup = true;
    log('  Bob invite popup dismissed — accept confirmed.');
  } catch {
    log('  WARNING: Bob invite popup did not dismiss after clicking "Join".');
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

  // ── Step 12: Verify remote audio/video tracks ───────────────────────────
  log('Step 12: Verifying remote audio and video tracks...');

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
  const aliceHasVideo = aliceRemoteTracks?.flat?.().some(t => t.kind === 'video' && t.readyState === 'live');
  const bobHasAudio   = bobRemoteTracks?.flat?.().some(t => t.kind === 'audio' && t.readyState === 'live');
  const bobHasVideo   = bobRemoteTracks?.flat?.().some(t => t.kind === 'video' && t.readyState === 'live');

  // ── Step 13: Verify video tiles rendered in DOM ──────────────────────────
  log('Step 13: Verifying remote video tiles rendered and playing in DOM...');

  // Give video rendering a short moment to play and update videoWidth
  await wait(2000);

  const aliceVideoInfo = await evaluate(cdpA, `
    (() => {
      const el = document.querySelector('#remoteVideos video[data-peer="${bobKey}"]');
      if (!el) return null;
      return {
        tagName: el.tagName,
        srcObject: Boolean(el.srcObject),
        videoWidth: el.videoWidth,
        videoHeight: el.videoHeight,
        paused: el.paused
      };
    })()
  `);

  const bobVideoInfo = await evaluate(cdpB, `
    (() => {
      const el = document.querySelector('#remoteVideos video[data-peer="${aliceKey}"]');
      if (!el) return null;
      return {
        tagName: el.tagName,
        srcObject: Boolean(el.srcObject),
        videoWidth: el.videoWidth,
        videoHeight: el.videoHeight,
        paused: el.paused
      };
    })()
  `);

  log(`  Alice remote video element info: ${JSON.stringify(aliceVideoInfo)}`);
  log(`  Bob remote video element info:   ${JSON.stringify(bobVideoInfo)}`);

  // ── Step 14: Verify call phase ───────────────────────────────────────────
  const aliceInCall = await evaluate(cdpA, 'Boolean(state.activeCall)');
  const bobInCall   = await evaluate(cdpB, 'Boolean(state.activeCall)');
  const aliceStageVisible = await evaluate(cdpA, `!document.querySelector('#callStage').classList.contains('hidden')`);
  const bobStageVisible   = await evaluate(cdpB, `!document.querySelector('#callStage').classList.contains('hidden')`);
  log(`  Call active: Alice=${aliceInCall}, Bob=${bobInCall}`);
  log(`  Call stage visible: Alice=${aliceStageVisible}, Bob=${bobStageVisible}`);

  // ── Step 15: End call and verify cleanup ─────────────────────────────────
  log('Step 15: Alice ends the call...');
  await evaluate(cdpA, `endCall(true)`);

  let bobCallEnded = false;
  try {
    await pollUntil(async () => {
      bobCallEnded = await evaluate(cdpB, 'state.activeCall === null');
      return bobCallEnded;
    }, { timeoutMs: 10000, label: 'Bob call ended after Alice hung up' });
  } catch {
    log('  WARNING: Bob call did not end within 10s');
  }

  await evaluate(cdpA, 'undefined'); // flush
  const aliceCallEnded    = await evaluate(cdpA, 'state.activeCall === null');
  const aliceNoStreams     = await evaluate(cdpA, 'state.remoteStreams.size === 0');
  const bobNoStreams       = await evaluate(cdpB, 'state.remoteStreams.size === 0');
  const aliceNoConns      = await evaluate(cdpA, 'state.mediaConnections.size === 0');
  const bobNoConns        = await evaluate(cdpB, 'state.mediaConnections.size === 0');
  const aliceStageHidden  = await evaluate(cdpA, `document.querySelector('#callStage').classList.contains('hidden')`);
  const bobStageHidden    = await evaluate(cdpB, `document.querySelector('#callStage').classList.contains('hidden')`);

  log(`  Alice call ended: ${aliceCallEnded}, Bob call ended: ${bobCallEnded}`);
  log(`  Streams cleared: Alice=${aliceNoStreams}, Bob=${bobNoStreams}`);
  log(`  Connections cleared: Alice=${aliceNoConns}, Bob=${bobNoConns}`);
  log(`  Stage hidden: Alice=${aliceStageHidden}, Bob=${bobStageHidden}`);

  // ── Results ───────────────────────────────────────────────────────────────
  log('\n=== Test Results ===');
  const checks = [
    { name: 'Alice PeerConnection connected',           pass: aliceConnected },
    { name: 'Bob PeerConnection connected',             pass: bobConnected },
    { name: 'Bob accepted incoming call invite popup',  pass: bobAcceptedCallPopup },
    { name: 'Alice in call',                            pass: aliceInCall },
    { name: 'Bob in call',                              pass: bobInCall },
    { name: 'Alice call stage visible',                 pass: aliceStageVisible },
    { name: 'Bob call stage visible',                   pass: bobStageVisible },
    { name: 'Alice receives remote audio',              pass: Boolean(aliceHasAudio) },
    { name: 'Alice receives remote video',              pass: Boolean(aliceHasVideo) },
    { name: 'Bob receives remote audio',                pass: Boolean(bobHasAudio) },
    { name: 'Bob receives remote video',                pass: Boolean(bobHasVideo) },
    { name: 'Bob video element rendered on Alice side', pass: Boolean(aliceVideoInfo && aliceVideoInfo.srcObject) },
    { name: 'Alice video element rendered on Bob side', pass: Boolean(bobVideoInfo && bobVideoInfo.srcObject) },
    { name: 'Bob video playing with dimensions > 0',   pass: Boolean(aliceVideoInfo && aliceVideoInfo.videoWidth > 0) },
    { name: 'Alice video playing with dimensions > 0', pass: Boolean(bobVideoInfo && bobVideoInfo.videoWidth > 0) },
    { name: 'Alice call ended',                         pass: aliceCallEnded },
    { name: 'Bob call ended (end propagated)',          pass: bobCallEnded },
    { name: 'Alice remote streams cleared',             pass: aliceNoStreams },
    { name: 'Bob remote streams cleared',               pass: bobNoStreams },
    { name: 'Alice media connections cleared',          pass: aliceNoConns },
    { name: 'Bob media connections cleared',            pass: bobNoConns },
    { name: 'Alice call stage hidden after end',        pass: aliceStageHidden },
    { name: 'Bob call stage hidden after end',          pass: bobStageHidden },
  ];

  let passed = 0, failed = 0;
  for (const { name, pass } of checks) {
    const mark = pass ? '✓' : '✗';
    log(`  [${mark}] ${name}`);
    if (pass) passed++; else failed++;
  }

  log(`\n  ${passed} passed, ${failed} failed`);

  if (failed > 0) {
    log('\nFAIL: DM video call test did not pass all checks.');
    await cleanup(devServer);
    process.exit(1);
  }

  log('\nPASS: DM video call established, popup accept flow, and end call cleanup verified!');
  await cleanup(devServer);
  process.exit(0);
}

run().catch(async (err) => {
  log(`FAIL: Uncaught error — ${err.message}\n${err.stack}`);
  process.exit(1);
});
