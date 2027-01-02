import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  sendSms: vi.fn(),
  smsConfigured: vi.fn(),
}))
vi.mock('@supabase/supabase-js', () => ({ createClient: mocks.createClient }))
vi.mock('@/lib/resilience', () => ({
  sendSms: mocks.sendSms,
  isSmsConfigured: mocks.smsConfigured,
}))

import { POST, pickBestJob } from '@/app/api/sms/reply/route'
import { linkOpenEnquiriesToJob } from '@/lib/enquiry-linking'
import { phoneLookupFilter } from '@/lib/phone-lookup'

// ---------------------------------------------------------------------------
// Chainable Supabase mock — records filters/inserts/updates and resolves
// per-table canned data supplied by each test.
// ---------------------------------------------------------------------------
type State = {
  enquiries?: any[]
  jobs?: any[]
  workloadJobs?: any[]
  jobCount?: number
  staffSmsCount?: number
  approvalNoteCount?: number
  enquiriesError?: any
  jobsError?: any
  adminSettings?: any[]
}

function makeSupabase(state: State, caps: Record<string, any[]>) {
  return {
    from(table: string) {
      const q: any = {
        _table: table,
        _eq: {} as Record<string, any>,
        _in: {} as Record<string, any>,
        _like: [] as [string, string][],
        _filters: [] as [string, string, string][],
        _count: false,
        _inserted: null as any,
        _updated: null as any,
        select(_cols?: string, opts?: any) { if (opts?.count) q._count = true; return q },
        eq(col: string, val: any) { q._eq[col] = val; return q },
        neq(col: string, val: any) { q._eq[`!${col}`] = val; return q },
        in(col: string, vals: any[]) { q._in[col] = vals; return q },
        filter(col: string, operator: string, value: string) { q._filters.push([col, operator, value]); return q },
        is(col: string, val: any) { q._eq[col] = val; return q },
        like(col: string, val: string) { q._like.push([col, val]); return q },
        ilike(col: string, val: string) { q._like.push([col, val]); return q },
        gte() { return q },
        lt() { return q },
        order() { return q },
        limit() { return q },
        insert(row: any) {
          q._inserted = row
          ;(caps[`${table}_inserts`] ||= []).push(row)
          return q
        },
        update(row: any) {
          q._updated = row
          ;(caps[`${table}_updates`] ||= []).push({ row, eq: q._eq })
          return q
        },
        delete() { return q },
        single() { return q._resolve(true) },
        maybeSingle() { return q._resolve(false) },
        then(onF: any, onR: any) { return q._result().then(onF, onR) },
        async _resolve(single: boolean) {
          const r = await q._result()
          return { data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error ?? null, count: r.count }
        },
        async _result() {
          if (q._inserted) {
            if (table === 'jobs') return { data: { id: 'job-new', ...q._inserted }, error: null }
            return { data: null, error: null }
          }
          if (q._updated) return { data: null, error: null }
          const matches = (row: any) => q._filters.every(([col, operator, value]) =>
            operator === 'match' ? typeof row[col] === 'string' && new RegExp(value).test(row[col]) : row[col] === value
          )
          switch (table) {
            case 'enquiries':
              if (state.enquiriesError) return { data: null, error: state.enquiriesError }
              return { data: (state.enquiries ?? []).filter(e => matches(e) && (!e.status || !q._in.status || q._in.status.includes(e.status))), error: null }
            case 'jobs':
              if (state.jobsError) return { data: null, error: state.jobsError }
              if (q._count) return { data: null, count: state.jobCount ?? 0, error: null }
              if (q._in.status) return { data: state.workloadJobs ?? [], error: null }
              return { data: (state.jobs ?? []).filter(matches), error: null }
            case 'sms_logs':
              if (q._count && q._eq.template_key === 'QUOTE_PENDING_REMINDER') {
                return { data: null, count: (caps.sms_logs_inserts ?? []).filter(log => log.template_key === 'QUOTE_PENDING_REMINDER' && q._in.status.includes(log.status)).length, error: null }
              }
              if (q._count) return { data: null, count: q._in.template_key ? 0 : (state.staffSmsCount ?? 0), error: null }
              return { data: [], error: null }
            case 'admin_settings':
              return { data: state.adminSettings ?? [], error: null }
            case 'job_events': {
              if (!q._count) return { data: [], error: null }
              const like = q._like.map(([, v]) => v).join(' ')
              if (q._eq.type === 'NOTE' && like.includes('Customer approved the quote by SMS')) {
                return { data: null, count: state.approvalNoteCount ?? 0, error: null }
              }
              return { data: null, count: 0, error: null }
            }
            default:
              return { data: [], count: 0, error: null }
          }
        },
      }
      return q
    },
  }
}

