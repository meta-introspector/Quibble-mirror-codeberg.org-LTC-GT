const UNICODE_EMOJIS = ['😀', '😂', '😍', '😎', '🤔', '😭', '🔥', '✅', '🎉', '🚀', '💯', '👀', '❤️', '👍', '👎', '🙏', '✨', '🎧', '🎤', '📎', '📁', '😅', '😴', '🤝']

/**
 * Single source of truth for all runtime UI and network state.
 */
const state: ClientState = {
  ws: null,
  identity: null,
  profile: { fullName: '', username: '', avatar: null, setupDone: false },
  rooms: new Map(),
  activeRoom: null,
  peers: new Set(),
  swarmConnections: 0,
  swarmRooms: 0,
  swarmWriters: {},
  membersVisible: true,
  messagesByRoom: new Map(),
  /** Dedup guard, prevents the same message ID from being rendered twice. */
  seenIds: new Set(),
  /** Highest sequence number seen per room, used to detect gaps during history load. */
  seenSeqByRoom: new Map(),
  /** Opaque cursor returned by the server for paginated history fetches. */
  historyCursorByRoom: new Map(),
  /** Prevents concurrent history requests for the same room. */
  historyLoadingByRoom: new Map(),
  /** Debounce timers that delay history requests until scroll settles. */
  historyTimeoutByRoom: new Map(),
  roomEmojis: new Map(),
  roomAdmins: new Map(),
  roomOwnerByRoom: new Map(),
  roomBansByRoom: new Map(),
  channelKicksByRoom: new Map(),
  channelsByRoom: new Map(),
  activeTextChannelByRoom: new Map(),
  activeVoiceChannelByRoom: new Map(),
  activeViewByRoom: new Map(),
  channelSearchQuery: '',
  activeSearchChannelId: null,
  searchResultsActive: false,
  activeThreadRootId: null,
  pinnedByRoomChannel: new Map(),
  messageReactionsByRoom: new Map(),
  friends: new Map(), // pubKey -> { status, name, avatar } — all lifecycle records
  mutedRooms: new Set<string>(),
  mutedUsers: new Set<string>(),
  linkPreviewCache: new Map(),

  activeCall: null,
  localCallStream: null,
  rtcIceServers: [],
  /** All active call participants (replaces peerConnections/mediaConnections/remoteStreams/remoteCameraStates). */
  callParticipants: new Map<string, CallParticipant>(),
  /** In-call ephemeral mic/camera state; null when not in a call. */
  localMedia: null,
  /** The DHT peer instance used for WebRTC signaling over Hyperswarm. */
  dhtPeer: null,
  callTheater: false,
  /** Screen capture stream; kept separate from localCallStream so camera can be restored on stop. */
  callScreenStream: null,
  callRecording: {
    active: false,
    recorder: null,
    /** Combined canvas video + mixed audio destination, fed into MediaRecorder. */
    mixedStream: null,
    chunks: [],
    mimeType: '',
    canvas: null,
    canvasStream: null,
    animationFrame: 0,
    audioContext: null,
    audioDestination: null,
    audioSources: new Map(),
    audioSyncTimer: null,
    includeSelf: true,
    startedAt: 0
  },
  /** roomKey -> [{ id, msg }] — call join/leave events shown in the call event feed. */
  sessionCallEventsByRoom: new Map(),

  settings: {
    cameraId: '',
    micId: '',
    cameraEnabled: true,
    micEnabled: true,
    presenceStatus: 'active',
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    enableHD: true,
    recordSelfInCall: true,
    callBitrateMode: 'auto',
    notificationTone: 'chime',
    ringtone: 'ring-bell',
    stunPreset: 'cloudflare',
    customStunUrl: '',
    turnUrl: '',
    turnUsername: '',
    turnCredential: ''
  },
  p2pNetworkTest: {
    status: 'idle',
    summary: '',
    checkedAt: 0,
    runToken: 0
  },
  audioPreviewTimer: null,
  ringingTimer: null,
  usernameConflictByRoom: new Map(),
  pendingCreatedRoomProfile: null,
  createRoomDraft: {
    name: '',
    emoji: '😀',
    imageData: null,
    mimeType: null
  },
  pendingSeedPhrase: '',

  boot: {
    connected: false,
    identityReady: false,
    roomDiscoveryReady: false,
    pendingRoomHistory: new Set(),
    loadedRoomHistory: new Set(),
    /**
     * Incremented on each WebSocket reconnect. Async operations (history fetches,
     * timers) capture this value at start and bail out if it has changed by the
     * time they resolve, preventing stale callbacks from a previous session from
     * mutating state.
     */
    sessionToken: 0,
    profilePromptShown: false
  }
}

