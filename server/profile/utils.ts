/**
 * Pure utility functions for the profile domain.
 */

/** Generates a random anonymous username in the format anon1000–anon9999. */
export function generateAnonUsername (): string {
  return `anon${Math.floor(1000 + Math.random() * 9000)}`
}

/** Normalises a raw presence value to 'active' or 'away'. Treats 'online' as 'active'. */
export function normalizePresenceStatus (value: unknown): string {
  const status = String(value || 'active').toLowerCase()
  if (status === 'active' || status === 'away') return status
  if (status === 'online') return 'active'
  return 'away'
}