const PHONE = '07957880541'
const DEVICE = 'MacBook Air Retina 13-inch (2018–2020 Intel)'

const realJob = () => ({
  id: 'job-real',
  job_ref: 'NFD-20261116-002',
  customer_name: 'Matt',
  customer_phone: PHONE,
  status: 'DIAGNOSTIC',
  device_make: 'Apple',
  device_model: DEVICE,
  device_in_shop: true,
  issue: 'Screen repair',
  short_token: 'abc123',
  tracking_token: 'track-token',
  created_at: '2026-11-16T10:00:00Z',
  updated_at: '2026-11-16T10:00:00Z',
  quote_request_id: null,
  review_platforms_completed: [],
})

const openEnquiry = (overrides: any = {}) => ({
  id: 'enq-1',
  enquiry_ref: 'ENQ-ZXZMV7ZW',
  enquiry_type: 'repair_quote',
  status: 'pending',
  customer_name: 'Matt',
  customer_phone: PHONE,
  device_make: 'Apple',
  device_model: DEVICE,
  created_at: '2026-11-15T10:00:00Z',
  ...overrides,
})

function post(phone: string, message: string) {
  return POST(new NextRequest('https://example.test/api/sms/reply', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phone, message }),
  }))
}

describe('sms/reply routing', () => {
  let caps: Record<string, any[]>
  const setup = (state: State) => {
    caps = {}
    mocks.createClient.mockReturnValue(makeSupabase(state, caps))
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.sendSms.mockResolvedValue({ ok: true })
    mocks.smsConfigured.mockReturnValue(true)
  })
  afterEach(() => vi.unstubAllEnvs())


  it.each(['07700 900123', '+44 7700 900123', '0044-7700-900123', '(07700) 900123', '44 7700.900123'])(
    'routes UPDATE to an active job with stored phone %s',
    async customer_phone => {
      const matched = { ...realJob(), customer_phone, status: 'IN_REPAIR' }
      const different = { ...realJob(), id: 'unrelated-job', job_ref: 'NFD-UNRELATED', customer_phone: '07700 900124', updated_at: '2026-11-17T10:00:00Z' }
      setup({ enquiries: [], jobs: [different, matched], staffSmsCount: 0 })
      const res = await post('+447700900123', 'UPDATE')
      expect((await res.json()).job_ref).toBe(matched.job_ref)
      expect(mocks.sendSms).toHaveBeenCalledTimes(1)
      expect(mocks.sendSms.mock.calls[0][1]).not.toContain('could not find a repair')
    },
  )

  it('logs an inbound postal message without replying or modifying a local enquiry', async () => {
    setup({ enquiries: [openEnquiry({ customer_phone: PHONE })], jobs: [{...realJob(),source:'hdmi_repair_uk', status:'IN_REPAIR'}] })
    const res = await post(PHONE, 'UPDATE')
    expect(await res.json()).toMatchObject({routed_to:'postal_email_only',sms_sent:false})
    expect(mocks.sendSms).not.toHaveBeenCalled()
    expect(caps.job_events_inserts[0].type).toBe('CUSTOMER_SMS')
    expect(caps.enquiries_updates).toBeUndefined()
  })
  it('routes a formatted enquiry reply instead of treating it as a new customer', async () => {
    setup({ enquiries: [openEnquiry({ customer_phone: '07700 900123' })], jobs: [] })
    const res = await post('+447700900123', 'The glass is cracked on both sides')
    expect((await res.json()).routed_to).toBe('enquiry_quote_pending')
    expect(caps.enquiries_updates.length).toBeGreaterThan(0)
  })

  it.each(['Thank you', 'OK, thanks!', 'Great'])('does not prompt for acceptance of an unpriced enquiry after %s', async message => {
    setup({ enquiries: [openEnquiry({ quote_type: 'personalised', quoted_price: null })] })
    const response = await post(PHONE, message)
    expect(await response.json()).toMatchObject({ routed_to: 'enquiry_quote_pending', sms_sent: false })
    expect(mocks.sendSms).not.toHaveBeenCalled()
    expect(caps.jobs_inserts).toBeUndefined()
    expect(caps.enquiries_updates[0].row.customer_notes[0]).toMatchObject({ message, classification: 'awaiting_priced_quote' })
  })

  it.each([
    { quote_type: 'personalised', quoted_price: null, quote_sent_at: null },
    { quote_type: 'personalized', quoted_price: 150, quote_sent_at: null },
    { quote_type: 'personalised', quoted_price: 0, quote_sent_at: '2026-11-20T10:00:00Z' },
    { quote_type: 'instant', quoted_price: null },
    { quote_type: 'personalised', quoted_price: null, commitment_type: 'remind_later' },
  ])('holds premature acceptance of an outstanding quote (%j)', async fields => {
    setup({ enquiries: [openEnquiry(fields)] })
    expect(await (await post(PHONE, 'yes please')).json()).toMatchObject({ routed_to: 'enquiry_quote_pending', sms_sent: true })
    expect(caps.jobs_inserts).toBeUndefined()
    expect(caps.enquiries_updates.every(update => !update.row.status && !update.row.proceed_with_repair)).toBe(true)
    expect(mocks.sendSms.mock.calls[0][1]).toContain('during our opening hours')
    expect(mocks.sendSms.mock.calls[0][1]).not.toContain('Reply YES')
  })

  it('reinforces the pending quote once when a customer repeatedly chases it', async () => {
    setup({ enquiries: [openEnquiry({ quote_type: 'personalised' })] })
    expect(await (await post(PHONE, 'How long will it take?')).json()).toMatchObject({ routed_to: 'enquiry_quote_pending', sms_sent: true })
    expect(await (await post(PHONE, 'YES')).json()).toMatchObject({ routed_to: 'enquiry_quote_pending', sms_sent: false })
    expect(await (await post(PHONE, 'Please go ahead')).json()).toMatchObject({ routed_to: 'enquiry_quote_pending', sms_sent: false })
    expect(mocks.sendSms).toHaveBeenCalledTimes(1)
    expect(caps.enquiries_updates).toHaveLength(3)
    expect(caps.jobs_inserts).toBeUndefined()
  })

  it('allows acceptance after a personalised price has actually been sent', async () => {
    setup({ enquiries: [openEnquiry({ quote_type: 'personalised', quoted_price: 150, quote_sent_at: '2026-11-20T10:00:00Z' })] })
    expect(await (await post(PHONE, 'yes please')).json()).toMatchObject({ routed_to: 'enquiry_accept' })
    expect(caps.jobs_inserts[0]).toMatchObject({ quoted_price: 150, price_total: 150 })
  })

  it('notifies staff instead of sending a false no-repair SMS when lookup fails', async () => {
    setup({ enquiries: [], jobsError: { message: 'Database temporarily unavailable' } })
    const res = await post('+447700900123', 'UPDATE')
    expect((await res.json()).routed_to).toBe('lookup_error')
    expect(mocks.sendSms).not.toHaveBeenCalled()
    expect(caps.notifications_inserts.some(n => n.title === 'Customer SMS lookup failed')).toBe(true)
  })

  it('does not match another customer with a similar number', async () => {
    setup({ jobs: [{ ...realJob(), customer_phone: '07700 900124' }], enquiries: [] })
    const res = await post('+447700900123', 'UPDATE')
    expect((await res.json()).routed_to).toBe('orphan')
    expect(mocks.sendSms.mock.calls[0][1]).toContain('could not find a repair')
  })

  it.each(['pending', 'rejected'])('captures a new reply on a %s enquiry even when its existing notes are plain text', async status => {
    setup({ enquiries: [openEnquiry({ status, customer_notes: 'Customer originally asked about cracked glass' })], jobs: [] })
    const response = await post(PHONE, 'The glass is cracked on both sides')
    expect(response.status).toBe(200)
    expect((await response.json()).routed_to).toBe('enquiry_quote_pending')
    const notes = caps.enquiries_updates.find(update => update.row.customer_notes)?.row.customer_notes
    expect(notes[0]).toEqual({ type: 'note', message: 'Customer originally asked about cracked glass' })
    expect(notes[1]).toMatchObject({ type: 'customer_sms', message: 'The glass is cracked on both sides' })
  })

  it('links a superseded open enquiry to the job and handles SMS quote approval (staff in conversation → no SMS)', async () => {
    setup({ enquiries: [openEnquiry()], jobs: [realJob()], staffSmsCount: 2 })

    const res = await post(PHONE, 'Please go ahead! Thank you')
    const json = await res.json()

    expect(json.routed_to).toBe('job_quote_approval')
    expect(json.job_ref).toBe('NFD-20261116-002')
    // Enquiry linked to the existing job — no duplicate job created
    expect(caps.jobs_inserts ?? []).toHaveLength(0)
    const enqUpdates = caps.enquiries_updates ?? []
    expect(enqUpdates.some(u => u.row.status === 'converted' && u.row.converted_job_id === 'job-real')).toBe(true)
    // Staff notification titled as a quote approval
    const notifs = caps.notifications_inserts ?? []
    expect(notifs.some(n => n.title?.startsWith('Quote approved:'))).toBe(true)
    // Approval NOTE recorded on the job
    const events = caps.job_events_inserts ?? []
    expect(events.some(e => e.type === 'NOTE' && e.message.includes('Customer approved the quote by SMS'))).toBe(true)
    // Staff already in conversation — no auto-SMS
    expect(mocks.sendSms).not.toHaveBeenCalled()
  })

  it('sends the approval acknowledgement when staff are not in conversation', async () => {
    setup({ enquiries: [openEnquiry()], jobs: [realJob()], staffSmsCount: 0 })

    const res = await post(PHONE, 'Please go ahead! Thank you')
    const json = await res.json()

    expect(json.routed_to).toBe('job_quote_approval')
    expect(mocks.sendSms).toHaveBeenCalledTimes(1)
    const body = mocks.sendSms.mock.calls[0][1]
    expect(body).toContain("Thanks — that's noted")
    expect(body).not.toContain('bring it in')
    const logs = caps.sms_logs_inserts ?? []
    expect(logs.some(l => l.template_key === 'AUTO_QUOTE_APPROVAL_ACK')).toBe(true)
  })

  it('routes status queries to the in-shop job, not the newer duplicate, and acknowledges the approval', async () => {
    const dupJob = {
      id: 'job-dup',
      job_ref: 'NF-00002',
      customer_name: 'Matt',
      customer_phone: PHONE,
      status: 'QUOTE_APPROVED',
      device_make: 'Apple',
      device_model: DEVICE,
      device_in_shop: false,
      issue: 'Screen repair',
      short_token: 'dup123',
      tracking_token: 'dup-token',
      created_at: '2026-11-16T12:00:00Z',
      updated_at: '2026-11-16T12:00:00Z',
      quote_request_id: 'enq-1',
      review_platforms_completed: [],
    }
    const real = { ...realJob(), updated_at: '2026-11-16T11:00:00Z' }
    // jobs list is created_at desc — duplicate is newest
    setup({ enquiries: [], jobs: [dupJob, real], staffSmsCount: 0, approvalNoteCount: 1 })

    const res = await post(PHONE, 'When will it be ready to collect John?')
    const json = await res.json()

    expect(json.job_ref).toBe('NFD-20261116-002')
    expect(mocks.sendSms).toHaveBeenCalledTimes(1)
    const body = mocks.sendSms.mock.calls[0][1]
    expect(body).toContain('thanks for approving the quote')
    expect(body).not.toContain('need your device')
    expect(body).not.toContain('parts in stock')
  })

  it('still auto-converts an enquiry that is newer than the job and for a different device', async () => {
    const enquiry = openEnquiry({
      device_model: 'iPhone 13',
      quote_type: 'instant',
      quoted_price: 100,
      created_at: '2026-11-17T09:00:00Z', // after the job
    })
    setup({ enquiries: [enquiry], jobs: [realJob()], staffSmsCount: 0 })

    const res = await post(PHONE, 'yes please')
    const json = await res.json()

    expect(json.routed_to).toBe('enquiry_accept')
    expect(json.routed_to).not.toMatch(/^job_/)
    expect((caps.jobs_inserts ?? []).length).toBe(1)
  })

  it('never claims parts are in stock when the device is not here', async () => {
    const awaiting = { ...realJob(), status: 'AWAITING_DEVICE', device_in_shop: false }
    setup({ enquiries: [], jobs: [awaiting], staffSmsCount: 0 })

    const res = await post(PHONE, 'can I collect it?')
    await res.json()

    expect(mocks.sendSms).toHaveBeenCalledTimes(1)
    const body = mocks.sendSms.mock.calls[0][1]
    expect(body).toContain('we need your device first')
    expect(body).not.toContain('parts in stock')
  })

  // -------------------------------------------------------------------------
  // Visit confirmations — "I'll come tomorrow morning, is that okay?"
  // -------------------------------------------------------------------------
  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  const ukTodayIdx = () =>
    DAY_NAMES.indexOf(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'long' }).format(new Date()))

  // Weekly hours where every day is open 09:00-16:00 unless overridden
  const weeklyHoursWith = (overrides: Record<number, any>) => {
    const hours: Record<string, any> = {}
    for (const d of DAY_NAMES) hours[d] = { isOpen: true, formatted: '09:00 AM - 4:00 PM', open: '09:00', close: '16:00' }
    for (const [idx, v] of Object.entries(overrides)) hours[DAY_NAMES[Number(idx)]] = v
    return [{ key: 'opening_hours', value: hours }]
  }

  it('confirms a planned visit with the real opening hours for tomorrow', async () => {
    const ready = { ...realJob(), status: 'READY_TO_COLLECT' }
    setup({ jobs: [ready], staffSmsCount: 0, adminSettings: weeklyHoursWith({}) })

    const res = await post(PHONE, "I will come tomorrow morning, if that's okay")
    const json = await res.json()

    expect(json.routed_to).toBe('auto_reply')
    expect(json.auto_reply_type).toBe('AUTO_VISIT_CONFIRM')
    expect(mocks.sendSms).toHaveBeenCalledTimes(1)
    const body = mocks.sendSms.mock.calls[0][1]
    expect(body).toContain("we're open tomorrow 09:00 AM - 4:00 PM")
    expect(body).toContain('no appointment needed')
    expect(body).toContain('ready and waiting for you')
  })

  it('still confirms a visit when staff texted recently (factual reply, always answered)', async () => {
    const ready = { ...realJob(), status: 'READY_TO_COLLECT' }
    setup({ jobs: [ready], staffSmsCount: 3, adminSettings: weeklyHoursWith({}) })

    const res = await post(PHONE, 'I will come tomorrow morning, if that is ok')
    await res.json()

    expect(mocks.sendSms).toHaveBeenCalledTimes(1)
    expect(mocks.sendSms.mock.calls[0][1]).toContain("we're open tomorrow")
  })

  it('says the shop is closed on the day named and gives the next open day', async () => {
    const tomorrowIdx = (ukTodayIdx() + 1) % 7
    const nextIdx = (tomorrowIdx + 1) % 7
    const ready = { ...realJob(), status: 'READY_TO_COLLECT' }
    setup({
      jobs: [ready],
      staffSmsCount: 0,
      adminSettings: weeklyHoursWith({
        [tomorrowIdx]: { isOpen: false, formatted: 'Closed' },
        [nextIdx]: { isOpen: true, formatted: '08:00 AM - 12:00 PM', open: '08:00', close: '12:00' },
      }),
    })

    const res = await post(PHONE, "I'll come in tomorrow if that's ok")
    await res.json()

    const body = mocks.sendSms.mock.calls[0][1]
    expect(body).toContain('closed tomorrow')
    expect(body).toContain(`${DAY_NAMES[nextIdx]} 08:00 AM - 12:00 PM`)
  })

  it('confirms the weekday the customer names', async () => {
    const targetIdx = (ukTodayIdx() + 3) % 7
    const ready = { ...realJob(), status: 'READY_TO_COLLECT' }
    setup({ jobs: [ready], staffSmsCount: 0, adminSettings: weeklyHoursWith({}) })

    const res = await post(PHONE, `is it ok if i come in on ${DAY_NAMES[targetIdx].toLowerCase()}?`)
    await res.json()

    const body = mocks.sendSms.mock.calls[0][1]
    expect(body).toContain(`we're open on ${DAY_NAMES[targetIdx]} 09:00 AM - 4:00 PM`)
  })

  it('does not treat "will the part come tomorrow?" as a visit', async () => {
    const inRepair = { ...realJob(), status: 'IN_REPAIR' }
    setup({ jobs: [inRepair], staffSmsCount: 0, adminSettings: weeklyHoursWith({}) })

    const res = await post(PHONE, 'will the part come tomorrow?')
    await res.json()

    expect(mocks.sendSms).toHaveBeenCalledTimes(1)
    const body = mocks.sendSms.mock.calls[0][1]
    expect(body).not.toContain('appointment needed')
    expect(body).not.toContain("we're open tomorrow")
  })

  it('answers visit confirmations from numbers with no job on file', async () => {
    setup({ jobs: [], enquiries: [], staffSmsCount: 0, adminSettings: weeklyHoursWith({}) })

    const res = await post(PHONE, "I'll pop in tomorrow, is that ok?")
    const json = await res.json()

    expect(json.routed_to).toBe('orphan')
    expect(json.sms_sent).toBe(true)
    const body = mocks.sendSms.mock.calls[0][1]
    expect(body).toContain("we're open tomorrow 09:00 AM - 4:00 PM")
  })
})

