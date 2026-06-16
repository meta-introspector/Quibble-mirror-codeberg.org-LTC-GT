// Cross-file globals shared across client scripts (no ES modules — global script scope)

// Messaging
declare function send (msg: any): void

// Room / identity helpers
declare function isActiveDmRoom (): boolean
declare function getActiveDmRoomFriend (): { key: string; name: string } | null
declare function getDefaultAvatar (name: string): string

// Call management
declare function joinCall (callId: string, mode: string, channelId: string, options?: any): Promise<any>

// Media controls
declare function toggleGlobalMicrophone (): void
declare function toggleGlobalCamera (): void
declare function updateGlobalMediaButtons (): void

// DM call stage
declare function showDmCallStage (): void
declare function updateDmCallStageLayout (): void
