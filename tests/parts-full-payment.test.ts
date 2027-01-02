import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
const mocks = vi.hoisted(() => ({ createClient: vi.fn(), constructEvent: vi.fn(), sendSms: vi.fn(), smsEnabled: vi.fn(), notify: vi.fn() }))
vi.mock('@/lib/staff-payment-notification', () => ({ sendStaffPaymentNotification: mocks.notify }))
vi.mock('@/lib/resilience', () => ({ createServiceClient: mocks.createClient, sendSms: mocks.sendSms, isSmsConfigured: mocks.smsEnabled }))
vi.mock('@/lib/stripe', () => ({ getStripe: () => ({ webhooks: { constructEvent: mocks.constructEvent } }) }))
import { POST } from '@/app/api/webhooks/stripe/route'

describe('full repair payment satisfies parts deposit', () => {
  let event: any
  let updates: any[]
  let paidAmount: number
  let job: any
  let redelivery: boolean
  let updateError: any
  let convertedJob: string | null
  let receipts: any[]
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'test-secret')
    updates = []
    receipts = []
    convertedJob = null
    paidAmount = 10000
    job = {status: "AWAITING_DEPOSIT", requires_parts_order: true, price_total:100, deposit_required:true, customer_name:'Test', customer_phone:'07000000000', tracking_token:'test-token', short_token:'short123'}
    redelivery = false
    updateError = null
    mocks.smsEnabled.mockReturnValue(false)
    mocks.notify.mockResolvedValue(undefined)
    event = { type: 'checkout.session.completed', data: { object: { id: 'test-session', payment_status: 'paid', amount_total: 10000, metadata: { kind: 'job_payment', job_id: 'test-job' } } } }
    mocks.constructEvent.mockImplementation(() => event)
    mocks.createClient.mockReturnValue({ from: (table: string) => {
      let isUpdate = false
      const query: any = {
        select: () => query, eq: () => query, or: () => query, is: () => query,
        upsert: (values: any) => { if (!receipts.some(r => r.id === values.id)) receipts.push(values); return query },
        update: (values: any) => { isUpdate = true; updates.push({table, values}); return query },
        insert: () => query,
        single: async () => ({ data: table === 'enquiries' ? {converted_job_id: convertedJob} : job, error:null }),
        maybeSingle: async () => ({data:table === 'payments' ? {id:'test-payment',status:'paid',kind:event.data.object.metadata.kind,job_id:event.data.object.metadata.job_id || null,enquiry_ref:event.data.object.metadata.enquiry_ref || null,amount_pence:paidAmount} : table === 'sms_templates' ? {body:'Payment received. Track: {tracking_link}'} : table === 'enquiries' && convertedJob ? {enquiry_ref:'ENQ-TEST'} : table === 'jobs' ? job : null}),
        then: (resolve: any) => Promise.resolve({ data: table === 'payments' ? isUpdate ? redelivery ? [] : [{id:'test-payment',kind:event.data.object.metadata.kind,job_id:event.data.object.metadata.job_id || null,enquiry_ref:event.data.object.metadata.enquiry_ref || null,amount_pence:paidAmount}] : [{amount_pence:paidAmount,kind:event.data.object.metadata.kind}] : null, error:table === 'jobs' && isUpdate ? updateError : null }).then(resolve),
      }
      return query
    } })
  })
  afterEach(() => vi.unstubAllEnvs())
  const send = () => POST(new NextRequest('https://example.test/api/webhooks/stripe', {method:'POST',headers:{'stripe-signature':'test'},body:'test-event'}))
  it('marks full payment and deposit satisfied after settled payment', async () => {
    expect((await send()).status).toBe(200)
    expect(updates.find(update => update.table === 'jobs').values).toMatchObject({payment_received:true,deposit_received:true})
  })
  it('does not fulfil an unpaid completed checkout', async () => {
    event.data.object.payment_status = 'unpaid'
    await send()
    expect(updates).toEqual([])
    expect(mocks.notify).not.toHaveBeenCalled()
  })
  it('fulfils delayed payment when Stripe confirms success', async () => {
    event.type = 'checkout.session.async_payment_succeeded'
    await send()
    expect(updates.find(update => update.table === 'jobs').values.deposit_received).toBe(true)
  })
  it('does not mark a partial payment as fully paid', async () => {
    paidAmount = 2000
    await send()
    expect(updates.some(update => update.table === 'jobs')).toBe(false)
  })
  it('marks a cash deposit plus online balance fully paid', async () => {
    job.deposit_received = true
    job.deposit_amount = 20
    paidAmount = 8000
    await send()
    expect(updates.find(update => update.table === 'jobs').values.payment_received).toBe(true)
  })
  it('reconciles a paid redelivery after an earlier job update failed', async () => {
    updateError = {message:'Test write failed'}
    expect((await send()).status).toBe(500)
    redelivery = true
    updateError = null
    expect((await send()).status).toBe(200)
    expect(updates.some(update => update.table === 'jobs' && update.values.payment_received)).toBe(true)
  })
  it('retries a failed staff alert on an already-paid webhook redelivery', async () => {
    mocks.notify.mockRejectedValueOnce(new Error('Alert service unavailable'))
    expect((await send()).status).toBe(500)
    redelivery = true
    expect((await send()).status).toBe(200)
    expect(mocks.notify).toHaveBeenCalledTimes(2)
    expect(mocks.notify.mock.calls[1][2]).toBe('test-payment')
  })
  it('links a deposit from a converted enquiry and schedules the parts workflow', async () => {
    convertedJob = 'test-job'
    event.data.object.metadata = { kind: 'enquiry_deposit', enquiry_ref: 'ENQ-TEST' }
    paidAmount = 2000
    expect((await send()).status).toBe(200)
    expect(updates.some(u => u.table === 'payments' && u.values.job_id === 'test-job')).toBe(true)
    expect(updates.some(u => u.table === 'enquiries' && u.values.deposit_received)).toBe(true)
    expect(updates.some(u => u.table === 'jobs' && u.values.deposit_received)).toBe(true)
    expect(updates.some(u => u.table === 'jobs' && u.values.parts_ordered_at)).toBe(true)
    expect(receipts).toHaveLength(1)
    expect(mocks.notify.mock.calls[0][1]).toMatchObject({jobId:'test-job',deepLink:expect.stringContaining('/app/jobs/test-job')})
    redelivery = true
    expect((await send()).status).toBe(200)
    expect(receipts).toHaveLength(1)
  })
  it('leaves an unconverted enquiry deposit on the enquiry', async () => {
    event.data.object.metadata = { kind: 'enquiry_deposit', enquiry_ref: 'ENQ-TEST' }
    paidAmount = 2000
    expect((await send()).status).toBe(200)
    expect(updates.some(u => u.table === 'enquiries' && u.values.deposit_received)).toBe(true)
    expect(updates.some(u => u.table === 'jobs')).toBe(false)
    expect(receipts).toHaveLength(0)
  })
  it('does not schedule parts for a job already in repair', async () => {
    job.status = 'IN_REPAIR'
    event.data.object.metadata.kind = 'job_deposit'
    paidAmount = 2000
    expect((await send()).status).toBe(200)
    expect(updates.some(u => u.table === 'jobs' && u.values.parts_ordered_at)).toBe(false)
  })
  it('fills the tracking URL in a deposit receipt', async () => {
    mocks.smsEnabled.mockReturnValue(true)
    event.data.object.metadata.kind = 'job_deposit'
    paidAmount = 2000
    await send()
    expect(receipts[0].body_rendered).toContain('https://nfdr.uk/t/short123')
    expect(receipts[0].body_rendered).not.toContain('{tracking_link}')
    expect(receipts[0]).toMatchObject({id:'test-payment',job_id:'test-job',status:'PENDING'})
  })
})
