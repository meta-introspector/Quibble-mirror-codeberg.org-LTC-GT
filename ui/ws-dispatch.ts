import type { PipelineContext } from './handlers/context.js'
import { handleSetProfile, handleSetPresenceStatus } from './handlers/profile.js'
import { downloadSeedPhrase, importSeedPhraseHandler, resetLocalDb } from './handlers/identity.js'
import {
  handleCreateRoom, handleSetRoomProfile, handleSetRoomName, handleJoinRoom,
  handleKickUserChannel, handleBanUser, handleUnbanUser,
  handleSetRoomAdmins, handleSetRoomOwner, handleDisbandRoom,
  handleWatchRoom, handleLeaveRoom
} from './handlers/rooms.js'
import {
  handleSendMessage, handleEditMessage, handleToggleMessageReaction,
  handleAddChannel, handleUploadFile, handlePinMessage, handleUnpinMessage,
  handleGetHistory, handleDownloadFile, handleAddCustomEmoji, handleRemoveCustomEmoji
} from './handlers/messages.js'
import {
  handleStartCall, handleJoinCall, handleCallSignal, handleEndCall
} from './handlers/calls.js'
import {
  handleFriendRequest, handleFriendAccept, handleGetFriendLink, handleJoinFriendRoom
} from './handlers/friends.js'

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
    case 'toggle-message-reaction':   await handleToggleMessageReaction(pctx); break
    case 'add-channel':               await handleAddChannel(pctx); break
    case 'upload-file':               await handleUploadFile(pctx); break
    case 'pin-message':               await handlePinMessage(pctx); break
    case 'unpin-message':             await handleUnpinMessage(pctx); break
    case 'friend-request':            await handleFriendRequest(pctx); break
    case 'friend-accept':             await handleFriendAccept(pctx); break
    case 'get-friend-link':           handleGetFriendLink(pctx); break
    case 'join-friend-room':          await handleJoinFriendRoom(pctx); break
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
    case 'get-history':               await handleGetHistory(pctx); break
    case 'watch-room':                handleWatchRoom(pctx); break
    case 'leave-room':                await handleLeaveRoom(pctx); break
    case 'reset-local-db':            resetLocalDb(pctx); break
    case 'download-seed-phrase':      await downloadSeedPhrase(pctx); break
    case 'import-seed-phrase':        await importSeedPhraseHandler(pctx); break
  }
}
