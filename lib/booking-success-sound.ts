// Prepare in a trusted click/tap, before awaiting the booking request.
// Audio is best-effort: a muted device or browser audio policy must never affect saving.
export function prepareBookingSuccessSound(): (success: boolean) => void {
  if (typeof window === 'undefined') return () => {}
  let context: AudioContext | undefined
  let finished = false
  const close = () => {
    try { void context?.close().catch(() => {}) } catch { /* no audio available */ }
  }
  try {
    const Audio = window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Audio) return () => {}
    context = new Audio()
    if (context.state === 'suspended') void context.resume().catch(() => {})
  } catch {
    close()
    return () => {}
  }

  return (success) => {
    if (finished) return
    finished = true
    if (!success || !context || context.state !== 'running') {
      close()
      return
    }
    try {
      const start = context.currentTime
      // A short, friendly confirmation beep, not an alarm.
      const oscillator = context.createOscillator()
      const gain = context.createGain()
      oscillator.type = 'sine'
      oscillator.frequency.setValueAtTime(880, start)
      gain.gain.setValueAtTime(0.001, start)
      gain.gain.exponentialRampToValueAtTime(0.35, start + 0.025)
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.24)
      oscillator.connect(gain)
      gain.connect(context.destination)
      oscillator.start(start)
      oscillator.stop(start + 0.25)
      window.setTimeout(close, 450)
    } catch {
      close()
    }
  }
}
