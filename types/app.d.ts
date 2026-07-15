// ─── Internal Quibble type definitions ───

/** Identity object returned by loadIdentity and used throughout the app. */
interface Identity {
  publicKey: Buffer
  secretKey: Buffer
  dmPublicKey: Buffer
  dmSecretKey: Buffer
  seedPhrase?: string
  name: string
  dir?: string
  /** Set at runtime by the server, not produced by loadIdentity. */
  avatar?: string | null
  /** Set at runtime by the server, not produced by loadIdentity. */
  status?: string
}

// ─── Message types ───

interface BaseMessage {
  type: string
  id: string
  sender: string
  senderName: string
  senderAvatar: string | null
  senderStatus: string
  timestamp: number
}

interface TextMessage extends BaseMessage {
  type: 'text'
  text: string
  replyToId?: string
}

interface SystemMessage extends BaseMessage {
  type: 'system'
  action: string
  data: Record<string, unknown>
}

interface FileMessage extends BaseMessage {
  type: 'file'
  filename: string
  size: number
  mimeType: string
  coreKey: string
  preview?: string | null
  channelId: string | null
  threadRootId?: string
  dmKey?: string
  dmParticipants?: string[]
}

interface ReactionMessage extends BaseMessage {
  type: 'reaction'
  targetId: string
  emoji: string
}

interface VoiceMessage extends BaseMessage {
  type: 'voice'
  action: string
  sessionId: string
}

interface VideoMessage extends BaseMessage {
  type: 'video'
  action: string
  sessionId: string
}

type RoomMessage = TextMessage | SystemMessage | FileMessage | ReactionMessage | VoiceMessage | VideoMessage

/** Message as returned from Room.history() / Room.historyPage() (with _seq). */
type RoomMessageWithSeq = RoomMessage & { _seq: number }

// ─── Options bags ───

interface RoomConstructorOpts {
  key?: Buffer | null
  encryptionKey?: Buffer | null
  identity?: Identity
  namespace?: string
}

interface QuibbleOpts {
  storage: string
  identity: Identity
  swarmOpts?: Record<string, unknown>
}

interface SendFileOpts {
  channelId?: string
  threadRootId?: string
  preview?: string | null
  fileName?: string
}

// ─── ICE / RTC ───

interface IceServer {
  urls: string | string[]
  username?: string
  credential?: string
}

// ─── Client-side UI types ───

interface ClientProfile {
  fullName: string
  username: string
  avatar: string | null
  setupDone: boolean
}

interface ClientSettings {
  cameraId: string
  micId: string
  cameraEnabled: boolean
  micEnabled: boolean
  presenceStatus: string
  echoCancellation: boolean
  noiseSuppression: boolean
  autoGainControl: boolean
  enableHD: boolean
  recordSelfInCall: boolean
  callBitrateMode: string
  notificationTone: string
  ringtone: string
  stunPreset: string
  customStunUrl: string
  turnUrl: string
  turnUsername: string
  turnCredential: string
}

// ─── PeerJS (loaded as a UMD bundle on window) ───

interface PeerJsMediaConnection {
  peer: string
  peerConnection: RTCPeerConnection
  open: boolean
  metadata: unknown
  answer (stream?: MediaStream, options?: Record<string, unknown>): void
  on (event: string, cb: (...args: any[]) => void): void
  close (): void
}

interface PeerJsInstance {
  id: string
  disconnected: boolean
  destroyed: boolean
  _socket: unknown
  _options: Record<string, unknown>
  _handleMessage (data: unknown): void
  call (peerId: string, stream: MediaStream, options?: Record<string, unknown>): PeerJsMediaConnection
  on (event: string, cb: (...args: any[]) => void): void
  reconnect (): void
  destroy (): void
}

interface PeerJsConstructor {
  new (id?: string, options?: Record<string, unknown>): PeerJsInstance
}

declare const Peer: PeerJsConstructor

/** Per-peer state for an active call participant (replaces four parallel maps). */
interface CallParticipant {
  peerId: string
  mediaConnection: PeerJsMediaConnection | null
  peerConnection: RTCPeerConnection | null
  stream: MediaStream | null
  /** Whether this peer has signalled their camera is on. */
  cameraActive: boolean
  /** Whether this peer is screen-sharing. */
  screenShareActive: boolean
}

/** In-call ephemeral media state; null when not in a call. */
interface LocalMediaState {
  /** Mic enabled for this call session (toggled mid-call; does not persist to settings). */
  micEnabled: boolean
  /** Camera enabled for this call session (toggledmid-call; does not persist to settings). */
  cameraEnabled: boolean
  /** True while screen-sharing is active. */
  screenShareActive: boolean
}

interface CallRecordingState {
  active: boolean
  recorder: MediaRecorder | null
  mixedStream: MediaStream | null
  chunks: Blob[]
  mimeType: string
  canvas: HTMLCanvasElement | null
  canvasStream: MediaStream | null
  animationFrame: number
  audioContext: AudioContext | null
  audioDestination: MediaStreamAudioDestinationNode | null
  audioSources: Map<string, MediaStreamAudioSourceNode>
  audioSyncTimer: ReturnType<typeof setInterval> | null
  includeSelf: boolean
  startedAt: number
}

interface BootState {
  connected: boolean
  identityReady: boolean
  roomDiscoveryReady: boolean
  pendingRoomHistory: Set<string>
  loadedRoomHistory: Set<string>
  sessionToken: number
  profilePromptShown: boolean
}