describe('pickBestJob', () => {
  it('prefers an active in-shop job over a newer not-in-shop job', () => {
    const dup = { id: 'dup', status: 'QUOTE_APPROVED', device_in_shop: false, created_at: '2026-11-16T12:00:00Z', updated_at: '2026-11-16T12:00:00Z' }
    const real = { id: 'real', status: 'DIAGNOSTIC', device_in_shop: true, created_at: '2026-11-16T10:00:00Z', updated_at: '2026-11-16T11:00:00Z' }
    expect(pickBestJob([dup, real]).id).toBe('real')
  })

  it('returns the newest job when all are completed/collected', () => {
    const older = { id: 'a', status: 'COLLECTED', created_at: '2026-11-10' }
    const newer = { id: 'b', status: 'COMPLETED', created_at: '2026-11-14' }
    expect(pickBestJob([newer, older]).id).toBe('b')
  })
})

describe('linkOpenEnquiriesToJob', () => {
  const makeSb = (state: State, caps: Record<string, any[]>) => makeSupabase(state, caps) as any

  it('links enquiries matching the device model and skips others', async () => {
    const caps: Record<string, any[]> = {}
    const sb = makeSb({
      enquiries: [
        { id: 'enq-1', enquiry_ref: 'ENQ-MATCH', customer_phone: '07957 880541', device_model: 'iPhone 13', enquiry_type: 'repair_quote' },
        { id: 'enq-2', enquiry_ref: 'ENQ-OTHER', customer_phone: PHONE, device_model: 'Galaxy S22', enquiry_type: 'repair_quote' },
      ],
    }, caps)
    const job = { id: 'job-1', job_ref: 'NFD-1', customer_phone: PHONE, device_model: 'iphone 13 ' }

    const refs = await linkOpenEnquiriesToJob(sb, job)
    expect(refs).toEqual(['ENQ-MATCH'])
    const updates = caps.enquiries_updates ?? []
    expect(updates).toHaveLength(1)
    expect(updates[0].row.converted_job_id).toBe('job-1')
    // quote_request_id backfilled on the job
    expect((caps.jobs_updates ?? [])[0]?.row.quote_request_id).toBe('enq-1')
  })

  it('returns [] without throwing when Supabase errors', async () => {
    const caps: Record<string, any[]> = {}
    const sb = makeSb({ enquiriesError: { message: 'boom' } }, caps)
    const job = { id: 'job-1', job_ref: 'NFD-1', customer_phone: PHONE, device_model: 'iPhone 13' }
    await expect(linkOpenEnquiriesToJob(sb, job)).resolves.toEqual([])
  })
})


describe('phoneLookupFilter', () => {
  it.each(['+447700900123', '07700 900123', '447700900123', '00447700900123'])(
    'matches the full UK number with formatting from %s',
    sender => {
      const filter = phoneLookupFilter(sender)
      expect(filter.operator).toBe('match')
      const regex = new RegExp(filter.value)
      for (const value of ['07700 900123', '+44 7700-900123', '0044 (7700) 900123', '44 7700.900123', '07700900123']) {
        expect(regex.test(value), value).toBe(true)
      }
      for (const value of ['07700 900124', '07700 9001234', '107700900123', '07700 ABC 900123', '+1 7700900123']) {
        expect(regex.test(value), value).toBe(false)
      }
    },
  )

  it('retains exact matching for landlines, overseas and non-number strings', () => {
    for (const value of ['01590 123456', '+34 612 345 678', 'ABC07700900123']) {
      expect(phoneLookupFilter(value)).toEqual({ operator: 'eq', value })
    }
  })
})

