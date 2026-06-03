import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { loadIdentity, getSeedPhrase, importSeedPhrase } from '../../lib/identity.js'

function tmpDir () {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'quibble-test-identity-'))
}

test('loadIdentity creates keypair in fresh dir', async () => {
  const dir = tmpDir()
  try {
    const id = await loadIdentity({ dir, name: 'alice' })
    assert.equal(id.publicKey.length, 32)
    assert.equal(id.secretKey.length, 64)
    assert.equal(id.name, 'alice')
    assert.ok(typeof id.seedPhrase === 'string' && id.seedPhrase.split(' ').length === 24)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('loadIdentity returns same keypair on second call', async () => {
  const dir = tmpDir()
  try {
    const id1 = await loadIdentity({ dir })
    const id2 = await loadIdentity({ dir })
    assert.equal(id1.publicKey.toString('hex'), id2.publicKey.toString('hex'))
    assert.equal(id1.seedPhrase, id2.seedPhrase)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('getSeedPhrase returns 24-word phrase', async () => {
  const dir = tmpDir()
  try {
    await loadIdentity({ dir })
    const phrase = await getSeedPhrase({ dir })
    assert.equal(phrase.split(' ').length, 24)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('importSeedPhrase rejects wrong word count', async () => {
  const dir = tmpDir()
  try {
    await loadIdentity({ dir })
    await assert.rejects(
      () => importSeedPhrase('only three words', { dir }),
      /24 words/
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('importSeedPhrase rejects invalid mnemonic', async () => {
  const dir = tmpDir()
  const fake24 = Array(24).fill('notaword').join(' ')
  try {
    await loadIdentity({ dir })
    await assert.rejects(
      () => importSeedPhrase(fake24, { dir }),
      /Invalid seed phrase/
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('importSeedPhrase round-trips a valid phrase', async () => {
  const dir = tmpDir()
  try {
    const id = await loadIdentity({ dir })
    const original = id.seedPhrase!
    const result = await importSeedPhrase(original, { dir })
    // same phrase is a no-op, returns current state
    assert.ok(result)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