/**
 * Loose supertype that covers every element variant used through `dom`.
 * HTMLElement alone does not expose value/files/srcObject without narrowing
 * to a specific element subtype.
 *  */
interface DomRef extends HTMLElement {
  value: string
  checked: boolean
  disabled: boolean
  files: FileList | null
  srcObject: MediaProvider | null
  placeholder: string
  selectionStart: number
  selectionEnd: number
  scrollHeight: number
  readyState: number
  videoWidth: number
  videoHeight: number
  autoplay: boolean
  playsInline: boolean
  select: () => void
  focus: () => void
  click: () => void
  requestFullscreen: () => Promise<void>
}
type DomRefs = Record<string, DomRef>

/**
 * Shorthand for `document.querySelector`. Used only at startup to populate `dom`.
 * @param sel - CSS selector
 */
const $ = (sel: string): Element | null => document.querySelector(sel)

/**
 * Remove the `hidden` class from an element.
 * @param el - Target element, or null/undefined (no-op).
 */
const show = (el: Element | null | undefined) => el?.classList.remove('hidden')

/**
 * Add the `hidden` class to an element.
 * @param el - Target element, or null/undefined (no-op).
 */
const hide = (el: Element | null | undefined) => el?.classList.add('hidden')

/**
 * Conditionally show or hide an element based on a boolean.
 * @param el      - Target element, or null/undefined (no-op).
 * @param visible - `true` removes `hidden`; `false` adds it.
 */
const toggle = (el: Element | null | undefined, visible: boolean) =>
  el?.classList.toggle('hidden', !visible)

/**
 * Cached references to every static DOM element in index.html.
 * Queried once at startup so the rest of the codebase never calls
 * `getElementById` or `querySelector` for elements with fixed IDs.
 *
 * Add new entries here when adding elements to index.html.
 * Dynamic elements (voice tiles, message rows) are queried inline via
 * `document.querySelector('[data-*]')` since they are created at runtime.
 */
