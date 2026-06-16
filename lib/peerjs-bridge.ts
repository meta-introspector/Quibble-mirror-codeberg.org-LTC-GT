/**
 * Pure helpers for tunnelling PeerJS signaling over Quibble's Autobase
 * 'call-signal' channel, plus codec-preference ordering.
 *
 * These are the canonical, DOM-free implementations and are covered by the
 * test suite. The browser client (client/app.calls.peerjs-adapter.ts) mirrors
 * them inline because it runs as plain <script> tags and cannot import modules.
 * Keep the two in sync.
 */

/** A PeerJS wire message (OFFER / ANSWER / CANDIDATE / LEAVE / EXPIRE …). */
export interface PeerjsMessage {
  type: string
  payload?: unknown
  dst?: string
  src?: string
}

/** The 'signal' payload we push through the DHT for a PeerJS message. */
export interface PeerjsSignal {
  kind: 'peerjs'
  from: string
  to: string
  pj: PeerjsMessage
}

/** Wrap an outbound PeerJS message for the DHT signaling channel. */
export function toCallSignal (msg: PeerjsMessage, localId: string): PeerjsSignal {
  return { kind: 'peerjs', from: localId, to: String(msg.dst || ''), pj: msg }
}

/**
 * Decide whether an inbound DHT signal should be handed to the local PeerJS
 * peer, and return the message (stamped with `src`) if so. Returns null for
 * our own signals or signals addressed to a different peer.
 */
export function inboundForLocal (signal: PeerjsSignal | null | undefined, localId: string): PeerjsMessage | null {
  if (!signal || signal.kind !== 'peerjs' || !signal.pj) return null
  if (signal.from === localId) return null
  if (signal.to && signal.to !== localId) return null
  return { ...signal.pj, src: signal.from }
}

/** Preferred video codec order (most efficient first). */
export const VIDEO_CODEC_ORDER = ['video/av1', 'video/vp9', 'video/vp8']
/** Preferred audio codec order. */
export const AUDIO_CODEC_ORDER = ['audio/opus']

/**
 * Stable-reorder a codec capability list so entries matching `preferred`
 * (by mimeType, case-insensitive) come first, in preferred order. Codecs not
 * in the list keep their original relative order at the end. Codecs absent
 * from the input are simply skipped, which is what gives automatic fallback
 * (e.g. AV1 is only promoted when the device can actually offer it).
 */
export function reorderCodecs<T extends { mimeType: string }> (codecs: T[], preferred: string[]): T[] {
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
