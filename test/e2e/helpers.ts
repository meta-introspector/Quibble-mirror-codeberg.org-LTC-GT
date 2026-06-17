import { spawn, execSync, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
// @ts-ignore
import CDP from 'chrome-remote-interface'

export function findChrome(): string | null {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  if (process.platform === 'darwin') {
    return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  }
  for (const name of ['google-chrome-stable', 'google-chrome', 'chromium-browser', 'chromium']) {
    try {
      return execSync(`which ${name}`, { encoding: 'utf8' }).trim()
    } catch {}
  }
  return null
}

export function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function pollUntil(
  fn: () => Promise<any> | any,
  options: { timeoutMs?: number; intervalMs?: number; label?: string } = {}
): Promise<any> {
  const timeoutMs = options.timeoutMs ?? 15000
  const intervalMs = options.intervalMs ?? 500
  const label = options.label ?? 'unlabeled condition'
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    const result = await fn()
    if (result) return result
    await wait(intervalMs)
  }
  throw new Error(`Timed out waiting for: ${label}`)
}

export async function evaluate(cdp: any, expression: string): Promise<any> {
  const res = await cdp.Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true })
  if (res.exceptionDetails) {
    throw new Error(
      `CDP evaluate error: ${res.exceptionDetails?.exception?.description || res.exceptionDetails.text}`
    )
  }
  return res.result?.value
}

export function killPorts(ports: number[]): void {
  try {
    const portsStr = ports.map((p) => `-i :${p}`).join(' ')
    const pids = execSync(`lsof -t ${portsStr}`, { encoding: 'utf8' })
      .trim()
      .split('\n')
      .filter(Boolean)
    for (const pid of pids) {
      try {
        process.kill(Number(pid), 'SIGKILL')
      } catch {}
    }
  } catch {}
}

export function cleanupProcesses(ports: number[]): void {
  killPorts(ports)
  try {
    execSync('pkill -9 -f "remote-debugging-port="', { stdio: 'ignore' })
  } catch {}
  try {
    execSync('pkill -9 -f "dist/server/server.js"', { stdio: 'ignore' })
  } catch {}
}

export interface ServerInstance {
  name: string
  port: string
  identityDir: string
  storageDir: string
  process: ChildProcess
}

export async function startServer(
  name: string,
  port: string,
  baseDir: string
): Promise<ServerInstance> {
  const root = process.cwd()
  const identityDir = path.join(baseDir, name, 'identity')
  const storageDir = path.join(baseDir, name, 'storage-ui')

  fs.mkdirSync(identityDir, { recursive: true })
  fs.mkdirSync(storageDir, { recursive: true })

  const env = {
    ...process.env,
    PORT: port,
    HOST: '127.0.0.1',
    QUIBBLE_IDENTITY_DIR: identityDir,
    QUIBBLE_UI_STORAGE: storageDir,
  }

  const child = spawn(process.execPath, ['dist/server/server.js'], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  // Wait for the server to be listening on the specified port
  let ready = false
  child.stdout!.on('data', (chunk) => {
    const text = chunk.toString()
    process.stdout.write(`[server:${name}] ${text}`)
    if (text.includes(port)) {
      ready = true
    }
  })

  child.stderr!.on('data', (chunk) => {
    process.stderr.write(`[server:${name}-err] ${chunk.toString()}`)
  })

  await pollUntil(() => ready, {
    timeoutMs: 15000,
    intervalMs: 500,
    label: `Server ${name} on port ${port} startup`,
  })

  return {
    name,
    port,
    identityDir,
    storageDir,
    process: child,
  }
}

export async function launchBrowser(
  chromePath: string,
  port: string,
  url: string
): Promise<{ process: ChildProcess; cdp: any; userDataDir: string }> {
  const userDataDir = path.join(os.tmpdir(), `quibble-e2e-${port}-${Date.now()}`)
  fs.mkdirSync(userDataDir, { recursive: true })

  const isCI = process.env.CI === 'true' || process.env.HEADLESS === 'true'
  const chromeFlags = [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1024,768',
    ...(isCI ? ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage'] : []),
  ]

  const browserProcess = spawn(
    chromePath,
    [
      `--user-data-dir=${userDataDir}`,
      `--remote-debugging-port=${port}`,
      ...chromeFlags,
      url,
    ],
    { detached: true, stdio: 'ignore' }
  )
  browserProcess.unref()

  // Wait for remote debugging port to open
  await wait(3000)

  let cdp
  try {
    cdp = await CDP({ port: Number(port) })
  } catch (err: any) {
    throw new Error(`Failed to connect to Chrome DevTools Protocol on port ${port}: ${err.message}`)
  }

  await cdp.Runtime.enable()
  await cdp.Page.enable()

  return {
    process: browserProcess,
    cdp,
    userDataDir,
  }
}
