import { beforeEach, describe, expect, it, vi } from 'vitest'
import { quoteReminderHours, quoteReminderMessage, runStaffQuoteReminders } from '@/lib/staff-quote-reminders'
const one = { id: 'one', enquiry_ref: 'ENQ-1', enquiry_type: 'repair_quote', status: 'approved', created_at: '2026-11-30', customer_name: 'Alex', device_model: 'PS5', quoted_price: 75 }
const two = { ...one, id: 'two', enquiry_ref: 'ENQ-2', status: 'pending', customer_name: 'Sam', device_model: 'iPhone 12', quoted_price: 0 }
const state = { rows: [] as any[], claims: [] as any[], finishes: [] as any[], notifications: [] as any[], claimError: false, ackOnUpsert: false }
const db = { rpc: vi.fn(async (name: string, args: any) => {
  if (name === 'claim_staff_quote_reminders') return { data: state.claims, error: state.claimError ? {} : null }
  state.finishes.push(args); return { error: null }
}), from: (table: string) => ({ select: () => ({ in: async () => ({ data: state.rows, error: null }) }), upsert: async (payload: any) => { (Array.isArray(payload)?payload:[payload]).forEach(payload=>state.notifications.push({ table, payload })); if(state.ackOnUpsert) state.rows=state.rows.map(row=>({...row,staff_handled_at:'2026-11-30'})); return { error: null } }, update: () => ({ in: async () => ({ error: null }) }) }) }
const fetchMock = vi.fn()
beforeEach(() => {
  state.rows = [one]; state.claims = [{ enquiry_id: 'one', notification_id: 'notification-one', claim_token: 'lease' }]; state.finishes = []; state.notifications = []; state.claimError = false; state.ackOnUpsert = false
  fetchMock.mockReset(); fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true, sent: 1 }) }); vi.stubGlobal('fetch', fetchMock)
})
describe('staff quote reminders', () => {
  it('names a phone quote and channel in both staff notifications and the grouped push', async () => {
    state.rows = [{ ...two, id: 'one', quote_source: 'ai-desk-quote-request' }]
    await runStaffQuoteReminders(db as any)
    expect(state.notifications[0].payload.title).toBe('Phone quote — action required')
    expect(state.notifications[0].payload.body).toContain('Phone call')
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(payload.title).toContain('Phone quote')
    expect(payload.body).toContain('Phone call')
    expect(payload.body).not.toContain('£0')
  })
  it.each([
    ['2026-11-30T10:00:00Z', true], ['2026-11-30T17:00:00Z', false],
    ['2026-12-01T12:00:00Z', false], ['2026-12-05T14:59:00Z', true],
    ['2026-12-05T15:00:00Z', false], ['2026-12-06T12:00:00Z', false],
    ['2026-06-29T09:00:00Z', true], ['2026-06-29T16:00:00Z', false],
  ])('respects London opening hours at %s', (time, expected) => expect(quoteReminderHours(new Date(time))).toBe(expected))
  it('prioritises accepted quotes and never includes a zero price', () => {
    const message = quoteReminderMessage([two, one])
    expect(message.title).toContain('1 accepted quote'); expect(message.body.indexOf('Alex')).toBeLessThan(message.body.indexOf('Sam'))
    expect(message.body).toContain('£75.00'); expect(message.body).not.toContain('£0')
    expect(message.body).toContain('Dealt with')
  })
  it('sends one grouped staff push and keeps a stable notification identity', async () => {
    state.rows = [two, one]; state.claims.push({ enquiry_id: 'two', notification_id: 'notification-two', claim_token: 'lease' })
    const result = await runStaffQuoteReminders(db as any)
    expect(result.sent).toBe(2); expect(fetchMock).toHaveBeenCalledTimes(1)
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(payload).toMatchObject({ app_id: 'nfd-repairs', priority: 'high', data: { notification_tag: 'quote-action-required' } })
    expect(state.notifications.map(x => x.payload.id)).toEqual(['notification-two', 'notification-one'])
    expect(state.finishes.at(-1)).toMatchObject({ p_claim_token: 'lease', p_outcome: 'sent' })
    expect(fetchMock.mock.calls.every(([url]: any[]) => !String(url).includes('customer'))).toBe(true)
  })
  it.each([{ staff_handled_at: '2026-11-30' }, { converted_to_job: true }, { converted_job_id: 'job' }, { status: 'rejected' }, { status: 'more_info_requested', responded_at: '2026-11-30' }])('stops before delivery if the enquiry is handled or resolved: %o', patch => {
    state.rows = [{ ...one, ...patch, ...(patch.status === 'more_info_requested' ? { proceed_with_repair: false } : {}) }]
    return runStaffQuoteReminders(db as any).then(result => { expect(result.sent).toBe(0); expect(fetchMock).not.toHaveBeenCalled(); expect(state.finishes[0].p_outcome).toBe('cancel') })
  })
  it('does not treat reading a notification as business acknowledgement', async () => {
    await runStaffQuoteReminders(db as any)
    expect(state.notifications[0].payload.is_read).toBe(false)
    expect(state.finishes.at(-1).p_outcome).toBe('sent')
  })
  it('uses only the staff webhook as fallback when no NF Hub device accepts it', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, sent: 0 }) })
    const result = await runStaffQuoteReminders(db as any)
    expect(result.channel).toBe('macrodroid')
    expect(fetchMock.mock.calls[1][1].body).toMatch(/^https:\/\/.*\/app\/enquiries\?ref=ENQ-1$/)
    expect(fetchMock.mock.calls[1][1].body).not.toContain('phone')
  })
  it('keeps failed staff deliveries retryable instead of recording them as sent', async () => {
    fetchMock.mockResolvedValue({ ok: false })
    await expect(runStaffQuoteReminders(db as any)).rejects.toThrow()
    expect(state.finishes.at(-1).p_outcome).toBe('retry')
    expect(state.finishes.some(x => x.p_outcome === 'sent')).toBe(false)
  })
  it('rechecks acknowledgement immediately before sending to the phone', async () => {
    state.ackOnUpsert = true
    const result = await runStaffQuoteReminders(db as any)
    expect(result.sent).toBe(0); expect(fetchMock).not.toHaveBeenCalled()
    expect(state.finishes.at(-1).p_outcome).toBe('cancel')
  })
  it('does not send without a claimed lease', async () => {
    state.claims = []
    expect((await runStaffQuoteReminders(db as any)).sent).toBe(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
