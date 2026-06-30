/* ===================================================================
   PeerJS over the Quibble DHT
   ===================================================================
   PeerJS normally signals through a central PeerServer over WebSocket.
   Quibble has no central server - signaling already rides the Autobase
   'call-signal' channel that replicates over Hyperswarm. So instead of
   running a broker we give each PeerJS peer a custom socket.

   `Peer._createServerConnection()` is called from the PeerJS constructor
   via dynamic dispatch, so a subclass can return its own socket. Ours
   (DhtSignalingSocket) tunnels PeerJS wire messages (OFFER/ANSWER/
   CANDIDATE/…) through `sendCallSignal()` and feeds inbound ones back in.
   This keeps everything decentralised and works on Pear mobile, where no
   local Node server exists.

   The pure mapping + codec ordering below mirror lib/peerjs-bridge.ts,
   which is the tested copy. This file runs as a plain <script> (shared
   global scope, no imports), so the logic is duplicated here. Keep in sync.
   =================================================================== */

/* ─── PeerJS socket event names (stable enum string values) ─────────── */
const PJ_SOCKET_MESSAGE = 'message'

/* ─── ICE defaults (mirror lib/rtc-config.ts) ──────────────────────── */
const PJ_STUN_PRESETS: Record<string, IceServer> = {
  cloudflare: { urls: 'stun:stun.cloudflare.com:3478' },
  google: { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  metered: { urls: 'stun:stun.relay.metered.ca:80' },
  twilio: { urls: 'stun:global.stun.twilio.com:3478' }
}
const PJ_DEFAULT_TURN: IceServer[] = [
  { urls: 'turn:global.relay.metered.ca:80', username: 'e8dd65b92c81bce34e5765b8', credential: 'kMQuBG7UrDaAx3uv' },
  { urls: 'turn:global.relay.metered.ca:80?transport=tcp', username: 'e8dd65b92c81bce34e5765b8', credential: 'kMQuBG7UrDaAx3uv' },
  { urls: 'turn:global.relay.metered.ca:443', username: 'e8dd65b92c81bce34e5765b8', credential: 'kMQuBG7UrDaAx3uv' },
  { urls: 'turn:global.relay.metered.ca:443?transport=tcp', username: 'e8dd65b92c81bce34e5765b8', credential: 'kMQuBG7UrDaAx3uv' }
]
const PJ_VIDEO_CODEC_ORDER = ['video/av1', 'video/vp9', 'video/vp8']
const PJ_AUDIO_CODEC_ORDER = ['audio/opus']

/** Build the RTCConfiguration for a peer from server defaults + user settings. */
function buildClientRtcConfig (): RTCConfiguration {
  const s = state.settings
  const servers: IceServer[] = []

  // STUN
  const preset = s.stunPreset || 'cloudflare'
  if (preset === 'custom') {
    const url = (s.customStunUrl || '').trim()
    servers.push(url ? { urls: url } : PJ_STUN_PRESETS.cloudflare)
  } else {
    servers.push(PJ_STUN_PRESETS[preset] || PJ_STUN_PRESETS.cloudflare)
  }

  // TURN: a user-supplied relay replaces the shared default entirely.
  const turnUrl = (s.turnUrl || '').trim()
  if (turnUrl) {
    const entry: IceServer = { urls: turnUrl }
    if (s.turnUsername) entry.username = String(s.turnUsername)
    if (s.turnCredential) entry.credential = String(s.turnCredential)
    servers.push(entry)
  } else {
    const fromServer = (state.rtcIceServers || []).filter((e) => {
      const u = Array.isArray(e.urls) ? e.urls[0] : e.urls
      return String(u || '').startsWith('turn:')
    })
    servers.push(...(fromServer.length ? fromServer : PJ_DEFAULT_TURN))
  }

  return { iceServers: servers as RTCIceServer[] }
}

/* ─── Pure bridge mapping (mirror lib/peerjs-bridge.ts) ─────────────── */

interface PeerjsWireMessage { type: string; payload?: unknown; dst?: string; src?: string }
interface PeerjsSignal { kind: 'peerjs'; from: string; to: string; pj: PeerjsWireMessage }

function pjToCallSignal (msg: PeerjsWireMessage, localId: string): PeerjsSignal {
  return { kind: 'peerjs', from: localId, to: String(msg.dst || ''), pj: msg }
}

function pjInboundForLocal (signal: PeerjsSignal | null | undefined, localId: string): PeerjsWireMessage | null {
  if (!signal || signal.kind !== 'peerjs' || !signal.pj) return null
  if (signal.from === localId) return null
  if (signal.to && signal.to !== localId) return null
  return { ...signal.pj, src: signal.from }
}

function pjReorderCodecs<T extends { mimeType: string }> (codecs: T[], preferred: string[]): T[] {
  const lower = preferred.map((m) => m.toLowerCase())
  const rank = (codec: T) => {
    const idx = lower.indexOf(String(codec.mimeType || '').toLowerCase())
    return idx === -1 ? preferred.length : idx
  }
  return codecs
    .map((codec, index) => ({ codec, index }))
    .sort((a, b) => (rank(a.codec) - rank(b.codec)) || (a.index - b.index))
    .map((entry) => entry.codec)
}

/* ─── Tiny event emitter for the socket shim ───────────────────────── */
class PjEmitter {
  private _listeners = new Map<string, ((...args: unknown[]) => void)[]>()
  on (event: string, fn: (...args: unknown[]) => void) {
    const arr = this._listeners.get(event) || []
    arr.push(fn)
    this._listeners.set(event, arr)
    return this
  }
  emit (event: string, ...args: unknown[]) {
    for (const fn of this._listeners.get(event) || []) {
      try { fn(...args) } catch (err) { console.error('[peerjs-dht] listener error', err) }
    }
  }
  removeAllListeners () { this._listeners.clear() }
}

interface DhtTransport { localId: () => string; send: (signal: PeerjsSignal) => void }

/**
 * Replacement for PeerJS's WebSocket Socket. Emits 'message' for inbound
 * signaling and forwards outbound signaling over the DHT.
 */
class DhtSignalingSocket extends PjEmitter {
  private _id: string | null = null
  private _transport: DhtTransport
  constructor (transport: DhtTransport) { super(); this._transport = transport }

  // PeerJS calls start(id, token) synchronously from the constructor.
  start (id: string) {
    this._id = id
    // Open on a microtask so peer.on('open') listeners are attached first.
    Promise.resolve().then(() => this.emit(PJ_SOCKET_MESSAGE, { type: 'OPEN' }))
  }

  send (data: PeerjsWireMessage) {
    if (!data || !data.type || data.type === 'HEARTBEAT') return
    const localId = this._id || this._transport.localId()
    this._transport.send(pjToCallSignal(data, localId))
  }

  /** Feed an inbound PeerJS message in from the DHT. */
  deliver (msg: PeerjsWireMessage) { this.emit(PJ_SOCKET_MESSAGE, msg) }

  close () { this.removeAllListeners() }
}

/* ─── Peer subclass that uses the DHT socket ───────────────────────── */
class DhtPeer extends (Peer as PeerJsConstructor) {
  _createServerConnection () {
    const self = this as unknown as PeerJsInstance
    const transport = self._options.__dht as DhtTransport
    const socket = new DhtSignalingSocket(transport)
    socket.on(PJ_SOCKET_MESSAGE, (data: unknown) => self._handleMessage(data as PeerjsWireMessage))
    return socket
  }
}

/** The live socket of the current peer, used to route inbound DHT signals. */
let activeDhtSocket: DhtSignalingSocket | null = null

/** PeerJS ids must be alphanumeric; Hypercore pubkey hex already qualifies. */
function toPeerId (pubHex: string): string { return String(pubHex || '') }

/** Create a PeerJS peer whose signaling rides the Quibble DHT. */
function createDhtPeer (localPeerId: string): PeerJsInstance {
  const transport: DhtTransport = {
    localId: () => getLocalPeerId() || localPeerId,
    send: (signal) => sendCallSignal(signal as unknown as Record<string, unknown>)
  }
  const peer = new DhtPeer(toPeerId(localPeerId), {
    __dht: transport,
    config: buildClientRtcConfig(),
    debug: 0
  } as unknown as Record<string, unknown>) as unknown as PeerJsInstance
  activeDhtSocket = peer._socket as DhtSignalingSocket
  return peer
}

/** Route a DHT 'call-signal' carrying a PeerJS message into the local peer. */
function routeInboundPeerjsSignal (signal: PeerjsSignal | null | undefined) {
  const localId = getLocalPeerId() || ''
  const msg = pjInboundForLocal(signal, localId)
  if (!msg || !activeDhtSocket) return
  activeDhtSocket.deliver(msg)
}

function clearActiveDhtSocket () {
  activeDhtSocket = null
}

/**
 * Prefer AV1 > VP9 > VP8 for video and Opus for audio on a peer connection.
 * No-ops (graceful fallback) when the browser lacks setCodecPreferences or
 * does not support a preferred codec.
 */
function applyCodecPreferences (pc: RTCPeerConnection) {
  try {
    if (typeof RTCRtpReceiver === 'undefined' || typeof RTCRtpReceiver.getCapabilities !== 'function') return
    for (const transceiver of pc.getTransceivers()) {
      const kind = transceiver.sender?.track?.kind || transceiver.receiver?.track?.kind
      if (kind !== 'video' && kind !== 'audio') continue
      if (typeof transceiver.setCodecPreferences !== 'function') continue
      const caps = RTCRtpReceiver.getCapabilities(kind)
      if (!caps?.codecs?.length) continue
      const order = kind === 'video' ? PJ_VIDEO_CODEC_ORDER : PJ_AUDIO_CODEC_ORDER
      const ordered = pjReorderCodecs(caps.codecs, order)
      try { transceiver.setCodecPreferences(ordered) } catch { /* unsupported codec set */ }
    }
  } catch (err) {
    console.warn('[peerjs-dht] codec preference skipped', err)
  }
}
