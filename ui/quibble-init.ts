/**
 * Quibble P2P node initialization.
 *
 * Corestore acquires a file lock on startup, so rapid restarts (hot reload,
 * crash recovery) can leave the lock briefly held by the exiting process.

 * Storage path defaults to identity.dir/storage-ui or QUIBBLE_UI_STORAGE.
 */

import { join } from 'node:path'
import { Quibble } from '../lib/quibble.js'

export async function initQuibble (identity: Identity) {
  const preferredStorage = process.env.QUIBBLE_UI_STORAGE || join(identity.dir!, 'storage-ui')

  const maxAttempts = 8
  const retryDelayMs = 500

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const quibble = new Quibble({ storage: preferredStorage, identity })
      await quibble.ready()
      return { quibble, storageDir: preferredStorage }
    } catch (err) {
      const message = String((err as Error)?.message || '')
      const lockBusy = message.includes('File descriptor could not be locked')
      if (!lockBusy) throw err

      if (attempt < maxAttempts) {
        console.warn(`⚠️  Corestore storage lock busy at ${preferredStorage}; retrying (${attempt}/${maxAttempts})…`)
        await new Promise(resolve => setTimeout(resolve, retryDelayMs))
        continue
      }

      throw new Error([
        `Corestore path is locked: ${preferredStorage}`,
        'Another Quibble process is likely still running.',
        'Close the other process (or wait for it to fully exit) and run pnpm dev again.',
        'To use a different persistent storage path, set QUIBBLE_UI_STORAGE=/path/to/storage pnpm dev.'
      ].join(' '))
    }
  }

  throw new Error('Failed to initialize persistent Corestore storage.')
}
