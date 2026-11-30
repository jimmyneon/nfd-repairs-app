import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { generateEmbeddedJobEmail } from '@/lib/email-templates-embedded'
import { renderSmsTemplate } from '@/lib/sms-template'

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(), sendEmail: vi.fn(), invoiceEmail: vi.fn(), triggerSms: vi.fn(),
}))
vi.mock('@/lib/api-auth', () => ({ requireStaffOrCron: async () => null }))
vi.mock('@/lib/email', () => ({ sendEmail: mocks.sendEmail }))
vi.mock('@/lib/invoice-email', () => ({ repairInvoiceEmail: mocks.invoiceEmail }))
vi.mock('@/lib/resilience', () => ({
  createServiceClient: mocks.createClient,
  supabaseRetry: (operation: () => unknown) => operation(),
  fetchWithTimeout: mocks.triggerSms,
}))

import { POST as queueSms } from '@/app/api/jobs/queue-status-sms/route'
import { POST as emailStatus } from '@/app/api/email/send/route'

// Same collection copy as the live template, without price placeholders.
const collectionTemplate = 'Hi {first_name}! 👋\n\nGreat news — your {device_summary} is all repaired and ready to collect ✅\n\n📍 Directions & opening times:\n{google_maps_link}\n\nNFD Repairs'

