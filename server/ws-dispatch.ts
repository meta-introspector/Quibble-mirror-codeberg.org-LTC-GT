/**
 * WebSocket message dispatcher.
 *
 * Routes each incoming message to the correct handler based on msg.type.
 * Unknown message types are silently ignored.
 */

import type { PipelineContext } from './context.js'
import { handleSetProfile, handleSetPresenceStatus } from './profile/handler.js'
import { downloadSeedPhrase, importSeedPhraseHandler, resetLocalDb } from './identity/handler.js'
import { handleCreateRoom, handleSetRoomProfile, handleSetRoomName, handleJoinRoom, handleKickUserChannel, handleBanUser, handleUnbanUser, handleSetRoomAdmins, handleSetRoomOwner, handleDisbandRoom, handleWatchRoom, handleLeaveRoom } from './room/handler.js'
import { handleSendMessage, handleEditMessage, handleDeleteMessage, handleToggleMessageReaction, handleAddChannel, handleUploadFile, handlePinMessage, handleUnpinMessage, handleGetHistory, handleDownloadFile, handleAddCustomEmoji, handleRemoveCustomEmoji } from './messages/handler.js'
import { handleStartCall, handleJoinCall, handleCallSignal, handleEndCall, handleLeaveCall } from './calls/handler.js'
import { handleFriendRequest, handleFriendAccept, handleRemoveFriend, handleDeclineFriendRequest, handleCancelFriendRequest } from './friends/handler.js'
import { handleMarkNotificationRead, handleDismissNotification, handleMarkAllNotificationsRead } from './notifications/handler.js'
import { handleGetPreferences, handleMuteRoom, handleUnmuteRoom, handleMuteUser, handleUnmuteUser } from './preferences/handler.js'

export async function dispatchMessage (pctx: PipelineContext): Promise<void> {
  switch (pctx.msg.type) {
    case 'set-profile':               await handleSetProfile(pctx); break
    case 'set-presence-status':       await handleSetPresenceStatus(pctx); break
    case 'create-room':               await handleCreateRoom(pctx); break
    case 'set-room-profile':          await handleSetRoomProfile(pctx); break
    case 'set-room-name':             await handleSetRoomName(pctx); break
    case 'join-room':                 await handleJoinRoom(pctx); break
    case 'send-message':              await handleSendMessage(pctx); break
    case 'edit-message':              await handleEditMessage(pctx); break
    case 'delete-message':            await handleDeleteMessage(pctx); break
    case 'toggle-message-reaction':   await handleToggleMessageReaction(pctx); break
    case 'add-channel':               await handleAddChannel(pctx); break
    case 'upload-file':               await handleUploadFile(pctx); break
    case 'pin-message':               await handlePinMessage(pctx); break
    case 'unpin-message':             await handleUnpinMessage(pctx); break
    case 'friend-request':            await handleFriendRequest(pctx); break
    case 'friend-accept':             await handleFriendAccept(pctx); break
    case 'decline-friend-request':    handleDeclineFriendRequest(pctx); break
    case 'cancel-friend-request':     handleCancelFriendRequest(pctx); break
    case 'remove-friend':             await handleRemoveFriend(pctx); break
    case 'kick-user-channel':         await handleKickUserChannel(pctx); break
    case 'ban-user':                  await handleBanUser(pctx); break
    case 'unban-user':                await handleUnbanUser(pctx); break
    case 'download-file':             await handleDownloadFile(pctx); break
    case 'add-custom-emoji':          await handleAddCustomEmoji(pctx); break
    case 'remove-custom-emoji':       await handleRemoveCustomEmoji(pctx); break
    case 'set-room-admins':           await handleSetRoomAdmins(pctx); break
    case 'set-room-owner':            await handleSetRoomOwner(pctx); break
    case 'disband-room':              await handleDisbandRoom(pctx); break
    case 'start-call':                await handleStartCall(pctx); break
    case 'join-call':                 await handleJoinCall(pctx); break
    case 'call-signal':               await handleCallSignal(pctx); break
    case 'end-call':                  await handleEndCall(pctx); break
    case 'leave-call':                await handleLeaveCall(pctx); break
    case 'get-history':               await handleGetHistory(pctx); break
    case 'watch-room':                handleWatchRoom(pctx); break
    case 'leave-room':                await handleLeaveRoom(pctx); break
    case 'notification-read':          handleMarkNotificationRead(pctx); break
    case 'notification-dismiss':       handleDismissNotification(pctx); break
    case 'notifications-read-all':     handleMarkAllNotificationsRead(pctx); break
    case 'preferences-get':            handleGetPreferences(pctx); break
    case 'preferences-mute-room':      handleMuteRoom(pctx); break
    case 'preferences-unmute-room':    handleUnmuteRoom(pctx); break
    case 'preferences-mute-user':      handleMuteUser(pctx); break
    case 'preferences-unmute-user':    handleUnmuteUser(pctx); break
    case 'reset-local-db':            resetLocalDb(pctx); break
    case 'download-seed-phrase':      await downloadSeedPhrase(pctx); break
    case 'import-seed-phrase':        await importSeedPhraseHandler(pctx); break
  }
}
