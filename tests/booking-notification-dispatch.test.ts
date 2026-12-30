import { describe, expect, it, vi } from 'vitest'
import { dispatchBookingNotification } from '@/lib/booking-notification-dispatch'

describe('booking notification dispatch', () => {
  it('returns before the notification completes when registered', async () => {
    let resolve!: () => void
    const task = new Promise<void>(r => { resolve = r })
    const register = vi.fn()
    await dispatchBookingNotification(() => task, true, register)
    expect(register).toHaveBeenCalledTimes(1)
    resolve()
    await register.mock.calls[0][0]
  })
  it('waits in ordinary flows and when registration fails', async () => {
    for (const defer of [false, true]) {
      let resolve!: () => void
      const task = new Promise<void>(r => { resolve = r })
      let completed = false
      const dispatch = dispatchBookingNotification(() => task, defer, () => { throw Error('unsupported') }).then(() => { completed = true })
      await Promise.resolve()
      expect(completed).toBe(false)
      resolve()
      await dispatch
      expect(completed).toBe(true)
    }
  })
})
