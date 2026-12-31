import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const send = vi.hoisted(() => vi.fn())
vi.mock('web-push', () => ({ default: { sendNotification: send } }))
import { sendStaffWebPush, staffPushPath } from '@/lib/staff-web-push'

const device = { endpoint: 'https://fcm.googleapis.com/fcm/send/example', user_id: 'staff-1', p256dh: 'key', auth: 'auth' }
const alert = { title: 'New repair', body: 'PS5', type: 'NEW_JOB', url: '/app/jobs/1', jobId: '1' }

function database(rows: any[] = [device]) {
  const filters: any[] = []
  const removed: any[] = []
  const db = { from: (table: string) => {
    if (table === 'staff_push_delivery_log') return { insert: async () => ({ error: null }), update: () => ({ eq: async () => ({ error: null }) }) }
    expect(table).toBe('booking_checkin_alert_devices')
    const select: any = { eq: (key: string, value: string) => { filters.push([key, value]); return select },
      then: (resolve: any) => Promise.resolve({ data: rows, error: null }).then(resolve) }
    const del: any = { eq: (key: string, value: string) => { removed.push([key, value]); return del },
      then: (resolve: any) => Promise.resolve({ error: null }).then(resolve) }
    return { select: () => select, update: () => del }
  } }
  return { db: db as any, filters, removed }
}
beforeEach(() => { vi.stubEnv('NEXT_PUBLIC_VAPID_PUBLIC_KEY', 'public'); vi.stubEnv('VAPID_PRIVATE_KEY', 'private'); vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://nfd-repairs-app.vercel.app'); send.mockReset(); send.mockResolvedValue({ statusCode: 201 }) })
afterEach(() => vi.unstubAllEnvs())
describe('staff web push', () => {
  it('uses the existing check-in device, includes a direct app link and counts acceptance', async () => {
    const { db } = database()
    expect(await sendStaffWebPush(db, alert)).toMatchObject({ sent: 1, total: 1, shouldFallback: false })
    expect(JSON.parse(send.mock.calls[0][1])).toMatchObject({ ...alert, deliveryId: expect.any(String) })
  })
  it('restricts a test alert to the signed-in user and exact device', async () => {
    const { db, filters } = database()
    await sendStaffWebPush(db, alert, { userId: device.user_id, endpoint: device.endpoint })
    expect(filters).toEqual([['user_id', device.user_id], ['endpoint', device.endpoint]])
  })
  it('marks only the expired endpoint and leaves other devices intact', async () => {
    const { db, removed } = database()
    send.mockRejectedValue({ statusCode: 410 })
    expect(await sendStaffWebPush(db, alert)).toMatchObject({ sent: 0, total: 1, shouldFallback: true })
    expect(removed).toEqual([['endpoint', device.endpoint], ['user_id', device.user_id]])
  })
  it('does not send or fall back for a disabled category', async () => {
    const { db } = database([{ ...device, preferences: { bookings: false } }])
    expect(await sendStaffWebPush(db, alert)).toMatchObject({ sent: 0, suppressed: true, shouldFallback: false })
    expect(send).not.toHaveBeenCalled()
  })
  it('respects explicit legacy fallback opt-out even when push fails', async () => {
    const { db } = database([{ ...device, legacy_fallback: false }])
    send.mockRejectedValue({ statusCode: 503 })
    expect(await sendStaffWebPush(db, alert)).toMatchObject({ sent: 0, shouldFallback: false })
  })
  it('keeps routine updates quiet by default', async () => {
    const { db } = database()
    expect(await sendStaffWebPush(db, { ...alert, type: 'JOB_UPDATE' })).toMatchObject({ sent: 0, suppressed: true, shouldFallback: false })
  })
  it('never sends to untrusted push hosts or opens off-site destinations', async () => {
    const { db } = database([{ ...device, endpoint: 'https://example.org/push' }])
    expect(await sendStaffWebPush(db, alert)).toMatchObject({ sent: 0, total: 0 })
    expect(send).not.toHaveBeenCalled()
    expect(staffPushPath('https://example.org/app/jobs/1')).toBe('/app/notifications')
    expect(staffPushPath('https://nfd-repairs-app.vercel.app/app/enquiries?ref=ABC')).toBe('/app/enquiries?ref=ABC')
  })
})
