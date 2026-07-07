/**
 * Shared test harness for Quibble E2E tests.
 * Provides: logging, CDP helpers, server/Chrome launch, onboarding, and assertion tracking.
 */

import { spawn, execSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import CDP from 'chrome-remote-interface'

// ── Logging ───────────────────────────────────────────────────────────────────

let stepCount = 0
export const log  = (msg) => process.stdout.write(`[${new Date().toISOString().slice(11, 23)}] ${msg}\n`)
export const step = (msg) => { stepCount++; log(`\n── Step ${stepCount}: ${msg} ──`) }
export const info = (msg) => log(`   ${msg}`)
export const dump = (label, obj) => {
  const lines = JSON.stringify(obj, null, 2).split('\n').map(l => `      ${l}`).join('\n')
  log(`   [DUMP] ${label}:\n${lines}`)
}

// ── Core CDP helpers ──────────────────────────────────────────────────────────

export const wait = (ms) => new Promise(r => setTimeout(r, ms))

export async function evaluate (cdp, expression) {
  const res = await cdp.Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true })
  if (res.exceptionDetails) {
    const desc = res.exceptionDetails?.exception?.description || res.exceptionDetails.text
    throw new Error(`evaluate: ${desc}`)
  }
  return res.result?.value
}

export async function pollUntil (fn, { timeoutMs = 20000, intervalMs = 600, label = '' } = {}) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    try {
      last = await fn()
      if (last) return last
    } catch (e) {
      info(`  poll err (${label}): ${e.message}`)
    }
    await wait(intervalMs)
  }
  throw new Error(`Timeout (${timeoutMs}ms) — ${label}. Last: ${JSON.stringify(last)}`)
}

// ── Chrome ────────────────────────────────────────────────────────────────────

export function findChrome () {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  if (process.platform === 'darwin') return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  for (const name of ['google-chrome-stable', 'google-chrome', 'chromium-browser', 'chromium']) {
    try { return execSync(`which ${name}`, { encoding: 'utf8' }).trim() } catch {}
  }
  return null
}

export function launchChrome (chromePath, { port, url, userDataDir, position = '0,0' }) {
  const isCI = process.env.CI === 'true'
  const flags = [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1024,768',
    `--window-position=${position}`,
    ...(isCI ? ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage'] : [])
  ]
  spawn(chromePath, [`--user-data-dir=${userDataDir}`, `--remote-debugging-port=${port}`, ...flags, url], {
    detached: true, stdio: 'ignore'
  }).unref()
}

export async function connectCDP (port) {
  const deadline = Date.now() + 16000
  while (Date.now() < deadline) {
    try { return await CDP({ port }) } catch {}
    await wait(500)
  }
  throw new Error(`CDP connect timeout on port ${port}`)
}

export async function enableCDP (cdp, { forwardConsole = true, label = '' } = {}) {
  await Promise.all([cdp.Runtime.enable(), cdp.Page.enable()])
  if (forwardConsole) {
    cdp.Runtime.consoleAPICalled(({ args }) => {
      const t = args.map(a => a.value ?? a.description ?? '').join(' ')
      if (t.trim()) info(`[${label}] ${t}`)
    })
  }
}

// ── Server ────────────────────────────────────────────────────────────────────

export async function startTestnet () {
  try {
    const { default: createTestnet } = await import('hyperdht/testnet.js')
    const testnet = await createTestnet(3)
    process.env.QUIBBLE_DHT_BOOTSTRAP = JSON.stringify(testnet.bootstrap)
    info(`Bootstrap: ${JSON.stringify(testnet.bootstrap)}`)
    return testnet
  } catch (err) {
    info(`WARNING: DHT testnet unavailable (${err.message}) — using public DHT`)
    return null
  }
}

export async function startDualServers () {
  const devServer = spawn('pnpm', ['run', 'dev:dual'], { stdio: 'pipe' })
  let aReady = false, bReady = false
  devServer.stdout.on('data', d => {
    const t = d.toString()
    if (t.includes('3003')) aReady = true
    if (t.includes('3004')) bReady = true
    process.stdout.write(`  [server] ${t}`)
  })
  devServer.stderr.on('data', d => process.stderr.write(`  [server err] ${d}`))
  await pollUntil(() => aReady && bReady, { timeoutMs: 30000, intervalMs: 500, label: 'both servers ready' })
  info('Both servers ready')
  return devServer
}

export function makeCleanup (devServer, testnet) {
  return async () => {
    log('\nShutting down…')
    try { devServer?.kill('SIGKILL') } catch {}
    for (const p of ['remote-debugging-port=9222', 'remote-debugging-port=9223', 'dev-dual', 'dist/server/server.js']) {
      try { execSync(`pkill -9 -f "${p}"`, { stdio: 'ignore' }) } catch {}
    }
    try { await testnet?.destroy() } catch {}
  }
}

// ── Setup: kill leftovers + wipe state ───────────────────────────────────────

export async function killLeftovers () {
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
}

// ── Onboarding ────────────────────────────────────────────────────────────────

export async function onboard (cdp, fullName, username) {
  await pollUntil(
    () => evaluate(cdp, `!document.querySelector('#setupModal')?.classList.contains('hidden')`),
    { timeoutMs: 15000, label: `${fullName} setup modal` }
  )
  await evaluate(cdp, `
    (() => {
      const n=document.querySelector('#setupFullName'), u=document.querySelector('#setupUsername'), s=document.querySelector('#setupSubmit')
      n.value='${fullName}'; u.value='${username}'
      n.dispatchEvent(new Event('input',{bubbles:true})); u.dispatchEvent(new Event('input',{bubbles:true})); s.click()
    })()
  `)
  await wait(1500)
  await evaluate(cdp, `document.querySelector('#btnSeedBackupContinue')?.click()`)
  await wait(1500)
  const key = await evaluate(cdp, `state.identity?.publicKey`)
  if (!key) throw new Error(`${fullName} identity not ready after onboarding`)
  return key
}

export async function overrideIce (cdpA, cdpB) {
  await evaluate(cdpA, `window.buildClientRtcConfig = () => ({ iceServers: [] })`)
  await evaluate(cdpB, `window.buildClientRtcConfig = () => ({ iceServers: [] })`)
  info('ICE overridden to loopback-only')
}

// ── Assertions ────────────────────────────────────────────────────────────────

export function makeChecks () {
  const checks = []
  const check = (name, pass) => {
    checks.push({ name, pass })
    info(`  ${pass ? '✓' : '✗'} ${name}`)
  }
  const printResults = () => {
    const passed = checks.filter(c => c.pass).length
    const failed = checks.filter(c => !c.pass).length
    log('\n═══════════════════════════════════════════════════════════')
    log(` Results: ${passed} passed, ${failed} failed`)
    log('═══════════════════════════════════════════════════════════')
    for (const c of checks) log(` ${c.pass ? '✓' : '✗'} ${c.name}`)
    log('')
    return failed
  }
  return { checks, check, printResults }
}
