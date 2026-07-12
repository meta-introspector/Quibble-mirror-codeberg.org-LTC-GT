// Cross-file globals shared across client scripts (no ES modules — global script scope)

// Messaging
declare function send (msg: any): void

// Room / identity helpers
declare function isActiveDmRoom (): boolean
declare function getActiveDmRoomFriend (): { key: string; name: string; avatar?: string | null; removed?: boolean } | null
declare function getDmRoomKeyForFriend (friendKey: string): string | null
declare function resolveDmPeer (room: ClientRoomMeta | undefined): { key: string; name: string; avatar: string | null; removed: boolean } | null
declare function getDefaultAvatar (name: string): string
declare function pickDefaultRoomEmoji (seed?: string): string
declare function addRoom (keyHex: string, link: string, opts?: { writable?: boolean; type?: 'room' | 'dm'; friendKey?: string | null; peerName?: string | null; peerAvatar?: string | null }): void
declare function removeRoomLocal (roomKey: string, opts?: { navigateHome?: boolean }): void
declare function handleRoomDisband (roomKey: string, msg: ClientMessage): void
declare function selectRoom (keyHex: string): void
declare function renderServerList (): void
declare function markUnread (roomKey: string): void

// Message rendering
declare function updateMessageEl (msgId: string): void
declare function renderEmojiPicker (): void
declare function rebuildRoomEmojiMap (roomKey: string): void

// Call management
declare function joinCall (callId: string, mode: string, channelId: string, options?: any): Promise<any>
declare function getLocalPeerId (): string | null

// Media controls
declare function toggleGlobalMicrophone (): void
declare function toggleGlobalCamera (): Promise<void>
declare function toggleCallScreenShare (): Promise<void>
declare function toggleCallRecording (): Promise<void>
declare function updateGlobalMediaButtons (): void

// DM call stage
declare function showDmCallStage (): void
declare function monitorStreamVolume (stream: MediaStream, onVolume: (speaking: boolean) => void): { stop: () => void } | null

// Voice channel stage
declare function showVoiceChannelStage (): void
declare function hideVoiceChannelStage (): void
declare function showVoiceChannelPreview (channelId: string, participants: Array<{ key: string; name: string; avatar: string | null; isSelf: boolean }>): void
declare function renderVoiceStageParticipants (): void
declare function syncVoiceStageVisibility (): void
declare function setVoiceTileVideo (peerId: string, stream: MediaStream | null): void

// Call stage UI (app.calls.calling.ui.ts)
declare function renderCallUi (): void
declare function renderCallButtons (): void
declare function renderDmCallStage (): void
declare function showCallStage (mode: string): void
declare function hideCallStage (): void
declare function showInlineVoiceCallControls (): void
declare function attachLocalStream (stream: MediaStream): void

// Media state signal (app.calls.presence-members.ui.ts)
declare function sendMediaStateSignal (): void

// Connection UI (app.bootstrap.connection.ui.ts)
declare function showApp (): void
declare function updateConnectionGate (): void
declare function hydrateSetupModal (): void
declare function showSetupModal (): void
declare function closeUsernameConflictModal (): void
declare function openUsernameConflictModal (roomKey: string, baseUsername: string, suggestions: string[]): void
declare function applyUsernameConflictChoice (roomKey: string, candidate: string): void
