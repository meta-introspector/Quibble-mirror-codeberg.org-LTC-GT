#!/usr/bin/env node
/**
 * Assembles a self-contained Hyperdrive-ready output directory at hyperdrive/.
 *
 * Steps:
 *   1. Build Tailwind CSS (client/styles.css)
 *   2. Compile TypeScript → dist/
 *   3. Copy compiled JS (dist/{client,server,lib,bin}) into hyperdrive/
 *   4. Copy static assets (html/css/webp/etc) from client/ into hyperdrive/client/
 *   5. Write hyperdrive/package.json with Pear metadata and runtime deps only
 *
 * The resulting hyperdrive/ dir is self-contained: seed it to Hyperdrive or
 * run with `pear dev ./hyperdrive` — no node_modules needed (Pear resolves deps).
 */

import { execSync } from 'node:child_process'
import { mkdirSync, cpSync, readdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '..')
const OUT = join(ROOT, 'hyperdrive')

const STATIC_EXTS = new Set(['.html', '.css', '.webp', '.png', '.svg', '.ico', '.woff2', '.jpg', '.jpeg'])

function run (label, cmd) {
  process.stdout.write(`  ${label}... `)
  execSync(cmd, { cwd: ROOT, stdio: 'pipe' })
  console.log('done')
}

console.log('\nBuilding Quibble for Hyperdrive\n')

run('CSS', 'pnpm run build:css')
run('TypeScript', 'pnpm run build:ts')

// Clean and create output dir
if (existsSync(OUT)) rmSync(OUT, { recursive: true })
mkdirSync(OUT)

// Copy compiled JS trees
for (const dir of ['client', 'server', 'lib', 'bin']) {
  const src = join(ROOT, 'dist', dir)
  if (existsSync(src)) {
    cpSync(src, join(OUT, dir), { recursive: true })
  }
}

// Copy static assets from client/ into hyperdrive/client/ alongside compiled JS
mkdirSync(join(OUT, 'client'), { recursive: true })
for (const file of readdirSync(join(ROOT, 'client'))) {
  if (STATIC_EXTS.has('.' + file.split('.').pop())) {
    cpSync(join(ROOT, 'client', file), join(OUT, 'client', file))
  }
}

// Copy vendored browser bundles (e.g. PeerJS) loaded via <script> tags
if (existsSync(join(ROOT, 'client', 'vendor'))) {
  cpSync(join(ROOT, 'client', 'vendor'), join(OUT, 'client', 'vendor'), { recursive: true })
}

// Generate hyperdrive/package.json — runtime only, Pear metadata
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'))
const hyperPkg = {
  name: pkg.name,
  version: pkg.version,
  description: pkg.description,
  type: pkg.type,
  main: 'server/server.js',
  pear: {
    type: 'terminal'
  },
  engines: pkg.engines,
  license: pkg.license,
  dependencies: pkg.dependencies
}
writeFileSync(join(OUT, 'package.json'), JSON.stringify(hyperPkg, null, 2) + '\n')

console.log(`\nHyperdrive build → hyperdrive/`)
console.log(`  Seed:  pear seed ./hyperdrive`)
console.log(`  Dev:   pear dev ./hyperdrive\n`)
