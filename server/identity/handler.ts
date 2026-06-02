/**
 * WebSocket handlers for identity operations.
 * Covers seed phrase download, seed phrase import, and local database reset.
 */

import b4a from 'b4a'
import { getSeedPhrase, importSeedPhrase } from '../../lib/identity.js'
import type { PipelineContext } from '../context.js'

/** Generates the seed phrase for the current identity and sends it to the client as a downloadable text file. */
export async function downloadSeedPhrase (ctx: PipelineContext) {
  const { ws, identity } = ctx
  const phrase = await getSeedPhrase({ dir: identity.dir, name: identity.name || 'anon' })
  const shortKey = b4a.toString(identity.publicKey, 'hex').slice(0, 12)
  ws.send(JSON.stringify({
    type: 'seed-phrase-download',
    fileName: `quibble-seed-${shortKey}.txt`,
    content: `${phrase}\n`
  }))
}

/** Imports a 24-word seed phrase, restores the corresponding identity, and restarts the server. */
export async function importSeedPhraseHandler (ctx: PipelineContext) {
  const { ws, identity, scheduleIdentityReload, msg } = ctx
  const phrase = String(msg.seedPhrase || '').trim()
  if (!phrase) {
    ws.send(JSON.stringify({ type: 'error', message: 'Empty seed phrase.' }))
    return
  }
  const words = phrase.split(/\s+/)
  if (words.length !== 24) {
    ws.send(JSON.stringify({ type: 'error', message: `Seed phrase must be exactly 24 words (got ${words.length}).` }))
    return
  }
  try {
    const result = await importSeedPhrase(phrase, { dir: identity.dir, name: identity.name || 'anon' })
    ws.send(JSON.stringify({ type: 'seed-phrase-imported', publicKey: ('publicKey' in result ? result.publicKey : null) || null }))
  } catch (err) {
    ws.send(JSON.stringify({ type: 'error', message: `Seed phrase import failed: ${(err as Error).message}` }))
    return
  }
  scheduleIdentityReload()
}

/** Wipes all local storage and restarts the server process with a clean state. */
export function resetLocalDb (ctx: PipelineContext) {
  ctx.ws.send(JSON.stringify({ type: 'local-db-reset-ready' }))
  ctx.scheduleLocalReset()
}
