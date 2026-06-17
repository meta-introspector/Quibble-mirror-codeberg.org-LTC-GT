import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import {
  findChrome,
  cleanupProcesses,
  startServer,
  launchBrowser,
  pollUntil,
  evaluate,
  wait,
} from './helpers.js'

test('E2E: User Onboarding Flow', async () => {
  const chromePath = findChrome()
  if (!chromePath) {
    console.warn('Skipping onboarding E2E test: Google Chrome or Chromium not found.')
    return
  }

  const baseDir = path.resolve('.quibble-dev-e2e')
  if (fs.existsSync(baseDir)) {
    fs.rmSync(baseDir, { recursive: true, force: true })
  }

  // 1. Cleanup old processes
  cleanupProcesses([3003, 9222])
  await wait(1000)

  // 2. Start the dev server
  const server = await startServer('client-a', '3003', baseDir)

  let browser: any
  try {
    // 3. Launch Chrome and navigate to client
    browser = await launchBrowser(chromePath, '9222', 'http://127.0.0.1:3003')

    // 4. Wait for onboarding modal inputs
    await pollUntil(
      async () => await evaluate(browser.cdp, `Boolean(document.querySelector('#setupFullName'))`),
      { timeoutMs: 15000, label: 'onboarding modal inputs to render' }
    )

    // 5. Fill out and submit onboarding form
    const onboardExpression = `
      (() => {
        const n = document.querySelector('#setupFullName');
        const u = document.querySelector('#setupUsername');
        const s = document.querySelector('#setupSubmit');
        if (!n || !u || !s) return 'elements-missing';
        n.value = 'Alice';
        u.value = 'alice';
        n.dispatchEvent(new Event('input', { bubbles: true }));
        u.dispatchEvent(new Event('input', { bubbles: true }));
        s.click();
        return 'success';
      })()
    `
    const fillResult = await evaluate(browser.cdp, onboardExpression)
    assert.equal(fillResult, 'success', 'Onboarding fields filled and submitted')

    // 6. Wait for seed backup modal to display and click continue
    await pollUntil(
      async () => await evaluate(browser.cdp, `Boolean(document.querySelector('#btnSeedBackupContinue'))`),
      { timeoutMs: 10000, label: 'seed phrase backup modal continue button' }
    )

    await evaluate(browser.cdp, `document.querySelector('#btnSeedBackupContinue').click()`)

    // 7. Verify identity has been loaded and onboarding modal is closed
    const onboardingComplete = await pollUntil(
      async () => {
        const identityReady = await evaluate(browser.cdp, `state.boot?.identityReady`)
        const setupModalHidden = await evaluate(
          browser.cdp,
          `document.querySelector('#setupModal').classList.contains('hidden')`
        )
        return identityReady && setupModalHidden
      },
      { timeoutMs: 10000, label: 'onboarding setup flow to complete' }
    )
    assert.ok(onboardingComplete, 'Onboarding successfully completed, main UI visible')

    // Verify stored state
    const identityName = await evaluate(browser.cdp, `state.identity?.name`)
    assert.equal(identityName, 'Alice', 'Created identity matches name entered')
  } finally {
    // 8. Teardown
    if (browser) {
      try {
        await browser.cdp.close()
      } catch {}
      try {
        browser.process.kill('SIGKILL')
      } catch {}
      try {
        fs.rmSync(browser.userDataDir, { recursive: true, force: true })
      } catch {}
    }
    try {
      server.process.kill('SIGKILL')
    } catch {}
    cleanupProcesses([3003, 9222])
    if (fs.existsSync(baseDir)) {
      fs.rmSync(baseDir, { recursive: true, force: true })
    }
  }
})
