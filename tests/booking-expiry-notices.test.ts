import { beforeEach, describe, expect, it, vi } from 'vitest'

const transport = vi.hoisted(() => ({
  sms: vi.fn(), email: vi.fn(),
}))
vi.mock('@/lib/resilience', () => ({
  isWithinShopSendingHours: async () => true,
  sendSms: transport.sms,
}))
vi.mock('@/lib/email', () => ({ sendEmail: transport.email }))
vi.mock('@/lib/sms-template', () => ({
  getFirstName: (name: string) => name.split(' ')[0],
  safeDeviceLabel: (_make: string, model: string) => model,
}))
vi.mock('@/lib/utils', () => ({
  shortTrackingLink: (token: string) => 'https://example.test/t/' + token,
  repairPaymentLink: (job: { short_token: string }) => 'https://example.test/pay/' + job.short_token,
}))
vi.mock('@/lib/landline-contact', () => ({ isUkLandline: (phone: string) => phone.startsWith('01') }))

import { buildBookingExpiryNotice, sendBookingExpiryNotices } from '@/lib/booking-expiry-notices'

const job = {
  id: 'example-id', job_ref: 'EXAMPLE', customer_name: 'Test Person',
  customer_phone: '07700900123', customer_email: 'test@example.test',
  device_make: 'Sony', device_model: 'PS5', status: 'AWAITING_DEVICE',
  tracking_token: 'tracking', short_token: 'short', message_preference: null,
  attempted_at: '2026-12-18T10:15:00+00:00',
}
function fakeDb(overrides: Record<string, unknown> = {}, selected = job) {
  const logs: Array<{ table: string; record: any }> = []
  const db = {
    rpc: vi.fn(async () => ({ data: [selected], error: null })),
    from: (table: string) => {
      const insert = async (record: any) => { logs.push({ table, record }); return { error: null } }
      const select = () => ({
        eq: () => ({ maybeSingle: async () => ({
          data: { ...selected, device_in_shop: false, deposit_received: false, payment_received: false,
            booking_expiry_notice_attempted_at: selected.attempted_at, ...overrides }, error: null,
        }) }),
      })
      return { select, insert }
    },
  }
  return { db: db as any, logs }
}

beforeEach(() => {
  transport.sms.mockReset().mockResolvedValue({ ok: true, queued: false })
  transport.email.mockReset().mockResolvedValue({ success: true })
})
describe('final booking expiry notice', () => {
  it('uses a friendly seven-day deadline and the correct payment link for an unpaid deposit', () => {
    const notice = buildBookingExpiryNotice({ ...job, status: 'AWAITING_DEPOSIT' })
    expect(notice.body).toContain('seven days')
    expect(notice.body).toContain('https://example.test/pay/short')
    expect(notice.body).toContain('deposit')
  })
  it('sends one SMS and logs it as sent, not another email', async () => {
    const { db, logs } = fakeDb()
    expect(await sendBookingExpiryNotices(db)).toEqual({ claimed: 1, accepted: 1, failed: 0 })
    expect(transport.sms).toHaveBeenCalledTimes(1)
    expect(transport.email).not.toHaveBeenCalled()
    expect(logs.find(x => x.table === 'sms_logs')?.record.status).toBe('SENT')
  })
  it('does not send when a customer pays after the job is claimed', async () => {
    const { db } = fakeDb({ deposit_received: true })
    expect(await sendBookingExpiryNotices(db)).toEqual({ claimed: 1, accepted: 0, failed: 1 })
    expect(transport.sms).not.toHaveBeenCalled()
    expect(transport.email).not.toHaveBeenCalled()
  })
  it('does not send after staff or a customer reply protects the booking', async () => {
    const { db } = fakeDb({ booking_keep_open_at: '2026-12-18T10:16:00Z' })
    expect(await sendBookingExpiryNotices(db)).toEqual({ claimed: 1, accepted: 0, failed: 1 })
    expect(transport.sms).not.toHaveBeenCalled()
    expect(transport.email).not.toHaveBeenCalled()
  })
  it('uses email instead of texting a landline', async () => {
    const { db, logs } = fakeDb({}, { ...job, customer_phone: '01590600000' })
    await sendBookingExpiryNotices(db)
    expect(transport.sms).not.toHaveBeenCalled()
    expect(transport.email).toHaveBeenCalledTimes(1)
    expect(logs.find(x => x.table === 'email_logs')?.record.status).toBe('SENT')
  })
  it('records a queued SMS as pending, not a successfully sent notice', async () => {
    transport.sms.mockResolvedValueOnce({ ok: true, queued: true, relayMessageId: 'relay-test' })
    const { db, logs } = fakeDb()
    await sendBookingExpiryNotices(db)
    expect(logs.find(x => x.table === 'sms_logs')?.record.status).toBe('PENDING')
    expect(logs.find(x => x.table === 'sms_logs')?.record.sent_at).toBeNull()
  })
})
