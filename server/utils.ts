import os from 'node:os'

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

export function getDefaultIceServers (): IceServer[] {
  return [
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.relay.metered.ca:80' },
    { urls: 'turn:global.relay.metered.ca:80', username: 'e8dd65b92c81bce34e5765b8', credential: 'kMQuBG7UrDaAx3uv' },
    { urls: 'turn:global.relay.metered.ca:80?transport=tcp', username: 'e8dd65b92c81bce34e5765b8', credential: 'kMQuBG7UrDaAx3uv' },
    { urls: 'turn:global.relay.metered.ca:443', username: 'e8dd65b92c81bce34e5765b8', credential: 'kMQuBG7UrDaAx3uv' },
    { urls: 'turn:global.relay.metered.ca:443?transport=tcp', username: 'e8dd65b92c81bce34e5765b8', credential: 'kMQuBG7UrDaAx3uv' }
  ]
}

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

export function buildCallScopeKey (
  roomKey: string,
  scope: string | null | undefined,
  channelId: string | null | undefined,
  dmKey: string | null | undefined
): string {
  const roomPart = String(roomKey || '')
  const dmPart = dmKey ? String(dmKey) : ''
  const normalizedScope = String(scope || (dmPart ? 'dm' : 'text'))
  const normalizedChannel = dmPart ? '' : String(channelId || 'general')
  return `${roomPart}|${normalizedScope}|${normalizedChannel}|${dmPart}`
}
