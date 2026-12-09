import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { canBackfillCollectionMessage, reviewRequestsAllowed, serviceAftercareMessage } from '@/lib/repair-aftercare-message'
import { generatePostCollectionEmail } from '@/lib/email-post-collection'

const m = vi.hoisted(() => ({ client: vi.fn(), sms: vi.fn(), email: vi.fn(), updates: [] as any[], job: {} as any }))
vi.mock('@/lib/resilience', () => ({ createServiceClient: m.client, supabaseRetry: (f: any) => f(), sendSms: m.sms }))
vi.mock('@supabase/supabase-js', () => ({ createClient: m.client }))
vi.mock('@/lib/email', () => ({ sendEmail: m.email }))
vi.mock('@/lib/api-auth', () => ({ requireStaffOrCron: async () => null }))
import { POST as manual } from '@/app/api/jobs/send-aftercare-sms/route'
import { POST as schedule } from '@/app/api/jobs/schedule-collection-sms/route'
const request = () => new NextRequest('https://example.test/api/test', { method: 'POST', body: JSON.stringify({ jobId: 'test' }) })
beforeEach(() => {
  vi.clearAllMocks(); m.updates = []
  m.job = { id: 'test', status: 'COLLECTED', job_ref: 'TEST', customer_name: 'Pat', customer_phone: '07700900111', device_make: 'Apple', device_model: 'iPad', tracking_token: 'long-token', skip_review_request: true }
  m.sms.mockResolvedValue({ ok: true }); m.email.mockResolvedValue({ success: true })
  m.client.mockReturnValue({ from: (table: string) => {
    const q: any = { select: () => q, eq: () => q,
      update: (values: any) => { m.updates.push(values); return q },
      insert: () => q,
      single: async () => ({ data: table === 'jobs' ? m.job : null, error: null }),
      then: (resolve: any) => Promise.resolve({ error: null }).then(resolve),
    }; return q
  } })
})
describe('service aftercare independent of reviews', () => {
  it.each([{}, { customer_flag: 'awkward' }, { customer_flag: 'sensitive' }])('allows a staff aftercare message with reviews switched off: %j', async change => {
    Object.assign(m.job, change)
    expect((await manual(request())).status).toBe(200)
    const message = m.sms.mock.calls[0][1]
    expect(message).toContain('before making a trip')
    expect(message).toContain('Get help with my repair')
    expect(message).not.toMatch(/review|5-star/i)
  })
  it('schedules one collection follow-up but no review reminder for an excluded customer', async () => {
    expect((await schedule(request())).status).toBe(200)
    expect(m.updates.some(row => row.post_collection_sms_scheduled_at)).toBe(true)
    expect(m.updates.some(row => row.review_reminder_sms_scheduled_at)).toBe(false)
  })
  it('still schedules a review reminder when enabled', async () => {
    m.job.skip_review_request = false
    await schedule(request())
    expect(m.updates.some(row => row.review_reminder_sms_scheduled_at)).toBe(true)
  })
  it('does not reschedule a collection follow-up that already went out', async () => {
    m.job.post_collection_sms_sent_at = '2026-12-09T10:00:00Z'
    await schedule(request())
    expect(m.updates.some(row => row.post_collection_sms_scheduled_at)).toBe(false)
  })
  it('does not schedule or send a collection follow-up for an active repair', async () => {
    m.job.status = 'IN_REPAIR'
    expect((await (await schedule(request())).json()).skipped).toBe(true)
    expect((await (await manual(request())).json()).skipped).toBe(true)
    expect(m.updates).toHaveLength(0); expect(m.sms).not.toHaveBeenCalled()
  })
  it('does not turn historical review exclusions into a new backlog', () => {
    expect(canBackfillCollectionMessage({ skip_review_request: true, collected_at: '2026-12-01' })).toBe(false)
    expect(canBackfillCollectionMessage({ customer_flag: 'awkward', collected_at: '2026-12-01' })).toBe(false)
    expect(canBackfillCollectionMessage({ skip_review_request: true, collected_at: '2026-12-10' })).toBe(true)
    expect(canBackfillCollectionMessage({ repair_outcome: 'unrepaired', collected_at: '2026-12-10' })).toBe(false)
  })
  it('honours edited service guidance but rejects a saved review template', () => {
    expect(serviceAftercareMessage(m.job, 'Hi {first_name}, please message us first.')).toBe('Hi Pat, please message us first.')
    expect(serviceAftercareMessage(m.job, 'Please leave a review: {review_link}')).not.toMatch(/review/i)
  })
  it('keeps review requests separate from help in email', () => {
    const email = generatePostCollectionEmail({ job: m.job, googleReviewLink: 'https://example.test/review' })
    for (const body of [email.text, email.html]) {
      expect(body).toContain('warranty check'); expect(body).toContain('new ready-to-collect message')
      expect(body).not.toContain('https://example.test/review')
    }
    expect(reviewRequestsAllowed(m.job)).toBe(false)
    expect(serviceAftercareMessage(m.job)).not.toMatch(/review/i)
  })
})