interface ActiveCall {
  id: string
  mode: string
  roomKey: string
  channelId: string
  scope?: string
}

interface ClientRoomMeta {
  link: string
  name: string
  writable: boolean
  type?: 'room' | 'dm'
  icon?: string
  iconEmoji?: string | null
  iconImage?: string | null
  imageData?: string | null
  mimeType?: string | null
  // DM rooms own their peer link: the room outlives the friendship.
  friendKey?: string | null
  peerName?: string | null
  peerAvatar?: string | null
  [key: string]: string | boolean | null | undefined
}

interface ChannelEntry {
  id: string
  name: string
  modOnly?: boolean
}

interface UsernameConflict {
  base: string
  suggestions: string[]
  taken: string[]
}

interface ClientMessage {
  type: string
  id: string
  sender: string
  senderName: string
  senderAvatar?: string | null
  senderStatus?: string
  timestamp: number
  text?: string
  action?: string
  data?: Record<string, unknown>
  filename?: string
  size?: number
  mimeType?: string
  coreKey?: string
  preview?: string | null
  channelId?: string | null
  threadRootId?: string
  replyToId?: string
  dmKey?: string
  dmParticipants?: string[]
  targetId?: string
  emoji?: string
  sessionId?: string
  _seq?: number
  _edited?: boolean
  _deleted?: boolean
  _editedText?: string
  [key: string]: string | number | boolean | string[] | Record<string, unknown> | null | undefined
}

interface RoomProfileDraft {
  name?: string
  emoji?: string
  imageData?: string | null
  mimeType?: string | null
}

interface ClientState {
  ws: WebSocket | null
  identity: { publicKey: string } | null
  profile: ClientProfile
  rooms: Map<string, ClientRoomMeta>
  activeRoom: string | null
  peers: Set<string>
  swarmConnections: number
  swarmRooms: number
  swarmWriters: Record<string, number>
  membersVisible: boolean
  messagesByRoom: Map<string, ClientMessage[]>
  seenIds: Set<string>
  seenSeqByRoom: Map<string, Set<number>>
  historyCursorByRoom: Map<string, number | null>
  historyLoadingByRoom: Map<string, boolean>
  historyTimeoutByRoom: Map<string, ReturnType<typeof setTimeout>>
  roomEmojis: Map<string, Map<string, string>>
  roomAdmins: Map<string, Set<string>>
  roomOwnerByRoom: Map<string, string | null>
  roomBansByRoom: Map<string, Map<string, { name: string }>>
  channelKicksByRoom: Map<string, Map<string, { channelId: string; name?: string }>>
  channelsByRoom: Map<string, { text: ChannelEntry[]; voice: ChannelEntry[] }>
  activeTextChannelByRoom: Map<string, string>
  activeVoiceChannelByRoom: Map<string, string>
  activeViewByRoom: Map<string, 'text' | 'voice'>
  channelSearchQuery: string
  activeSearchChannelId: string | null
  searchResultsActive: boolean
  activeThreadRootId: string | null
  pinnedByRoomChannel: Map<string, Map<string, string>>
  messageReactionsByRoom: Map<string, Map<string, Map<string, Set<string>>>>
  // All lifecycle records, not just confirmed friends — a "friend" in UI
  // terms is an entry with status 'friend'; pending requests live here too.
  friends: Map<string, { status: 'pending-out' | 'pending-in' | 'friend' | 'blocked'; name: string; avatar?: string | null }>
  mutedRooms: Set<string>
  mutedUsers: Set<string>
  linkPreviewCache: Map<string, Record<string, unknown>>
  activeCall: ActiveCall | null
  localCallStream: MediaStream | null
  rtcIceServers: IceServer[]
  /** All active call participants; replaces the four old parallel maps. */
  callParticipants: Map<string, CallParticipant>
  /** In-call media state; null when not in a call. */
  localMedia: LocalMediaState | null
  /** The local PeerJS peer for the active call. */
  dhtPeer: PeerJsInstance | null
  callTheater: boolean
  callScreenStream: MediaStream | null
  callRecording: CallRecordingState
  sessionCallEventsByRoom: Map<string, { id: string; msg: ClientMessage }[]>
  settings: ClientSettings
  p2pNetworkTest: { status: string; summary: string; checkedAt: number; runToken: number }
  audioPreviewTimer: ReturnType<typeof setTimeout> | null
  ringingTimer: ReturnType<typeof setTimeout> | null
  usernameConflictByRoom: Map<string, UsernameConflict>
  pendingCreatedRoomProfile: RoomProfileDraft | null
  createRoomDraft: { name: string; emoji: string; imageData: string | null; mimeType: string | null }
  pendingSeedPhrase: string
  boot: BootState
  lastPresenceActivityAt?: number
  _callEventTimers?: Map<string, ReturnType<typeof setTimeout>>
  [key: string]: unknown
}

interface DialogOptions {
  title?: string
  confirmText?: string
  cancelText?: string
  placeholder?: string
  defaultValue?: string
}

interface CallScope {
  roomKey: string
  scope: string
  channelId: string
  dmKey?: string
}

interface TonePresetOptions {
  volume?: number
  duration?: number
  loop?: boolean
  repeats?: number
  repeatGap?: number
}

// Augment RTCPeerConnection for Perfect Negotiation custom properties
interface RTCPeerConnection {
  _makingOffer?: boolean
  _ignoreOffer?: boolean
}
