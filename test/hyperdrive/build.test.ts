import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// dist/test/hyperdrive/ -> ../../.. -> project root
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const HD = path.join(ROOT, 'hyperdrive')

test('build:hyperdrive exits 0', () => {
  const result = spawnSync('pnpm', ['run', 'build:hyperdrive'], {
    cwd: ROOT,
    encoding: 'utf-8',
    timeout: 120_000
  })
  if (result.status !== 0) {
    assert.fail(`build:hyperdrive failed (exit ${result.status}):\n${result.stdout}\n${result.stderr}`)
  }
  assert.equal(result.status, 0)
})

test('hyperdrive/ directory exists after build', () => {
  assert.ok(existsSync(HD), 'hyperdrive/ directory missing')
})

test('compiled server entry exists', () => {
  assert.ok(existsSync(path.join(HD, 'server', 'server.js')), 'hyperdrive/server/server.js missing')
})

test('compiled lib entry exists', () => {
  assert.ok(existsSync(path.join(HD, 'lib', 'quibble.js')), 'hyperdrive/lib/quibble.js missing')
})

test('compiled client JS exists', () => {
  assert.ok(existsSync(path.join(HD, 'client', 'app.js')), 'hyperdrive/client/app.js missing')
})

test('static assets co-located in hyperdrive/client/', () => {
  for (const file of ['index.html', 'styles.css', 'mascot_icon.webp', 'ui.desktop.css', 'ui.mobile.css']) {
    assert.ok(existsSync(path.join(HD, 'client', file)), `hyperdrive/client/${file} missing`)
  }
})

test('hyperdrive/package.json is valid JSON', () => {
  const pkgPath = path.join(HD, 'package.json')
  assert.ok(existsSync(pkgPath), 'hyperdrive/package.json missing')
  assert.doesNotThrow(() => JSON.parse(readFileSync(pkgPath, 'utf-8')))
})

test('hyperdrive/package.json has required Pear fields', () => {
  const pkg = JSON.parse(readFileSync(path.join(HD, 'package.json'), 'utf-8'))
  assert.equal(pkg.main, 'server/server.js', 'main should point to server/server.js')
  assert.equal(pkg.type, 'module', 'type should be module')
  assert.ok(pkg.pear, 'pear field missing')
  assert.equal(typeof pkg.pear.type, 'string', 'pear.type should be a string')
  assert.ok(pkg.dependencies && typeof pkg.dependencies === 'object', 'dependencies missing')
})

test('hyperdrive/package.json contains no devDependencies', () => {
  const pkg = JSON.parse(readFileSync(path.join(HD, 'package.json'), 'utf-8'))
  assert.equal(pkg.devDependencies, undefined, 'devDependencies should not be present')
})

test('hyperdrive/package.json dependencies match source package.json', () => {
  const srcPkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf-8'))
  const hdPkg = JSON.parse(readFileSync(path.join(HD, 'package.json'), 'utf-8'))
  assert.deepEqual(hdPkg.dependencies, srcPkg.dependencies, 'dependencies should match source package.json')
})
