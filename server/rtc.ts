import os from 'node:os'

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
 * TODO: 
 * Returns the default ICE server list.
 * Always includes two public STUN servers.
 * TURN servers are added only when TURN_USERNAME and TURN_CREDENTIAL env vars are set.
 */
export function getDefaultIceServers (): IceServer[] {
  const servers: IceServer[] = [
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.relay.metered.ca:80' },
  ]
  const turnUsername = process.env.TURN_USERNAME
  const turnCredential = process.env.TURN_CREDENTIAL
  if (turnUsername && turnCredential) {
    servers.push(
      { urls: 'turn:global.relay.metered.ca:80', username: turnUsername, credential: turnCredential },
      { urls: 'turn:global.relay.metered.ca:80?transport=tcp', username: turnUsername, credential: turnCredential },
      { urls: 'turn:global.relay.metered.ca:443', username: turnUsername, credential: turnCredential },
      { urls: 'turn:global.relay.metered.ca:443?transport=tcp', username: turnUsername, credential: turnCredential }
    )
  }

  return servers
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
