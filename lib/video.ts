/**
 * Video call helpers for Quibble.
 *
 * Real-time media flows over WebRTC via PeerJS, with signaling relayed
 * through the existing Autobase channel. TURN is included by default so
 * calls work across symmetric NATs, firewalls and carrier-grade NAT.
 */

import { buildIceServers as buildDefaultIceServers } from './rtc-config.js'

/**
 * Build the ICE server list used by RTCPeerConnection on the client.
 * Passing a custom list (e.g. from QUIBBLE_ICE_SERVERS_JSON) returns it
 * verbatim; otherwise the shared default (Cloudflare STUN + Metered TURN).
 */
export function buildIceServers (custom: IceServer[] | null | undefined) {
  return buildDefaultIceServers({ custom })
}

export const VIDEO_PROTOCOL = 'quibble-video-webrtc'
