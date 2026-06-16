/**
 * Voice call helpers for Quibble.
 *
 * Real-time audio flows over WebRTC via PeerJS. Signaling (offers, answers,
 * ICE candidates) is relayed through the existing Autobase channel rather
 * than a PeerServer broker - no separate signaling server needed.
 *
 * TURN servers are included by default so calls work across different
 * networks (symmetric NAT, firewalls, carrier-grade NAT, etc.).
 *
 * ┌─────────┐     Autobase signaling (SDP/ICE)    ┌─────────┐
 * │  Peer A │ ──── Hyperswarm replication ─────────│  Peer B │
 * │ Browser │                                      │ Browser │
 * │   ↕     │ ←──── WebRTC P2P media ─────→       │   ↕     │
 * │  RTC    │   (DTLS/SRTP encrypted)              │  RTC    │
 * └─────────┘                                      └─────────┘
 *
 * Call lifecycle announcements (start/join/end) go through Autobase
 * so all room members see call activity in the feed.
 */

export const VOICE_PROTOCOL = 'quibble-voice-webrtc'
