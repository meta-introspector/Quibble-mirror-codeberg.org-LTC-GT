/**
 * Single source of truth for ICE (STUN/TURN) configuration.
 *
 * Defaults are chosen to work with zero setup: Cloudflare STUN (no account
 * needed) plus Metered's shared open-relay TURN. The shared TURN credentials
 * are public and rate-limited — users who need reliable relay should enter
 * their own TURN server in Settings. See docs/stun-turn.md.
 *
 * Used by the Node server (server/rtc.ts) and the test suite. The browser
 * client mirrors this logic in client/app.calls.peerjs-adapter.ts because it
 * runs as plain <script> tags and cannot import modules.
 */

export const STUN_PRESETS: Record<string, IceServer> = {
  cloudflare: { urls: 'stun:stun.cloudflare.com:3478' },
  google: { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  metered: { urls: 'stun:stun.relay.metered.ca:80' },
  twilio: { urls: 'stun:global.stun.twilio.com:3478' }
}

export const DEFAULT_STUN: IceServer = STUN_PRESETS.cloudflare

/** Metered open-relay TURN — shared static credentials, no signup required. */
const METERED_USER = 'e8dd65b92c81bce34e5765b8'
const METERED_CRED = 'kMQuBG7UrDaAx3uv'
export const DEFAULT_TURN: IceServer[] = [
  { urls: 'turn:global.relay.metered.ca:80', username: METERED_USER, credential: METERED_CRED },
  { urls: 'turn:global.relay.metered.ca:80?transport=tcp', username: METERED_USER, credential: METERED_CRED },
  { urls: 'turn:global.relay.metered.ca:443', username: METERED_USER, credential: METERED_CRED },
  { urls: 'turn:global.relay.metered.ca:443?transport=tcp', username: METERED_USER, credential: METERED_CRED }
]

export interface BuildIceOpts {
  /** Verbatim override (e.g. QUIBBLE_ICE_SERVERS_JSON). Wins over everything. */
  custom?: IceServer[] | null
  stunPreset?: string
  customStunUrl?: string
  turnUrl?: string
  turnUsername?: string
  turnCredential?: string
}

/** Resolve the STUN entry from a preset name or an explicit custom URL. */
export function getStunEntry (stunPreset?: string, customStunUrl?: string): IceServer {
  const preset = stunPreset || 'cloudflare'
  if (preset === 'custom') {
    const url = (customStunUrl || '').trim()
    return url ? { urls: url } : DEFAULT_STUN
  }
  return STUN_PRESETS[preset] || DEFAULT_STUN
}

/**
 * Build the ICE server list. A user-supplied TURN URL replaces the shared
 * default relay entirely (the user's own relay is authoritative).
 */
export function buildIceServers (opts: BuildIceOpts = {}): IceServer[] {
  if (Array.isArray(opts.custom) && opts.custom.length > 0) return opts.custom

  const servers: IceServer[] = [getStunEntry(opts.stunPreset, opts.customStunUrl)]

  const turnUrl = (opts.turnUrl || '').trim()
  if (turnUrl) {
    const entry: IceServer = { urls: turnUrl }
    if (opts.turnUsername) entry.username = String(opts.turnUsername)
    if (opts.turnCredential) entry.credential = String(opts.turnCredential)
    servers.push(entry)
  } else {
    servers.push(...DEFAULT_TURN)
  }

  return servers
}
