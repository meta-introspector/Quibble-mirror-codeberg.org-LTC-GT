# Voice & Video Calling — Implementation Overview

This document describes the end-to-end architecture of Quibble's voice and video calling feature, intended as a walkthrough for code review.

---

## Architecture summary

Calls are fully peer-to-peer. There is no dedicated media server or signaling broker. Instead:

- **WebRTC (via PeerJS)** carries audio/video media between peers.
- **Autobase** carries all signaling messages — call announcements (`start-call`, `join-call`, `end-call`) and PeerJS wire messages (`call-signal`).
- Peer identities are **Hypercore public key hex strings**, which are also valid PeerJS peer IDs.

The key design choice is that PeerJS is configured with a custom socket (`DhtSignalingSocket`) that tunnels PeerJS's internal OFFER/ANSWER/CANDIDATE frames through Autobase instead of through a WebSocket broker. This is how a fully decentralised signaling path is achieved.


## File map

| File | Responsibility |
|---|---|
| [client/app.calls.calling.ts](client/app.calls.calling.ts) | Core call lifecycle: `startCall`, `joinCall`, `endCall`, mesh management, media acquisition |
| [client/app.calls.peerjs-adapter.ts](client/app.calls.peerjs-adapter.ts) | DHT socket shim, `DhtPeer` subclass, codec ordering, ICE config |
| [client/app.calls.calling.ui.ts](client/app.calls.calling.ui.ts) | `renderCallUi`, show/hide call stage, inline voice controls |
| [client/app.calls.dm-stage.ts](client/app.calls.dm-stage.ts) | DM call stage rendering, speaking monitors, `monitorStreamVolume` |
| [client/app.calls.voice-stage.ts](client/app.calls.voice-stage.ts) | Voice channel stage: tiles, per-peer speaking rings, video toggle |
| [client/app.calls.presence-members.ts](client/app.calls.presence-members.ts) | Mic/camera toggles, bitrate management, call recording |
| [client/app.chat.channels-calls.ts](client/app.chat.channels-calls.ts) | Channel list rendering, voice channel participant display, UI button wiring |
| [server/calls/handler.ts](server/calls/handler.ts) | Server-side handlers: validate and append call events to Autobase |
| [server/calls/tracker.ts](server/calls/tracker.ts) | In-memory active-call registry per scope (room + channel) |


## Call types

### DM calls
Direct message calls between two users. When a call is started, the remote peer receives a ringtone dialog. The call stage shows avatar cards (or video tiles when cameras are on).

### Voice channel calls (Discord-style)
Persistent channels in a room. Activity is visible in the channel list sidebar. Users click **Join** when they want to participate. The local user can stay in a voice channel while browsing chat in other channels. 

## Call lifecycle

### 1. Initiator starts a call — `startCall(mode, options)`

