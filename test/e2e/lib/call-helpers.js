/**
 * Call-specific E2E helpers: state inspection, WebRTC waiting, dialog acceptance.
 */

import { evaluate, pollUntil, info, dump } from './harness.js'

export async function dumpCallState (cdp, who) {
  const s = await evaluate(cdp, `
    (() => {
      const participants = {}
      for (const [id, p] of (state.callParticipants || new Map())) {
        participants[id.slice(0, 12)] = {
          connectionState: p.peerConnection?.connectionState ?? null,
          iceState: p.peerConnection?.iceConnectionState ?? null,
          cameraActive: p.cameraActive,
          hasStream: Boolean(p.stream)
        }
      }
      return {
        activeCall: state.activeCall
          ? { id: state.activeCall.id?.slice(0, 12), scope: state.activeCall.scope, mode: state.activeCall.mode }
          : null,
        localMedia: state.localMedia
          ? { cameraEnabled: state.localMedia.cameraEnabled, micEnabled: state.localMedia.micEnabled }
          : null,
        callParticipantsCount: (state.callParticipants || new Map()).size,
        callParticipants: participants
      }
    })()
  `)
  dump(who, s)
  return s
}

export async function localTrackStatus (cdp) {
  return evaluate(cdp, `
    (() => {
      const stream = state.localCallStream
      if (!stream) return { hasStream: false, hasTrack: false }
      const vt = stream.getVideoTracks()[0]
      if (!vt) return { hasStream: true, hasTrack: false }
      return { hasStream: true, hasTrack: true, isDummy: Boolean(vt.isDummy), enabled: vt.enabled, readyState: vt.readyState }
    })()
  `)
}

export async function waitForWebRtcConnect (cdpA, cdpB, label = 'WebRTC') {
  let aliceOk = false, bobOk = false
  await pollUntil(async () => {
    const a = await evaluate(cdpA, `[...(state.callParticipants?.values()||[])][0]?.peerConnection?.connectionState`)
    const b = await evaluate(cdpB, `[...(state.callParticipants?.values()||[])][0]?.peerConnection?.connectionState`)
    info(`  ${label} — Alice: ${a ?? 'none'}  Bob: ${b ?? 'none'}`)
    aliceOk = a === 'connected'
    bobOk   = b === 'connected'
    return aliceOk && bobOk
  }, { timeoutMs: 30000, intervalMs: 1500, label: `${label} connected both sides` })
  return { aliceConnected: aliceOk, bobConnected: bobOk }
}

export async function waitForCallEnd (cdpA, cdpB) {
  await pollUntil(async () => {
    const a = await evaluate(cdpA, `state.activeCall === null`)
    const b = await evaluate(cdpB, `state.activeCall === null`)
    info(`  Call end — Alice cleared: ${a}  Bob cleared: ${b}`)
    return a && b
  }, { timeoutMs: 12000, intervalMs: 600, label: 'activeCall null on both sides' })
}

export async function acceptCallDialog (cdp, who, { expectWord = 'voice', timeoutMs = 30000 } = {}) {
  await pollUntil(
    () => evaluate(cdp, `!document.querySelector('#appDialogModal')?.classList.contains('hidden')`),
    { timeoutMs, label: `${who} dialog visible` }
  )
  const text = await evaluate(cdp, `document.querySelector('#appDialogMessage')?.textContent`)
  info(`${who} dialog: "${text}"`)
  const hasExpectedWord = String(text).toLowerCase().includes(expectWord)
  await evaluate(cdp, `document.querySelector('#appDialogConfirm').click()`)
  info(`${who} accepted`)
  return { dialogText: text, hasExpectedWord }
}