const dom = {
  // ── Boot / connection gate ───────────────────────────────────────────────
  app: $('#app'),
  connectionGate: $('#connectionGate'),
  connectionGateTitle: $('#connectionGateTitle'),
  connectionGateDetail: $('#connectionGateDetail'),
  connectionGateIconSpinner: $('#connectionGateIconSpinner'),
  connectionGateIconSuccess: $('#connectionGateIconSuccess'),
  connectionGateProgressFill: $('#connectionGateProgressFill'),
  setupModal: $('#setupModal'),
  setupFullName: $('#setupFullName'),
  setupUsername: $('#setupUsername'),
  setupSubmit: $('#setupSubmit'),
  avatarInput: $('#avatarInput'),
  avatarPreview: $('#avatarPreview'),
  seedBackupModal: $('#seedBackupModal'),
  seedPhraseText: $('#seedPhraseText'),
  btnSeedBackupCopy: $('#btnSeedBackupCopy'),
  btnSeedBackupContinue: $('#btnSeedBackupContinue'),

  // ── Room modal ───────────────────────────────────────────────────────────
  roomModal: $('#roomModal'),
  roomModalStepPick: $('#roomModalStepPick'),
  roomModalStepCreate: $('#roomModalStepCreate'),
  roomModalFooterPick: $('#roomModalFooterPick'),
  roomModalFooterCreate: $('#roomModalFooterCreate'),
  btnAddRoom: $('#btnAddRoom'),
  btnCreateRoom: $('#btnCreateRoom'),
  btnCreateRoomBack: $('#btnCreateRoomBack'),
  btnCreateRoomContinue: $('#btnCreateRoomContinue'),
  btnJoinRoom: $('#btnJoinRoom'),
  joinLinkInput: $('#joinLinkInput'),
  createRoomNameInput: $('#createRoomNameInput'),
  createRoomIconPreview: $('#createRoomIconPreview'),
  btnCreateRoomUploadIcon: $('#btnCreateRoomUploadIcon'),
  btnCreateRoomRandomEmoji: $('#btnCreateRoomRandomEmoji'),
  createRoomIconInput: $('#createRoomIconInput'),
  btnCloseRoomModal: $('#btnCloseRoomModal'),

  // ── Generic app dialog ───────────────────────────────────────────────────
  appDialogModal: $('#appDialogModal'),
  appDialogTitle: $('#appDialogTitle'),
  appDialogMessage: $('#appDialogMessage'),
  appDialogInputWrap: $('#appDialogInputWrap'),
  appDialogInput: $('#appDialogInput'),
  appDialogCancel: $('#appDialogCancel'),
  appDialogConfirm: $('#appDialogConfirm'),

  // ── Sidebar — server / channel lists ────────────────────────────────────
  serverList: $('#serverList'),
  roomTitle: $('#roomTitle'),
  channelSearch: $('#channelSearch'),
  channelSearchDropdown: $('#channelSearchDropdown'),
  btnChannelSearchSubmit: $('#btnChannelSearchSubmit'),
  channelItems: $('#channelItems'),
  textChannelList: $('#textChannelList'),
  voiceChannelList:    $('#voiceChannelList'),
  voiceChannelStage:   $('#voiceChannelStage'),
  voiceChannelName:    $('#voiceChannelName'),
  voiceConnectedBadge: $('#voiceConnectedBadge'),
  voiceParticipants:   $('#voiceParticipants'),
  voiceEmptyState:     $('#voiceEmptyState'),
  voiceJoinBar:        $('#voiceJoinBar'),
  btnJoinVoiceEmpty:   $('#btnJoinVoiceEmpty'),
  btnJoinVoiceBar:     $('#btnJoinVoiceBar'),
  btnAddTextChannel: $('#btnAddTextChannel'),
  btnAddVoiceChannel: $('#btnAddVoiceChannel'),
  noRoomSelected: $('#noRoomSelected'),

  // ── Sidebar — user identity / status ────────────────────────────────────
  userAvatar: $('#userAvatar'),
  userStatusDot: $('#userStatusDot'),
  userStatusMenu: $('#userStatusMenu'),
  btnAvatarStatus: $('#btnAvatarStatus'),
  userNameDisplay: $('#userNameDisplay'),
  userHandleDisplay: $('#userHandleDisplay'),
  btnProfileQuick: $('#btnProfileQuick'),
  btnToggleMicGlobal: $('#btnToggleMicGlobal'),
  btnToggleCameraGlobal: $('#btnToggleCameraGlobal'),
  micDisabledSlash: $('#micDisabledSlash'),
  cameraDisabledSlash: $('#cameraDisabledSlash'),
  btnUserSettingsSidebar: $('#btnUserSettingsSidebar'),
  btnUserSettings: $('#btnUserSettings'),
  btnLeaveRoom: $('#btnLeaveRoom'),
  btnChannelInvite: $('#btnChannelInvite'),
  roomInvitePanel: $('#roomInvitePanel'),
  btnCloseInvitePanel: $('#btnCloseInvitePanel'),
  invitePanelTitle: $('#invitePanelTitle'),
  invitePanelSearch: $('#invitePanelSearch'),
  invitePanelFriendList: $('#invitePanelFriendList'),
  invitePanelLink: $('#invitePanelLink'),
  btnCopyInvitePanel: $('#btnCopyInvitePanel'),

  // ── User settings modal ──────────────────────────────────────────────────
  userSettingsModal: $('#userSettingsModal'),
  userSettingsPanel: $('#userSettingsPanel'),
  btnOpenAbout: $('#btnOpenAbout'),
  aboutModal: $('#aboutModal'),
  btnCloseAbout: $('#btnCloseAbout'),
  btnCloseUserSettings: $('#btnCloseUserSettings'),
  btnCancelUserSettings: $('#btnCancelUserSettings'),
  btnSaveUserSettings: $('#btnSaveUserSettings'),
  settingsFullName: $('#settingsFullName'),
  settingsUsername: $('#settingsUsername'),
  settingsAvatarPreview: $('#settingsAvatarPreview'),
  btnChangeAvatar: $('#btnChangeAvatar'),
  settingsCamera: $('#settingsCamera'),
  settingsMic: $('#settingsMic'),
  settingsEchoCancel: $('#settingsEchoCancel'),
  settingsNoiseSuppression: $('#settingsNoiseSuppression'),
  settingsAutoGainControl: $('#settingsAutoGainControl'),
  settingsEnableHD: $('#settingsEnableHD'),
  settingsRecordSelf: $('#settingsRecordSelf'),
  settingsNotificationTone: $('#settingsNotificationTone'),
  settingsRingtone: $('#settingsRingtone'),
  btnPreviewNotificationTone: $('#btnPreviewNotificationTone'),
  btnPreviewRingtone: $('#btnPreviewRingtone'),
  settingsP2PStatus: $('#settingsP2PStatus'),
  settingsP2PExplain: $('#settingsP2PExplain'),
  btnRetestP2P: $('#btnRetestP2P'),
  btnDownloadSeedPhrase: $('#btnDownloadSeedPhrase'),
  btnUploadSeedPhrase: $('#btnUploadSeedPhrase'),
  seedPhraseUploadInput: $('#seedPhraseUploadInput'),
  btnResetLocalDB: $('#btnResetLocalDB'),

  // ── Main content area ────────────────────────────────────────────────────
  welcomeState: $('#welcomeState'),
  chatArea: $('#chatArea'),
  dmArea: $('#dmArea'),
  dmMessagesScroll: $('#dmMessagesScroll'),
  dmMessages: $('#dmMessages'),
  dmWelcomeAvatar: $('#dmWelcomeAvatar'),
  dmWelcomeName: $('#dmWelcomeName'),
  dmWelcomeDesc: $('#dmWelcomeDesc'),
  searchResultsView: $('#searchResultsView'),
  messagesScroll: $('#messagesScroll'),
  messages: $('#messages'),
  pinnedBar: $('#pinnedBar'),
  pinnedList: $('#pinnedList'),
  btnClearPinView: $('#btnClearPinView'),
  threadPanel: $('#threadPanel'),
  threadRoot: $('#threadRoot'),
  threadReplyCount: $('#threadReplyCount'),
  replyBar: $('#replyBar'),
  replyBarText: $('#replyBarText'),
  btnCancelReply: $('#btnCancelReply'),
  threadMessages: $('#threadMessages'),
  threadInput: $('#threadInput'),
  btnCloseThread: $('#btnCloseThread'),
  callEventFeed: $('#callEventFeed'),
  roomWelcome: $('#roomWelcome'),
  roomWelcomeTitle: $('#roomWelcomeTitle'),
  roomWelcomeDesc: $('#roomWelcomeDesc'),
  messageInput: $('#messageInput'),
  chatHeader: $('#chatHeader'),
  chatHeaderTitle: $('#chatHeaderTitle'),
  chatHeaderDesc: $('#chatHeaderDesc'),
  securityStatusBtn: $('#securityStatusBtn'),
  securityTooltip: $('#securityTooltip'),
  securityPeers: $('#securityPeers'),
  securitySwarmConns: $('#securitySwarmConns'),
  securityWriters: $('#securityWriters'),
  securityKnownMembers: $('#securityKnownMembers'),
  securityConn: $('#securityConn'),
  securityEncrypt: $('#securityEncrypt'),

  // ── Members sidebar ──────────────────────────────────────────────────────
  membersSidebar: $('#membersSidebar'),
  btnToggleMembers: $('#btnToggleMembers'),
  iconMembersOn:   $('#iconMembersOn'),
  iconMembersOff:  $('#iconMembersOff'),
  memberListActive: $('#memberListActive'),
  memberListAway: $('#memberListAway'),
  onlineActiveCount: $('#onlineActiveCount'),
  onlineAwayCount: $('#onlineAwayCount'),
  btnHome: $('#btnHome'),
  btnMobileChannels:    $('#btnMobileChannels'),
  mobileDrawerBackdrop: $('#mobileDrawerBackdrop'),

  // ── Message composer ─────────────────────────────────────────────────────
  btnAttachFile: $('#btnAttachFile'),
  fileInput: $('#fileInput'),
  messageComposer: $('#messageComposer'),
  btnEmoji: $('#btnEmoji'),
  emojiPicker: $('#emojiPicker'),
  emojiGrid: $('#emojiGrid'),
  customEmojiGrid: $('#customEmojiGrid'),

  // ── Admin / moderation modal ─────────────────────────────────────────────
  btnAdmin: $('#btnAdmin'),
  adminModal: $('#adminModal'),
  btnCloseAdminModal: $('#btnCloseAdminModal'),
  adminServerNameInput: $('#adminServerNameInput'),
  btnAdminSetServerName: $('#btnAdminSetServerName'),
  adminServerAvatarPreview: $('#adminServerAvatarPreview'),
  btnAdminSetServerAvatar: $('#btnAdminSetServerAvatar'),
  btnAdminClearServerAvatar: $('#btnAdminClearServerAvatar'),
  serverAvatarInput: $('#serverAvatarInput'),
  adminEmojiList: $('#adminEmojiList'),
  btnAdminAddEmoji: $('#btnAdminAddEmoji'),
  adminList: $('#adminList'),
  ownerCurrent: $('#ownerCurrent'),
  ownerTransferInput: $('#ownerTransferInput'),
  btnTransferOwner: $('#btnTransferOwner'),
  btnDisbandGroup: $('#btnDisbandGroup'),
  btnDeleteServer: $('#btnDeleteServer'),
  adminPubKeyInput: $('#adminPubKeyInput'),
  btnAddAdmin: $('#btnAddAdmin'),
  customEmojiInput: $('#customEmojiInput'),
  moderationUserInput: $('#moderationUserInput'),
  moderationChannelSelect: $('#moderationChannelSelect'),
  btnKickUserChannel: $('#btnKickUserChannel'),
  btnBanUser: $('#btnBanUser'),
  btnUnbanUser: $('#btnUnbanUser'),
  adminBanList: $('#adminBanList'),

  // ── Friends panel ────────────────────────────────────────────────────────
  dmList: $('#dmList'),
  friendRows: $('#friendRows'),
  friendsTabAll: $('#friendsTabAll'),
  friendsTabPending: $('#friendsTabPending'),
  friendsPendingBadge: $('#friendsPendingBadge'),
  btnAddFriend: $('#btnAddFriend'),
  addFriendModal: $('#addFriendModal'),
  addFriendMyLink: $('#addFriendMyLink'),
  addFriendTheirLink: $('#addFriendTheirLink'),
  btnCopyAddFriend: $('#btnCopyAddFriend'),
  btnSendFriendRequest: $('#btnSendFriendRequest'),
  btnCloseAddFriend: $('#btnCloseAddFriend'),
  headerHashIcon: $('#headerHashIcon'),
  headerPeopleIcon: $('#headerPeopleIcon'),

  // ── Username conflict modal ──────────────────────────────────────────────
  usernameConflictModal: $('#usernameConflictModal'),
  usernameConflictText: $('#usernameConflictText'),
  usernameConflictSuggestions: $('#usernameConflictSuggestions'),
  usernameConflictCustomInput: $('#usernameConflictCustomInput'),
  btnUsernameConflictApply: $('#btnUsernameConflictApply'),
  usernameConflictError: $('#usernameConflictError'),

  // ── Call stage — shared controls ─────────────────────────────────────────
  btnVoice: $('#btnVoice'),
  btnVideoCall: $('#btnVideoCall'),
  btnEndCall: $('#btnEndCall'),
  btnCallControls: $('#btnCallControls'),
  callControlsMenu: $('#callControlsMenu'),
  callBitrateMenu: $('#callBitrateMenu'),
  btnCallMicMenu: $('#btnCallMicMenu'),
  btnCallCameraMenu: $('#btnCallCameraMenu'),
  btnCallScreenShareMenu: $('#btnCallScreenShareMenu'),
  btnCallRecordMenu: $('#btnCallRecordMenu'),
  btnCallTheaterMenu: $('#btnCallTheaterMenu'),
  btnCallFullscreenMenu: $('#btnCallFullscreenMenu'),
  callStage: $('#callStage'),
  callStatus: $('#callStatus'),
  callBitrate: $('#callBitrate'),
  btnCallScreenShare: $('#btnCallScreenShare'),
  btnCallTheater: $('#btnCallTheater'),
  btnCallFullscreen: $('#btnCallFullscreen'),
  localVideo: $('#localVideo'),
  remoteVideos: $('#remoteVideos'),

  // ── Call stage — DM call layout ──────────────────────────────────────────
  dmCallHeader: $('#dmCallHeader'),
  dmCallPeerName:            $('#dmCallPeerName'),
  dmCallPeerAvatar:          $('#dmCallPeerAvatar'),
  dmCallPeerInitial:         $('#dmCallPeerInitial'),
  dmCallPeerAvatarLg:        $('#dmCallPeerAvatarLg'),
  dmCallPeerInitialLg:       $('#dmCallPeerInitialLg'),
  dmCallSelfAvatarLg:        $('#dmCallSelfAvatarLg'),
  dmCallSelfInitialLg:       $('#dmCallSelfInitialLg'),
  dmCallSelfAvatarContainer: $('#dmCallSelfAvatarContainer'),
  dmCallRemoteAvatarContainer: $('#dmCallRemoteAvatarContainer'),
  channelVideoBar: $('#channelVideoBar'),
  dmAvatarArea: $('#dmAvatarArea'),
  videoGrid: $('#videoGrid'),
  dmCallControls: $('#dmCallControls'),
  callStageMicSlash: $('#callStageMicSlash'),
  callStageCameraSlash: $('#callStageCameraSlash'),
  btnCallStageMic: $('#btnCallStageMic'),
  btnCallStageCamera: $('#btnCallStageCamera'),
  btnCallStageScreen: $('#btnCallStageScreen'),
  btnCallStageEnd: $('#btnCallStageEnd'),

  // ── Settings — network / STUN / TURN ────────────────────────────────────
  settingsStunPreset: $('#settingsStunPreset'),
  settingsCustomStunUrl: $('#settingsCustomStunUrl'),
  settingsCustomStunWrap: $('#settingsCustomStunWrap'),
  settingsTurnUrl: $('#settingsTurnUrl'),
  settingsTurnUsername: $('#settingsTurnUsername'),
  settingsTurnCredential: $('#settingsTurnCredential')
} as unknown as DomRefs