File: [client/app.calls.calling.ts:404](client/app.calls.calling.ts#L404)

1. `resolveCallScope` determines the room, channel ID, and scope type (`voice` vs `text`/DM) from current UI state.
2. Access checks: banned/kicked users are blocked.
3. A unique `callId` is generated (`Date.now().toString(36)` + random hex).
4. `requestCallMedia(mode)` acquires the local `MediaStream` from `getUserMedia`. For audio-only calls, a dummy black video track is added so every PeerJS connection always has a video sender (needed later for `replaceTrack` when the camera is toggled on).
5. `state.activeCall`, `state.localCallStream`, and `state.localMedia` are populated.
6. `ensurePeer()` creates the local PeerJS peer (backed by `DhtSignalingSocket`).
7. The call stage UI is shown: `showVoiceChannelStage()` for voice channels, `showDmCallStage()` for DMs, or inline controls for sidebar-mode voice.
8. A `start-call` message is sent over Autobase so other room members are notified.

### 2. Media acquisition — `requestCallMedia(mode)`

File: [client/app.calls.calling.ts:297](client/app.calls.calling.ts#L297)

- Reads per-call settings: echo cancellation, noise suppression, auto-gain, preferred mic device, HD resolution caps.
- Falls back from video+audio to audio-only if `getUserMedia` fails for video.
- If the resulting stream has no video tracks (e.g. user denied camera), a dummy 16×16 black canvas track is injected. This guarantees every outgoing PeerJS connection has a video sender so `replaceTrack` works when the camera is later enabled without renegotiation.

### 3. Remote peer receives the start event — `onIncomingCallStart`

File: [client/app.calls.calling.ts:523](client/app.calls.calling.ts#L523)

- Ignored if the message is from the local user, or if a call is already active.
- **Voice channels**: The channel list is re-rendered to show the activity, and the user joins by clicking the button.
- **DM calls**: `startRingtoneLoop()` plays an audio notification, and `appConfirm` shows a dialog. If the user accepts, `joinCall` is called.

### 4. Newcomer joins — `joinCall(callId, mode, channelId, options)`

File: [client/app.calls.calling.ts:463](client/app.calls.calling.ts#L463)

1. Media is acquired the same way as in `startCall`.
2. `state.activeCall` is set.
3. `ensurePeer()` creates the local PeerJS peer.
4. A `join-call` message is broadcast over Autobase.
5. **The newcomer does not dial anyone.** Existing members place all outgoing connections when they receive the `join-call` message (see step 5).

### 5. Existing members dial the newcomer — `onIncomingCallJoin`

File: [client/app.calls.calling.ts:568](client/app.calls.calling.ts#L568)

When a member already in the call receives a `join-call` message:

1. `callPeer(remotePeerId)` is called — this places the outgoing PeerJS media call using the newcomer's Hypercore public key as their peer ID.
2. The existing member also sends a `call-signal` with `kind: 'media-state'` so the newcomer can immediately render the correct camera/screen-share state on their tile without waiting for the next toggle event.

This one-sided dial rule — **existing members call newcomers, newcomers only answer** — gives exactly one WebRTC connection per pair with no duplicate offers, and scales to any number of peers without coordination.

### 6. PeerJS signaling over Autobase — `DhtSignalingSocket` and `DhtPeer`

File: [client/app.calls.peerjs-adapter.ts](client/app.calls.peerjs-adapter.ts)

PeerJS normally connects to a central PeerServer via WebSocket. Quibble replaces this with:

- **`DhtSignalingSocket`** — a shim that implements the same interface PeerJS expects from its socket. Outbound PeerJS wire frames (OFFER, ANSWER, CANDIDATE) are wrapped in a `{ kind: 'peerjs', from, to, pj }` envelope and sent via `sendCallSignal`, which writes them to the Autobase channel. Inbound frames come in through `deliver()`.
- **`DhtPeer`** — a subclass of `Peer` that overrides `_createServerConnection()` to return a `DhtSignalingSocket` instead of the default WebSocket.
- **`routeInboundPeerjsSignal`** — called from `onIncomingCallSignal` whenever a `call-signal` message is received. It extracts the PeerJS wire frame, checks that it is addressed to the local peer, and delivers it to the active socket.

### 7. WebRTC connection establishment — `wireMediaConnection`

File: [client/app.calls.calling.ts:127](client/app.calls.calling.ts#L127)

Once PeerJS completes the OFFER/ANSWER/ICE exchange, both sides have a `PeerJsMediaConnection`. `wireMediaConnection` attaches:

- **`stream` event** — stores the remote `MediaStream` in `state.callParticipants`, then calls `renderCallUi` and applies the current bitrate policy.
- **`close` / `error` events** — calls `removeParticipant` to clean up the tile.
- **`monitorPeerIce`** — watches `iceconnectionstatechange` and `connectionstatechange`; triggers `restartIce()` on failure/disconnection and removes the participant on terminal failure.
- **`applyCodecPreferences`** — sets codec preference order on the transceivers (AV1 > VP9 > VP8 for video; Opus for audio) immediately after the connection is wired.

### 8. ICE / STUN / TURN configuration — `buildClientRtcConfig`

File: [client/app.calls.peerjs-adapter.ts:35](client/app.calls.peerjs-adapter.ts#L35)

The ICE server list is built from user settings at call time:

- **STUN**: one of four presets (Cloudflare, Google, Metered, Twilio) or a custom URL.
- **TURN**: a user-supplied relay URL with optional credentials, or the server-pushed default relay (stored in `state.rtcIceServers`) if no custom TURN is configured.

This gives symmetric-NAT traversal without requiring users to run their own server.

### 9. Ending a call — `endCall(notifyRemote)`

File: [client/app.calls.calling.ts:645](client/app.calls.calling.ts#L645)

1. Optionally stops an active call recording.
2. Sends `end-call` (DM/text) or `leave-call` (voice channel) over Autobase if `notifyRemote` is true.
3. `clearAllParticipants()` closes every `PeerJsMediaConnection` and stops remote `MediaStreamTrack`s.
4. The PeerJS peer is destroyed and `activeDhtSocket` is cleared.
5. Local tracks are stopped; `state.localCallStream`, `state.callScreenStream`, `state.activeCall`, and `state.localMedia` are nulled.
6. `hideCallStage()` restores the normal chat UI.

---

## Media controls (mid-call)

### Microphone toggle — `toggleGlobalMicrophone`

File: [client/app.calls.presence-members.ts:158](client/app.calls.presence-members.ts#L158)

Writes `state.localMedia.micEnabled`, then calls `applyLocalMediaTrackState` which sets `.enabled` on each audio track. Persists the preference to settings.

### Camera toggle — `toggleGlobalCamera` (wired in app.chat.channels-calls.ts)

1. `ensureLocalCameraTrack()` acquires a real camera track via `getUserMedia` if one is not already present (replacing any dummy track).
2. `replaceVideoTrack(track)` calls `sender.replaceTrack()` on every active peer connection — no renegotiation required because the dummy track was placed into the offer at connection time.
3. Sends a `call-signal` with `kind: 'media-state'` so remote peers update their tile visibility without waiting for the next render cycle.

### Screen share — `toggleCallScreenShare`

Acquires a display-capture stream via `getDisplayMedia`, replaces the video track on all peer connections the same way as camera toggle, and stores the stream in `state.callScreenStream`. When stopped, the dummy video track is re-applied.

### Bitrate management — `applyCallBitrate` / `ensureAutoCallBitrateLoop`

File: [client/app.calls.presence-members.ts:362](client/app.calls.presence-members.ts#L362)

- `computeAutoCallBitrate` calculates a per-connection target based on peer count, network test results, HD setting, and whether screen sharing is active.
- `applyCallBitrate` sets `maxBitrate` on every `RTCRtpSender` in all active peer connections.
- An interval (every 4 s) keeps the bitrate tuned as conditions change.

---

## Server-side call tracking

### Event handlers — `server/calls/handler.ts`

Each call event type is handled by a dedicated function:

| Handler | Action |
|---|---|
| `handleStartCall` | Validates room writability and moderation rules, checks for a duplicate active call, appends a `call-start` system message to Autobase, registers the call in the tracker |
| `handleJoinCall` | Validates room access, appends `call-join` |
| `handleCallSignal` | Appends `call-signal` (no validation — relays PeerJS frames to all room members) |
| `handleEndCall` | Appends `call-end`, removes the call from the tracker |
| `handleLeaveCall` | Appends `call-leave` (voice channels only) |

### Active call registry — `server/calls/tracker.ts`

An in-memory `Map` keyed by a compound string `roomKey|scope|channelId|dmKey`. Allows multiple concurrent calls in different channels of the same room. Used only to reject duplicate `start-call` requests from a different user in the same channel.

---

## Voice channel participant display

File: [client/app.chat.channels-calls.ts](client/app.chat.channels-calls.ts)

The channel list sidebar shows who is in each voice channel **before the local user joins** (Discord-style pre-join presence). This is implemented by:

1. `findActiveCallInChannel(channelId)` scans the Autobase message log for a `call-start` that has no matching `call-end`.
2. `getVoiceChannelParticipants(channelId)` replays `call-join` and `call-leave` events for that `callId` to build the current participant list.
   - When the local user **is** in the call, remote peers are only shown if they have an active WebRTC connection in `state.callParticipants` (or their join message is < 3 s old, to handle the connection-establishment window).
   - When the local user **is not** in the call, all message senders are shown without connection verification.

---

## Speaking detection

File: [client/app.calls.dm-stage.ts:25](client/app.calls.dm-stage.ts#L25), [client/app.calls.voice-stage.ts:158](client/app.calls.voice-stage.ts#L158)

`monitorStreamVolume(stream, onVolume)` creates a Web Audio `AnalyserNode` connected to the stream, samples the frequency bin data at 100 ms intervals, and calls `onVolume(true/false)` when the average exceeds a threshold of 10. The voice stage highlights each participant tile's ring in green while they are speaking.

---

## Call recording

File: [client/app.calls.presence-members.ts:229](client/app.calls.presence-members.ts#L229)

When enabled:
- A `MediaRecorder` captures a mixed `MediaStream` built from the local stream and all remote participant streams.
- Audio is mixed using Web Audio (`AudioContext` → `MediaStreamAudioDestinationNode`).
- `syncCallRecordingAudioSources` is called periodically to add/remove source nodes as participants join or leave.
- On stop, the recording is downloaded as a `.webm` file.

---

## State model (relevant fields)

| State field | Type | Description |
|---|---|---|
| `state.activeCall` | `{ id, mode, roomKey, channelId, scope }` | The currently active call, or `null` |
| `state.localCallStream` | `MediaStream \| null` | Local mic + camera (or dummy video) stream |
| `state.callScreenStream` | `MediaStream \| null` | Active screen share stream, or `null` |
| `state.localMedia` | `{ micEnabled, cameraEnabled, screenShareActive }` | In-call media state (not persisted across calls) |
| `state.callParticipants` | `Map<peerId, CallParticipant>` | Remote peers: their `MediaConnection`, `RTCPeerConnection`, and `MediaStream` |
| `state.dhtPeer` | `PeerJsInstance \| null` | The local PeerJS peer for the duration of the call |
| `state.rtcIceServers` | `IceServer[]` | Server-pushed ICE servers (TURN relays) |
