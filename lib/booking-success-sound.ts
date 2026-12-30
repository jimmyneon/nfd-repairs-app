// Original 300 ms tactile confirmation sound, bundled to avoid a network request.
const SOUND_BASE64 = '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'

export function prepareBookingSuccessSound(): (success: boolean) => void {
  if (typeof window === 'undefined') return () => {}

  let context: AudioContext | undefined
  let finished = false
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    try { void context?.close().catch(() => {}) } catch {}
  }

  try {
    const Audio = window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Audio) return () => {}
    const ctx = context = new Audio()
    // Unlock during the customer's actual tap, not after the network request.
    const ready = ctx.state === 'suspended' ? ctx.resume().catch(() => {}) : Promise.resolve()
    const bytes = Uint8Array.from(atob(SOUND_BASE64), char => char.charCodeAt(0))
    const decoded = ctx.decodeAudioData(bytes.buffer).catch(() => null)

    return success => {
      if (finished) return
      finished = true
      if (!success) {
        close()
        return
      }

      // Don't interrupt the booking flow, even when sound is blocked.
      const timeout = window.setTimeout(close, 2000)
      void Promise.all([ready, decoded]).then(([, buffer]) => {
        if (closed || !buffer || ctx.state !== 'running') {
          window.clearTimeout(timeout)
          close()
          return
        }
        const source = ctx.createBufferSource()
        source.buffer = buffer
        source.connect(ctx.destination)
        source.onended = () => {
          window.clearTimeout(timeout)
          close()
        }
        source.start()
      }).catch(() => {
        window.clearTimeout(timeout)
        close()
      })
    }
  } catch {
    close()
    return () => {}
  }
}
