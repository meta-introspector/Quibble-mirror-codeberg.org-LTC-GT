import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// dist/test/server/ -> ../../.. -> project root
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

test('TypeScript compiles with no errors', () => {
  const result = spawnSync('npx', ['tsc', '--noEmit'], {
    cwd: ROOT,
    encoding: 'utf-8',
    timeout: 120_000
  })
  if (result.status !== 0) {
    assert.fail(`tsc failed (exit ${result.status}):\n${result.stdout}\n${result.stderr}`)
  }
  assert.equal(result.status, 0)
})
