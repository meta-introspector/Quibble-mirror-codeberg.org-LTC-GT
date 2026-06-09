#!/usr/bin/env node
/**
 * Copies third-party browser bundles that the no-bundler client loads via
 * <script> tags into client/vendor/.
 *
 * The client is plain script tags sharing one global scope (no imports), so
 * libraries must arrive as prebuilt UMD bundles that attach to window. PeerJS
 * ships exactly that as dist/peerjs.min.js (sets window.Peer).
 *
 * Run on install and before every build so client/vendor/ tracks the pinned
 * dependency versions.
 */

import { copyFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const VENDOR = join(ROOT, 'client', 'vendor')

const FILES = [
  ['node_modules/peerjs/dist/peerjs.min.js', 'peerjs.min.js']
]

mkdirSync(VENDOR, { recursive: true })
for (const [from, to] of FILES) {
  copyFileSync(join(ROOT, from), join(VENDOR, to))
  console.log('vendor:', to)
}
