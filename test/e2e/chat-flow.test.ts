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

test('E2E: Room Chat Flow', async () => {
  const chromePath = findChrome()
  if (!chromePath) {
    console.warn('Skipping chat flow E2E test: Google Chrome or Chromium not found.')
    return
  }

  const baseDir = path.resolve('.quibble-dev-e2e-chat')
  if (fs.existsSync(baseDir)) {
    fs.rmSync(baseDir, { recursive: true, force: true })
  }

  // 1. Cleanup old processes
  cleanupProcesses([3003, 3004, 9222, 9223])
  await wait(1000)

  // 2. Start local DHT testnet
  let testnet
  try {
    // @ts-ignore
    const { default: createTestnet } = await import('hyperdht/testnet.js')
    testnet = await createTestnet(3)
    process.env.QUIBBLE_DHT_BOOTSTRAP = JSON.stringify(testnet.bootstrap)
    console.log(`Launched local DHT testnet: ${JSON.stringify(testnet.bootstrap)}`)
  } catch (err: any) {
    console.warn(`Local DHT testnet startup failed: ${err.message}. Falling back to public DHT.`)
  }

  // 3. Start dual dev servers
  const serverA = await startServer('client-a', '3003', baseDir)
  const serverB = await startServer('client-b', '3004', baseDir)

  let browserA: any
  let browserB: any
  try {
    // 4. Launch Chrome instances
    browserA = await launchBrowser(chromePath, '9222', 'http://127.0.0.1:3003')
    browserB = await launchBrowser(chromePath, '9223', 'http://127.0.0.1:3004')

    // 5. Onboard Alice and Bob
    const onboardExpression = (name: string, username: string) => `
      (() => {
        const n = document.querySelector('#setupFullName');
        const u = document.querySelector('#setupUsername');
        const s = document.querySelector('#setupSubmit');
        if (!n || !u || !s) return 'elements-missing';
        n.value = '${name}';
        u.value = '${username}';
        n.dispatchEvent(new Event('input', { bubbles: true }));
        u.dispatchEvent(new Event('input', { bubbles: true }));
        s.click();
        return 'success';
      })()
    `

    await pollUntil(
      async () => await evaluate(browserA.cdp, `Boolean(document.querySelector('#setupFullName'))`),
      { timeoutMs: 15000, label: 'Alice onboarding modal' }
    )
    await pollUntil(
      async () => await evaluate(browserB.cdp, `Boolean(document.querySelector('#setupFullName'))`),
      { timeoutMs: 15000, label: 'Bob onboarding modal' }
    )

    await evaluate(browserA.cdp, onboardExpression('Alice', 'alice'))
    await evaluate(browserB.cdp, onboardExpression('Bob', 'bob'))

    // Wait for seed phrase modals
    await pollUntil(
      async () => await evaluate(browserA.cdp, `Boolean(document.querySelector('#btnSeedBackupContinue'))`),
      { timeoutMs: 10000, label: 'Alice backup continue' }
    )
    await pollUntil(
      async () => await evaluate(browserB.cdp, `Boolean(document.querySelector('#btnSeedBackupContinue'))`),
      { timeoutMs: 10000, label: 'Bob backup continue' }
    )

    // Click continue
    await evaluate(browserA.cdp, `document.querySelector('#btnSeedBackupContinue').click()`)
    await evaluate(browserB.cdp, `document.querySelector('#btnSeedBackupContinue').click()`)

    // Verify identity loaded on both
    await pollUntil(
      async () => {
        const identityReadyA = await evaluate(browserA.cdp, `state.boot?.identityReady`)
        const identityReadyB = await evaluate(browserB.cdp, `state.boot?.identityReady`)
        return identityReadyA && identityReadyB
      },
      { timeoutMs: 15000, label: 'both users identity setup ready' }
    )

    // 6. Alice creates a room
    await evaluate(browserA.cdp, `
      (() => {
        document.querySelector('#btnAddRoom')?.click();
        document.querySelector('#btnCreateRoom')?.click();
        const input = document.querySelector('#createRoomNameInput');
        if (!input) return 'no-input';
        input.value = 'E2E Room';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#btnCreateRoomContinue')?.click();
        return 'ok';
      })()
    `)

    // Wait for room key to be generated and stored in Alice's state
    const roomKey = await pollUntil(
      async () => {
        const keys = await evaluate(browserA.cdp, `[...state.rooms.keys()]`)
        return keys.length > 0 ? keys[0] : null
      },
      { timeoutMs: 15000, label: "Alice's room creation to complete" }
    )
    assert.ok(roomKey, 'Room successfully created on Alice side')

    // Get invite link
    const roomLink = await evaluate(browserA.cdp, `state.rooms.get('${roomKey}')?.link`)
    assert.ok(roomLink, 'Invite link is generated')

    // 7. Bob joins the room using the invite link
    await evaluate(browserB.cdp, `
      (() => {
        document.querySelector('#btnAddRoom')?.click();
        const input = document.querySelector('#joinLinkInput');
        if (!input) return 'no-input';
        input.value = '${roomLink}';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#btnJoinRoom')?.click();
        return 'ok';
      })()
    `)

    // Wait for the room to appear in Bob's state
    await pollUntil(
      async () => await evaluate(browserB.cdp, `state.rooms.has('${roomKey}')`),
      { timeoutMs: 25000, label: 'Bob to see the joined room in state' }
    )

    // 8. Select the room on both clients
    await evaluate(browserA.cdp, `selectRoom('${roomKey}')`)
    await evaluate(browserB.cdp, `selectRoom('${roomKey}')`)

    // Wait for room to be writable for Alice (creator)
    await pollUntil(
      async () => await evaluate(browserA.cdp, `state.rooms.get('${roomKey}')?.writable`),
      { timeoutMs: 25000, label: 'Alice room to become writable' }
    )

    // 9. Alice sends a message
    await evaluate(browserA.cdp, `
      (() => {
        const input = document.querySelector('#messageInput');
        if (!input) return 'no-input';
        input.value = 'Hello Bob! Welcome to E2E Room!';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const event = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true });
        input.dispatchEvent(event);
        return 'sent';
      })()
    `)

    // 10. Verify Bob receives Alice's message in the DOM
    const messageReceived = await pollUntil(
      async () => {
        return await evaluate(browserB.cdp, `
          (() => {
            const els = Array.from(document.querySelectorAll('#messages .text-quibble-text-s'));
            return els.some(el => el.innerText.includes('Hello Bob! Welcome to E2E Room!'));
          })()
        `)
      },
      { timeoutMs: 30000, label: "Bob's DOM to show Alice's message" }
    )
    assert.ok(messageReceived, "Bob successfully received Alice's room message in the DOM")

  } finally {
    // 11. Teardown
    if (browserA) {
      try {
        await browserA.cdp.close()
      } catch {}
      try {
        browserA.process.kill('SIGKILL')
      } catch {}
      try {
        fs.rmSync(browserA.userDataDir, { recursive: true, force: true })
      } catch {}
    }
    if (browserB) {
      try {
        await browserB.cdp.close()
      } catch {}
      try {
        browserB.process.kill('SIGKILL')
      } catch {}
      try {
        fs.rmSync(browserB.userDataDir, { recursive: true, force: true })
      } catch {}
    }
    try {
      serverA.process.kill('SIGKILL')
    } catch {}
    try {
      serverB.process.kill('SIGKILL')
    } catch {}
    if (testnet) {
      try {
        await testnet.destroy()
      } catch {}
    }
    cleanupProcesses([3003, 3004, 9222, 9223])
    if (fs.existsSync(baseDir)) {
      fs.rmSync(baseDir, { recursive: true, force: true })
    }
  }
})