describe('collection price notifications', () => {
  let job: any
  let template: string
  let queuedSms: any[]

  beforeEach(() => {
    vi.clearAllMocks()
    job = {
      id: 'job', job_ref: 'TEST-001', customer_name: 'Test Customer',
      customer_phone: '07123456789', customer_email: 'customer@example.test',
      device_make: 'Apple', device_model: 'iPhone 13', issue: 'Screen replacement',
      price_total: 100, payment_received: false, deposit_received: false,
      deposit_required: false, deposit_amount: 20, device_in_shop: true,
      status: 'READY_TO_COLLECT', tracking_token: 'test-token', created_at: '2026-11-30',
    }
    template = collectionTemplate
    queuedSms = []
    mocks.triggerSms.mockResolvedValue({ ok: true, status: 200 })
    mocks.sendEmail.mockResolvedValue({ success: true, data: { id: 'email' } })
    mocks.invoiceEmail.mockImplementation(async (_db, _job, email) => ({ template: email, attachments: [] }))
    mocks.createClient.mockReturnValue({ from: (table: string) => {
      const data = () => table === 'jobs' ? job
        : table === 'notification_config' ? { send_sms: true, send_email: true, is_active: true }
        : table === 'sms_templates' ? { body: template }
        : table === 'sms_logs' ? { id: 'sms' }
        : table === 'email_logs' ? { id: 'email-log' } : null
      const query: any = {
        select: () => query, eq: () => query, update: () => query,
        single: async () => ({ data: data(), error: null }),
        maybeSingle: async () => ({ data: data(), error: null }),
        insert: (values: any) => { if (table === 'sms_logs') queuedSms.push(values); return query },
        then: (resolve: any) => Promise.resolve({ data: data(), error: null }).then(resolve),
      }
      return query
    } })
  })
  afterEach(() => vi.unstubAllGlobals())

  const sendSms = (sendPriceInSms = true, status = 'READY_TO_COLLECT') => queueSms(new NextRequest('https://example.test/api/jobs/queue-status-sms', {
    method: 'POST', body: JSON.stringify({ jobId: job.id, status, sendPriceInSms }),
  }))
  const sendEmail = (sendPriceInSms = true) => emailStatus(new NextRequest('https://example.test/api/email/send', {
    method: 'POST', body: JSON.stringify({ jobId: job.id, type: 'STATUS_UPDATE', sendPriceInSms }),
  }))

  it('includes the selected price even with the live template that has no price placeholder', async () => {
    expect((await sendSms()).status).toBe(200)
    const text = queuedSms[0].body_rendered
    expect(text).toContain('Repair total: £100.00.')
    expect(text).toContain('your Apple iPhone 13 is all repaired and ready to collect')
    expect(text).toContain('Directions & opening times:')
    expect(text).toContain("If you've already collected your device")
    expect(mocks.triggerSms).toHaveBeenCalledTimes(1)
    expect(JSON.parse(mocks.triggerSms.mock.calls[0][1].body)).toEqual({ sms_log_id: 'sms' })
  })

  it.each(['{price_total}', '{{price_total}}'])('keeps custom price templates without duplicating the amount: %s', async placeholder => {
    template += `\n\nTotal: £${placeholder}.\nDeposit paid: £{deposit_paid}.\nBalance to pay: £{balance_remaining}.`
    job.deposit_received = true
    await sendSms()
    const text = queuedSms[0].body_rendered
    expect(text.match(/£100\.00/g)).toHaveLength(1)
    expect(text).toContain('Deposit paid: £20.00.')
    expect(text).toContain('Balance to pay: £80.00.')
    expect(text).not.toMatch(/\{[a-z_]+\}/)
  })

  it.each([0, '0', null, undefined, '', -1, 'invalid', Infinity])('never includes a zero, missing or invalid price (%s) in SMS or email', async price => {
    job.price_total = price
    job.deposit_received = true
    template += '\n\nRepair total: £{price_total}.\nDeposit paid: £{deposit_paid}.\nBalance to pay: £{balance_remaining}.'
    expect((await sendSms()).status).toBe(200)
    expect((await sendEmail()).status).toBe(200)
    const text = queuedSms[0].body_rendered
    expect(text).not.toMatch(/£|Repair total:|Deposit paid:|Balance to pay:|NaN|Infinity/)
    expect(text).toContain('ready to collect')
    for (const body of mocks.sendEmail.mock.calls[0].slice(2, 4)) {
      expect(body).not.toMatch(/£|Total Price|NaN|Infinity/)
    }
    expect(mocks.invoiceEmail).not.toHaveBeenCalled()
  })

  it('hides total, deposit and balance when price is unticked and skips the invoice', async () => {
    template += '\n\nTotal: £{{price_total}}.\nDeposit paid: £{deposit_paid}.\nBalance to pay: £{balance_remaining}.'
    job.deposit_received = true
    await sendSms(false)
    await sendEmail(false)
    expect(queuedSms[0].body_rendered).not.toMatch(/£|Total:|Deposit paid:|Balance to pay:/)
    expect(mocks.sendEmail.mock.calls[0][2]).not.toContain('Total Price')
    expect(mocks.invoiceEmail).not.toHaveBeenCalled()
  })

  it('preserves the fully paid SMS guard including deposit and balance lines', async () => {
    job.payment_received = true
    job.deposit_received = true
    template += '\n\nTotal: £{price_total}.\nDeposit paid: £{deposit_paid}.\nBalance to pay: £{balance_remaining}.'
    await sendSms()
    expect(queuedSms[0].body_rendered).not.toContain('£')
    expect(queuedSms[0].body_rendered).toContain('ready to collect')
  })

  it('still includes the positive price and invoice in email when selected', async () => {
    await sendEmail()
    expect(mocks.sendEmail.mock.calls[0][2]).toContain('£100.00')
    expect(mocks.sendEmail.mock.calls[0][3]).toContain('Total Price: £100.00')
    expect(mocks.invoiceEmail).toHaveBeenCalledTimes(1)
  })

  it('formats a price stored as a numeric string correctly in both channels', async () => {
    job.price_total = '89.5'
    await sendSms()
    await sendEmail()
    expect(queuedSms[0].body_rendered).toContain('£89.50')
    expect(mocks.sendEmail.mock.calls[0][3]).toContain('£89.50')
  })

  it('does not add collection price copy to other status messages', async () => {
    template = 'Your {device_summary} is being repaired.'
    await sendSms(true, 'IN_REPAIR')
    expect(queuedSms[0].body_rendered).toBe('Your Apple iPhone 13 is being repaired.')
  })

  it('also suppresses zero prices directly in the email renderer', () => {
    job.price_total = 0
    const email = generateEmbeddedJobEmail({ job, trackingUrl: 'https://example.test/track', includePrice: true }, 'STATUS_UPDATE')
    expect(email.html).not.toContain('£0.00')
    expect(email.text).not.toContain('Total Price:')
  })

  it('keeps the template correction safe with the existing production renderer', () => {
    const corrected = collectionTemplate.replace('\n\n📍 Directions', '\n\nRepair total: £{price_total}.\n\n📍 Directions')
    const render = (price: string) => renderSmsTemplate(corrected, {
      first_name: 'Test', device_summary: 'iPhone', google_maps_link: 'https://example.test/maps', price_total: price,
    })
    expect(render('100')).toContain('Repair total: £100.')
    expect(render('')).not.toMatch(/£|Repair total:/)
    expect(render('')).toContain('ready to collect')
  })
})
