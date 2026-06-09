import os from 'node:os'
import { buildIceServers } from '../lib/rtc-config.js'

/**
 * 
 * Parses ICE server config from the QUIBBLE_ICE_SERVERS_JSON env var.
 * Expected format: JSON array of { urls, username?, credential? } objects.
 * Returns null if the env var is unset, empty, or invalid.
 */
export function parseIceServersFromEnv (): IceServer[] | null {
  const raw = String(process.env.QUIBBLE_ICE_SERVERS_JSON || '').trim()
  if (!raw) return null

  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return null

    const clean = parsed
      .map((entry: Record<string, unknown>) => {
        if (!entry || typeof entry !== 'object') return null
        const urls = Array.isArray(entry.urls)
          ? (entry.urls as unknown[]).map((url: unknown) => String(url || '').trim()).filter(Boolean)
          : (String(entry.urls || '').trim() ? [String(entry.urls || '').trim()] : [])
        if (urls.length === 0) return null

        const normalized: IceServer = { urls }
        if (entry.username !== undefined) normalized.username = String(entry.username)
        if (entry.credential !== undefined) normalized.credential = String(entry.credential)
        return normalized
      })
      .filter((x): x is IceServer => x !== null)

    return clean.length > 0 ? clean : null
  } catch {
    return null
  }
}

/**
 * Returns the default ICE server list pushed to clients.
 *
 * Defaults to Cloudflare STUN plus the shared Metered open-relay TURN, which
 * needs no setup. Set TURN_URL (with optional TURN_USERNAME / TURN_CREDENTIAL)
 * to point every client at your own TURN server instead.
 */
export function getDefaultIceServers (): IceServer[] {
  return buildIceServers({
    turnUrl: process.env.TURN_URL,
    turnUsername: process.env.TURN_USERNAME,
    turnCredential: process.env.TURN_CREDENTIAL
  })
}

/**
 * Returns HTTP URLs for all non-internal IPv4 network interfaces on the given port.
 * Used to display LAN access URLs in the console on startup.
 */
export function getLanUrls (port: number): string[] {
  const urls = []
  const interfaces = os.networkInterfaces()
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      if (!entry || entry.internal) continue
      if (entry.family !== 'IPv4') continue
      urls.push(`http://${entry.address}:${port}`)
    }
  }
  return [...new Set(urls)]
}
