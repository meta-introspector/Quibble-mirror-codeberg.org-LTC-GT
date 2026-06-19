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
    try { if (devServer) devServer.kill('SIGKILL'); } catch {}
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
    log(`FAIL: Chrome not found. Set CHROME_PATH env var to override.`);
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

  await wait(4000);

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
  await evaluate(cdpA, `document.querySelector('#btnSeedBackupContinue')?.click()`);
  await evaluate(cdpB, `document.querySelector('#btnSeedBackupContinue')?.click()`);
  await wait(1500);

  await evaluate(cdpA, `window.buildClientRtcConfig = () => ({ iceServers: [] })`);
  await evaluate(cdpB, `window.buildClientRtcConfig = () => ({ iceServers: [] })`);
  log('  Overrode WebRTC ICE configuration to use loopback.');

  const aliceKey = await evaluate(cdpA, 'state.identity?.publicKey');
  const bobKey   = await evaluate(cdpB, 'state.identity?.publicKey');
  log(`  Alice public key: ${aliceKey}`);
  log(`  Bob public key:   ${bobKey}`);

  // ── Step 7: Friend request flow ───────────────────────────────────────────
  log('Step 7: Friend request flow...');
  await evaluate(cdpA, `send({ type: 'friend-request', targetKey: '${bobKey}', targetName: 'Bob' })`);

  await pollUntil(
    async () => await evaluate(cdpB, `state.friendRequests.has('${aliceKey}')`),
    { timeoutMs: 20000, label: 'Bob receives Alice friend request' }
  );

  await evaluate(cdpB, `send({ type: 'friend-accept', targetKey: '${aliceKey}', targetName: 'Alice' })`);

  const dmRoomKey = await pollUntil(
    async () => await evaluate(cdpA, `state.friends.get('${bobKey}')?.dmRoomKey`),
    { timeoutMs: 25000, label: 'Alice friend saved with dmRoomKey' }
  );
  await pollUntil(
    async () => await evaluate(cdpB, `state.friends.get('${aliceKey}')?.dmRoomKey`),
    { timeoutMs: 25000, label: 'Bob friend saved with dmRoomKey' }
  );
  log(`  DM Room established: ${dmRoomKey}`);

  // ── Step 8: Select DM room ────────────────────────────────────────────────
  log('Step 8: Selecting DM room...');
  await evaluate(cdpA, `selectRoom('${dmRoomKey}')`);
  await evaluate(cdpB, `selectRoom('${dmRoomKey}')`);

  await pollUntil(
    async () => await evaluate(cdpA, `state.rooms.get('${dmRoomKey}')?.writable`),
    { timeoutMs: 30000, label: 'Alice DM room writable' }
  );
  await pollUntil(
    async () => await evaluate(cdpB, `state.rooms.get('${dmRoomKey}')?.writable`),
    { timeoutMs: 30000, label: 'Bob DM room writable' }
  );
  log('  DM room writable for both.');

  // ════════════════════════════════════════════════════════════════════════
  // SCENARIO A: Video call — Bob's camera should be active on join
  // ════════════════════════════════════════════════════════════════════════
  log('\n── Scenario A: Video call (camera auto-enable) ──');

  // Force Bob's cameraEnabled to false to simulate the bug condition
  await evaluate(cdpB, `state.settings.cameraEnabled = false`);
  log('  Set Bob cameraEnabled = false to simulate prior disabled state.');

  log('Step 9A: Alice starts DM video call...');
  await evaluate(cdpA, `startCall('video')`);

  log('Step 10A: Bob waits for incoming call popup and accepts...');
  await pollUntil(
    async () => await evaluate(cdpB, `!document.querySelector('#appDialogModal')?.classList.contains('hidden')`),
    { timeoutMs: 20000, label: 'Bob incoming call popup' }
  );
  log('  Bob accepts the call...');
  await evaluate(cdpB, `document.querySelector('#appDialogConfirm')?.click()`);

  log('Step 11A: Waiting for WebRTC connection...');
  let aliceConnectedA = false, bobConnectedA = false;
  try {
    await pollUntil(async () => {
      const as = await evaluate(cdpA, `[...state.peerConnections.values()][0]?.connectionState`);
      const bs = await evaluate(cdpB, `[...state.peerConnections.values()][0]?.connectionState`);
      log(`  ICE: Alice=${as || 'none'}, Bob=${bs || 'none'}`);
      aliceConnectedA = as === 'connected';
      bobConnectedA   = bs === 'connected';
      return aliceConnectedA && bobConnectedA;
    }, { timeoutMs: 25000, intervalMs: 1000, label: 'both peers connected (A)' });
  } catch {
    log('  WARNING: PeerConnection did not reach "connected" within 25s.');
  }

  // Key diagnostic: Bob's local camera state after joining video call
  log('Step 12A: Checking Bob\'s local camera state after joining video call...');
  const bobCamStateA = await evaluate(cdpB, `
    (() => {
      const tracks = state.localCallStream?.getVideoTracks() || [];
      return {
        cameraEnabled: state.settings.cameraEnabled,
        totalVideoTracks: tracks.length,
        liveNonDummy: tracks.filter(t => !t.isDummy && t.readyState === 'live').length,
        dummyTracks: tracks.filter(t => t.isDummy).length,
        activeCallMode: state.activeCall?.mode,
        activeCallScope: state.activeCall?.scope,
        avatarAreaHidden: document.querySelector('#dmAvatarArea')?.classList.contains('hidden'),
        videoGridHidden: document.querySelector('#videoGrid')?.classList.contains('hidden'),
      };
    })()
  `);
  log(`  Bob local camera state: ${JSON.stringify(bobCamStateA)}`);

  // Remote tracks
  const aliceRemoteA = await evaluate(cdpA, `
    ([...state.remoteStreams.values()]).map(s =>
      s.getTracks().map(t => ({ kind: t.kind, readyState: t.readyState, enabled: t.enabled }))
    )
  `);
  const bobRemoteA = await evaluate(cdpB, `
    ([...state.remoteStreams.values()]).map(s =>
      s.getTracks().map(t => ({ kind: t.kind, readyState: t.readyState, enabled: t.enabled }))
    )
  `);
  log(`  Alice remote tracks: ${JSON.stringify(aliceRemoteA)}`);
  log(`  Bob   remote tracks: ${JSON.stringify(bobRemoteA)}`);

  await evaluate(cdpA, `endCall(true)`);
  await evaluate(cdpB, `endCall(false)`);
  try {
    await pollUntil(async () => {
      const a = await evaluate(cdpA, `state.activeCall === null`);
      const b = await evaluate(cdpB, `state.activeCall === null`);
      return a && b;
    }, { timeoutMs: 10000, label: 'Both calls ended after Scenario A' });
  } catch { log('  WARNING: Calls did not end within 10s'); }
  log('  Video call ended.');
  await wait(1500);

  // ════════════════════════════════════════════════════════════════════════
  // SCENARIO B: Voice call → Bob toggles camera on mid-call
  // ════════════════════════════════════════════════════════════════════════
  log('\n── Scenario B: Voice call → camera toggle mid-call ──');

  await evaluate(cdpB, `state.settings.cameraEnabled = false`);
  log('  Set Bob cameraEnabled = false.');

  log('Step 9B: Alice starts DM voice call...');
  await evaluate(cdpA, `startCall('voice')`);

  // For Scenario B, bypass the dialog and join directly — the dialog flow is
  // already covered by Scenario A. Here we care only about the camera toggle.
  log('Step 10B: Bob joins voice call directly (dialog flow tested in Scenario A)...');
  const voiceCallId = await pollUntil(
    async () => await evaluate(cdpA, `state.activeCall?.id`),
    { timeoutMs: 10000, label: 'Alice voice call active' }
  );
  const voiceCallChannel = await evaluate(cdpA, `state.activeCall?.channelId`);
  const alicePeerIdB = await evaluate(cdpA, `getLocalPeerId()`);
  await evaluate(cdpB, `joinCall('${voiceCallId}', 'voice', '${voiceCallChannel}', { scope: 'text', peerId: '${alicePeerIdB}' })`);

  log('Step 11B: Waiting for WebRTC connection...');
  let aliceConnectedB = false, bobConnectedB = false;
  try {
    await pollUntil(async () => {
      const as = await evaluate(cdpA, `[...state.peerConnections.values()][0]?.connectionState`);
      const bs = await evaluate(cdpB, `[...state.peerConnections.values()][0]?.connectionState`);
      log(`  ICE: Alice=${as || 'none'}, Bob=${bs || 'none'}`);
      aliceConnectedB = as === 'connected';
      bobConnectedB   = bs === 'connected';
      return aliceConnectedB && bobConnectedB;
    }, { timeoutMs: 25000, intervalMs: 1000, label: 'both peers connected (B)' });
  } catch {
    log('  WARNING: PeerConnection did not reach "connected" within 25s.');
  }

  // Bob's state before toggling camera
  log('Step 12B: Bob\'s camera state BEFORE toggle...');
  const bobPreToggle = await evaluate(cdpB, `
    (() => {
      const tracks = state.localCallStream?.getVideoTracks() || [];
      return {
        cameraEnabled: state.settings.cameraEnabled,
        liveNonDummy: tracks.filter(t => !t.isDummy && t.readyState === 'live').length,
        dummyTracks: tracks.filter(t => t.isDummy).length,
        activeCallMode: state.activeCall?.mode,
        activeCallScope: state.activeCall?.scope,
        avatarAreaHidden: document.querySelector('#dmAvatarArea')?.classList.contains('hidden'),
        videoGridHidden: document.querySelector('#videoGrid')?.classList.contains('hidden'),
      };
    })()
  `);
  log(`  Bob pre-toggle state: ${JSON.stringify(bobPreToggle)}`);

  // Bob toggles camera on (simulates clicking the camera button)
  log('Step 13B: Bob toggles camera on...');
  await evaluate(cdpB, `(async () => { await toggleGlobalCamera(); updateDmCallStageLayout(); })()`);
  await wait(1500);

  // Bob's state after toggling camera
  log('Step 14B: Bob\'s camera state AFTER toggle...');
  const bobPostToggle = await evaluate(cdpB, `
    (() => {
      const tracks = state.localCallStream?.getVideoTracks() || [];
      return {
        cameraEnabled: state.settings.cameraEnabled,
        liveNonDummy: tracks.filter(t => !t.isDummy && t.readyState === 'live').length,
        dummyTracks: tracks.filter(t => t.isDummy).length,
        avatarAreaHidden: document.querySelector('#dmAvatarArea')?.classList.contains('hidden'),
        videoGridHidden: document.querySelector('#videoGrid')?.classList.contains('hidden'),
      };
    })()
  `);
  log(`  Bob post-toggle state: ${JSON.stringify(bobPostToggle)}`);

  await evaluate(cdpA, `endCall(true)`);
  try {
    await pollUntil(async () => await evaluate(cdpB, `state.activeCall === null`),
      { timeoutMs: 10000, label: 'Bob call B ended' });
  } catch { log('  WARNING: Bob call B did not end within 10s'); }
  log('  Voice call ended.');

  // ── Results ───────────────────────────────────────────────────────────────
  log('\n=== Test Results ===');

  const aliceHasVideoA = aliceRemoteA?.flat?.().some(t => t.kind === 'video' && t.readyState === 'live');
  const bobHasVideoA   = bobRemoteA?.flat?.().some(t => t.kind === 'video' && t.readyState === 'live');

  const checks = [
    // Scenario A: video call
    { name: '[A] Alice PeerConnection connected',                        pass: aliceConnectedA },
    { name: '[A] Bob PeerConnection connected',                          pass: bobConnectedA },
    { name: '[A] Bob cameraEnabled=true after joining video call',       pass: Boolean(bobCamStateA?.cameraEnabled) },
    { name: '[A] Bob has live non-dummy video track',                    pass: (bobCamStateA?.liveNonDummy || 0) > 0 },
    { name: '[A] Bob video grid visible (avatar area hidden)',           pass: Boolean(bobCamStateA?.avatarAreaHidden) && bobCamStateA?.videoGridHidden === false },
    { name: '[A] Alice receives remote video from Bob',                  pass: Boolean(aliceHasVideoA) },
    { name: '[A] Bob receives remote video from Alice',                  pass: Boolean(bobHasVideoA) },

    // Scenario B: voice → camera toggle
    { name: '[B] Alice PeerConnection connected',                        pass: aliceConnectedB },
    { name: '[B] Bob PeerConnection connected',                          pass: bobConnectedB },
    { name: '[B] Bob starts voice call with no live video track',        pass: (bobPreToggle?.liveNonDummy || 0) === 0 },
    { name: '[B] Bob cameraEnabled=true after toggle',                   pass: Boolean(bobPostToggle?.cameraEnabled) },
    { name: '[B] Bob has live non-dummy video track after toggle',       pass: (bobPostToggle?.liveNonDummy || 0) > 0 },
    { name: '[B] Bob video grid visible after toggle',                   pass: Boolean(bobPostToggle?.avatarAreaHidden) && bobPostToggle?.videoGridHidden === false },
  ];

  let passed = 0, failed = 0;
  for (const { name, pass } of checks) {
    const mark = pass ? '✓' : '✗';
    log(`  [${mark}] ${name}`);
    if (pass) passed++; else failed++;
  }

  log(`\n  ${passed} passed, ${failed} failed`);

  if (failed > 0) {
    log('\nFAIL: DM call test did not pass all checks.');
    await cleanup(devServer);
    process.exit(1);
  }

  log('\nPASS: All DM call camera scenarios verified!');
  await cleanup(devServer);
  process.exit(0);
}

run().catch(async (err) => {
  log(`FAIL: Uncaught error — ${err.message}\n${err.stack}`);
  process.exit(1);
});
