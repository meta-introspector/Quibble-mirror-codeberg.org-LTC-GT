/**
 * Cryptographic primitives for the Quibble friend protocol.
 *
 * All functions operate purely on identity keys (Ed25519/X25519) and have no
 * dependency on the P2P node or server context — safe to use anywhere.
 */

import { createRequire } from 'node:module'
import b4a from 'b4a'

const require = createRequire(import.meta.url)
const sodium = require('sodium-universal')

export const HEX_KEY_RE = /^[a-f0-9]{64}$/i

/**
 * Derive a shared DM encryption key via X25519 ECDH.
 * Both parties compute DH(myX25519Secret, theirX25519Public) independently and
 * arrive at the same result — no key material is ever transmitted over the wire.
 */
export function deriveDmEncryptionKey (mySecretKey: Buffer, theirPublicKeyHex: string): Buffer {
  const theirPk = b4a.from(theirPublicKeyHex, 'hex')

  const myX25519Sk = b4a.allocUnsafe(sodium.crypto_box_SECRETKEYBYTES)
  sodium.crypto_sign_ed25519_sk_to_curve25519(myX25519Sk, mySecretKey)

  const theirX25519Pk = b4a.allocUnsafe(sodium.crypto_box_PUBLICKEYBYTES)
  sodium.crypto_sign_ed25519_pk_to_curve25519(theirX25519Pk, theirPk)

  const shared = b4a.allocUnsafe(sodium.crypto_scalarmult_BYTES)
  sodium.crypto_scalarmult(shared, myX25519Sk, theirX25519Pk)

  const key = b4a.allocUnsafe(sodium.crypto_secretbox_KEYBYTES)
  sodium.crypto_generichash(key, b4a.concat([b4a.from('quibble-dm-v1'), shared]))
  return key
}

/** Builds the canonical byte string that is signed/verified for a friend-accept message. */
export function friendAcceptSigData (fromKey: string, targetKey: string, dmRoomLink: string | null, timestamp: number): Buffer {
  return b4a.from(`friend-accept|${fromKey}|${targetKey}|${dmRoomLink ?? ''}|${timestamp}`)
}

/**
 * Encrypt a friend protocol message so only the intended recipient can read it.
 *
 * Converts both parties' Ed25519 identity keys to X25519, then seals the payload
 * with crypto_box_easy (X25519 key agreement + XSalsa20-Poly1305 AEAD).
 * A random 24-byte nonce is generated per message.
 *
 * Wire format: { enc, from, to, nonce, box }
 *   - enc:   algorithm tag, always "crypto_box"
 *   - from:  sender's identity public key (hex) — needed by receiver to open the box
 *   - to:    target's identity public key (hex) — used for fast rejection before decrypt
 *   - nonce: random 24 bytes (hex) — safe to transmit publicly
 *   - box:   ciphertext + 16-byte MAC (hex)
 */
export function encryptFriendMessage (
  payload: Record<string, unknown>,
  senderSecretKey: Buffer,
  senderPublicKeyHex: string,
  targetPublicKeyHex: string
): Buffer {
  const plaintext = b4a.from(JSON.stringify(payload))

  const senderX25519Sk = b4a.allocUnsafe(sodium.crypto_box_SECRETKEYBYTES)
  sodium.crypto_sign_ed25519_sk_to_curve25519(senderX25519Sk, senderSecretKey)

  const targetX25519Pk = b4a.allocUnsafe(sodium.crypto_box_PUBLICKEYBYTES)
  sodium.crypto_sign_ed25519_pk_to_curve25519(targetX25519Pk, b4a.from(targetPublicKeyHex, 'hex'))

  const nonce = b4a.allocUnsafe(sodium.crypto_box_NONCEBYTES)
  sodium.randombytes_buf(nonce)

  const ciphertext = b4a.allocUnsafe(plaintext.length + sodium.crypto_box_MACBYTES)
  sodium.crypto_box_easy(ciphertext, plaintext, nonce, targetX25519Pk, senderX25519Sk)

  return b4a.from(JSON.stringify({
    enc: 'crypto_box',
    from: senderPublicKeyHex,
    to: targetPublicKeyHex,
    nonce: b4a.toString(nonce, 'hex'),
    box: b4a.toString(ciphertext, 'hex')
  }))
}

/**
 * Decrypt an incoming friend protocol message.
 * Fast-rejects without decrypting if the envelope format is wrong, the "to" field
 * doesn't match our key, or the "from" field is not a valid hex key.
 * Returns null if decryption fails (wrong key, tampered ciphertext, bad nonce).
 */
export function decryptFriendMessage (
  buf: Buffer,
  receiverSecretKey: Buffer,
  receiverPublicKeyHex: string
): Record<string, unknown> | null {
  let envelope: Record<string, unknown>
  try { envelope = JSON.parse(b4a.toString(buf)) } catch { return null }

  if (envelope.enc !== 'crypto_box') return null
  if (String(envelope.to || '') !== receiverPublicKeyHex) return null
  if (!HEX_KEY_RE.test(String(envelope.from || ''))) return null

  try {
    const senderX25519Pk = b4a.allocUnsafe(sodium.crypto_box_PUBLICKEYBYTES)
    sodium.crypto_sign_ed25519_pk_to_curve25519(senderX25519Pk, b4a.from(String(envelope.from), 'hex'))

    const receiverX25519Sk = b4a.allocUnsafe(sodium.crypto_box_SECRETKEYBYTES)
    sodium.crypto_sign_ed25519_sk_to_curve25519(receiverX25519Sk, receiverSecretKey)

    const nonce = b4a.from(String(envelope.nonce || ''), 'hex')
    const ciphertext = b4a.from(String(envelope.box || ''), 'hex')
    if (ciphertext.length < sodium.crypto_box_MACBYTES) return null

    const plaintext = b4a.allocUnsafe(ciphertext.length - sodium.crypto_box_MACBYTES)
    const ok = sodium.crypto_box_open_easy(plaintext, ciphertext, nonce, senderX25519Pk, receiverX25519Sk)
    if (!ok) return null

    return JSON.parse(b4a.toString(plaintext))
  } catch { return null }
}
