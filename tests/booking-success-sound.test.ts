import { afterEach, describe, expect, it, vi } from 'vitest'
import { prepareBookingSuccessSound } from '@/lib/booking-success-sound'

function mockAudio(state: AudioContextState = 'running', decodeFails = false) {
  const start = vi.fn()
  const close = vi.fn().mockResolvedValue(undefined)
  const resume = vi.fn().mockResolvedValue(undefined)
  const source = { buffer: null, connect: vi.fn(), start, onended: null as (() => void) | null }
  const decode = vi.fn(async (bytes: ArrayBuffer) => {
    if (decodeFails) throw new Error('decode failed')
    expect(bytes.byteLength).toBeGreaterThan(1000)
    return {}
  })
  class Context {
    state = state
    destination = {}
    createBufferSource = () => source
    decodeAudioData = decode
    close = close
    resume = resume
  }
  vi.stubGlobal('window', { AudioContext: Context, setTimeout: vi.fn(() => 1), clearTimeout: vi.fn() })
  return { start, close, resume, source, decode }
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }

afterEach(() => vi.unstubAllGlobals())

describe('booking success sound', () => {
  it('prepares embedded audio on tap and plays only once after success', async () => {
    const audio = mockAudio()
    const finish = prepareBookingSuccessSound()
    expect(audio.decode).toHaveBeenCalledTimes(1)
    expect(audio.start).not.toHaveBeenCalled()
    finish(true)
    finish(false)
    finish(true)
    await flush()
    expect(audio.start).toHaveBeenCalledTimes(1)
    audio.source.onended?.()
    expect(audio.close).toHaveBeenCalledTimes(1)
  })
  it('never plays on failed submission', async () => {
    const audio = mockAudio()
    const finish = prepareBookingSuccessSound()
    finish(false)
    finish(true)
    await flush()
    expect(audio.start).not.toHaveBeenCalled()
    expect(audio.close).toHaveBeenCalledTimes(1)
  })
  it('attempts to unlock audio synchronously and tolerates blocked playback', async () => {
    const audio = mockAudio('suspended')
    const finish = prepareBookingSuccessSound()
    expect(audio.resume).toHaveBeenCalledTimes(1)
    expect(() => finish(true)).not.toThrow()
    await flush()
    expect(audio.start).not.toHaveBeenCalled()
    expect(audio.close).toHaveBeenCalledTimes(1)
  })
  it('tolerates decode failure', async () => {
    const audio = mockAudio('running', true)
    prepareBookingSuccessSound()(true)
    await flush()
    expect(audio.start).not.toHaveBeenCalled()
    expect(audio.close).toHaveBeenCalledTimes(1)
  })
  it('does not interfere when audio is unavailable', () => {
    vi.stubGlobal('window', {})
    expect(() => prepareBookingSuccessSound()(true)).not.toThrow()
  })
})
