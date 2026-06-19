function stopRingtoneLoop () {
  if (state.ringingTimer) clearInterval(state.ringingTimer)
  state.ringingTimer = null
}

function playTonePreset (name: string, options: TonePresetOptions = {}) {
  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext
  if (!AudioCtx) return

  const ctx = new AudioCtx()
  const now = ctx.currentTime
  const steps: Record<string, number[][]> = {
    ping: [[880, 0.08, 0], [660, 0.1, 0.09]],
    chime: [[523.25, 0.1, 0], [659.25, 0.12, 0.11], [783.99, 0.16, 0.24]],
    knock: [[210, 0.08, 0], [200, 0.08, 0.12], [190, 0.1, 0.24]],
    'ring-classic': [[659.25, 0.18, 0], [783.99, 0.18, 0.22], [659.25, 0.18, 0.44]],
    'ring-soft': [[440, 0.2, 0], [554.37, 0.2, 0.24], [659.25, 0.2, 0.48]],
    'ring-bell': [[987.77, 0.16, 0], [880, 0.16, 0.2], [783.99, 0.24, 0.4]]
  }

  const repeats = Math.max(1, Number(options.repeats) || 1)
  const seq = steps[name] || steps.ping
  const seqDuration = Math.max(...seq.map(([, d, o]) => d + o))
  const repeatGap = Number(options.repeatGap)
  const cycleGap = Number.isFinite(repeatGap) ? Math.max(0, repeatGap) : 0.12
  const cycleLength = seqDuration + cycleGap

  for (let cycle = 0; cycle < repeats; cycle++) {
    const cycleOffset = cycle * cycleLength
    for (const [freq, duration, offset] of seq) {
      const startAt = now + cycleOffset + offset
      const stopAt = startAt + duration
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.0001, startAt)
      gain.gain.exponentialRampToValueAtTime(0.12, startAt + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, stopAt)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(startAt)
      osc.stop(stopAt)
    }
  }

  const total = (repeats * cycleLength) + 0.2
  setTimeout(() => { ctx.close().catch(() => {}) }, total * 1000)
}

function playNotificationTone () {
  playTonePreset(state.settings.notificationTone)
}

function startRingtoneLoop () {
  stopRingtoneLoop()
  playTonePreset(state.settings.ringtone)
  state.ringingTimer = setInterval(() => {
    playTonePreset(state.settings.ringtone)
  }, 1800)
}
