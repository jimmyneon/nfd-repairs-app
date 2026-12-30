import { afterEach, describe, expect, it, vi } from 'vitest'
import { prepareBookingSuccessSound } from '@/lib/booking-success-sound'

function mockAudio(state: AudioContextState = 'running') {
  const start = vi.fn()
  const stop = vi.fn()
  const close = vi.fn().mockResolvedValue(undefined)
  const resume = vi.fn().mockResolvedValue(undefined)
  const oscillator = { frequency: { setValueAtTime: vi.fn() }, connect: vi.fn(), start, stop }
  const gain = { gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() }
  class Context {
    state = state
    currentTime = 0
    destination = {}
    createOscillator = () => oscillator
    createGain = () => gain
    close = close
    resume = resume
  }
  vi.stubGlobal('window', { AudioContext: Context, setTimeout: (callback: () => void) => callback() })
  return { start, stop, close, resume }
}

afterEach(() => vi.unstubAllGlobals())

describe('booking success sound', () => {
  it('does not play until the save succeeds and only plays once', () => {
    const audio = mockAudio()
    const finish = prepareBookingSuccessSound()
    expect(audio.start).not.toHaveBeenCalled()
    finish(true)
    finish(false)
    finish(true)
    expect(audio.start).toHaveBeenCalledTimes(1)
    expect(audio.stop).toHaveBeenCalledTimes(1)
    expect(audio.close).toHaveBeenCalledTimes(1)
  })
  it('never beeps on failed submission', () => {
    const audio = mockAudio()
    const finish = prepareBookingSuccessSound()
    finish(false)
    finish(true)
    expect(audio.start).not.toHaveBeenCalled()
    expect(audio.close).toHaveBeenCalledTimes(1)
  })
  it('attempts to unlock audio synchronously and tolerates blocked playback', () => {
    const audio = mockAudio('suspended')
    const finish = prepareBookingSuccessSound()
    expect(audio.resume).toHaveBeenCalledTimes(1)
    expect(() => finish(true)).not.toThrow()
    expect(audio.start).not.toHaveBeenCalled()
  })
  it('does not interfere when audio is unavailable', () => {
    vi.stubGlobal('window', {})
    expect(() => prepareBookingSuccessSound()(true)).not.toThrow()
  })
})
