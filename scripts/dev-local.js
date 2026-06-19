#!/usr/bin/env node
/**
 * Starts a local DHT testnet and launches the dual dev servers connected to it.
 * This enables reliable manual testing on the same machine without NAT/routing issues.
 *
 * Run: node scripts/dev-local.js
 */

import { spawn } from 'node:child_process';
import createTestnet from 'hyperdht/testnet.js';

async function main() {
  console.log('[dev-local] Starting local DHT testnet...');
  const testnet = await createTestnet(3);
  const bootstrap = JSON.stringify(testnet.bootstrap);
  console.log(`[dev-local] DHT testnet running. Bootstrap: ${bootstrap}`);

  console.log('[dev-local] Launching dev:dual servers...');
  const devDual = spawn('pnpm', ['run', 'dev:dual'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      QUIBBLE_DHT_BOOTSTRAP: bootstrap
    }
  });

  const cleanup = async () => {
    console.log('\n[dev-local] Shutting down dev servers and local testnet...');
    try { devDual.kill('SIGINT'); } catch {}
    try { await testnet.destroy(); } catch {}
    process.exit(0);
  };

  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
}

main().catch((err) => {
  console.error('[dev-local] Failed to start:', err);
  process.exit(1);
});
