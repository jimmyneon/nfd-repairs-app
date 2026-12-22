import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
const m = vi.hoisted(() => ({ from: vi.fn(), sms: vi.fn(), email: vi.fn() }))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: m.from }) }))
vi.mock('@/lib/api-auth', () => ({ requireStaffUser: async () => ({ user: {}, response: null }) }))
vi.mock('@/lib/resilience', () => ({ sendSms: m.sms, isSmsConfigured: () => true }))
vi.mock('@/lib/email', () => ({ sendEmail: m.email }))
import { POST } from '@/app/api/sms/send-custom/route'
const request = () => new NextRequest('https://example.test/api/sms/send-custom', { method: 'POST', body: JSON.stringify({ jobId: 'job', message: 'The HDMI port has been replaced.', sendEmail: false, requestId: '11111111-1111-4111-8111-111111111111' }) })
const record = { id: 'job', source:'hdmi_repair_uk', customer_phone:'07123456789', customer_email:'incorrect-local-address@example.test' }
const inserted = vi.fn()
function mock(booking: any, error: any = null) {
  m.from.mockImplementation(table => {
    if (table === 'jobs') return {select: () => ({eq: () => ({single: async () => ({data: record, error:null})})})}
    if (table === 'hdmi_bookings') return {select: () => ({eq: () => ({maybeSingle: async () => ({data: booking, error:null})})})}
    if (table === 'hdmi_outbox') return {insert: async (data: any) => {inserted(data); return {error}}}
    throw Error('Unexpected local message channel: ' + table)
  })
}
beforeEach(() => {vi.clearAllMocks()})
describe('postal manual messages', () => {
  it('queues the branded email via the booking even when SMS was requested', async () => {
    mock({id:'booking',email:'postal@example.test'})
    const result = await POST(request())
    expect(await result.json()).toMatchObject({success:true,queued:true,smsDeliveryStatus:'SKIPPED',emailDeliveryStatus:'PENDING'})
    expect(inserted).toHaveBeenCalledWith({booking_id:'booking',kind:'update',key:'staff-message:booking:11111111-1111-4111-8111-111111111111',payload:{label:'The HDMI port has been replaced.'}})
    expect(m.sms).not.toHaveBeenCalled(); expect(m.email).not.toHaveBeenCalled()
  })
  it('fails closed when the postal booking is missing', async () => {
    mock(null)
    expect((await POST(request())).status).toBe(409)
    expect(inserted).not.toHaveBeenCalled(); expect(m.sms).not.toHaveBeenCalled(); expect(m.email).not.toHaveBeenCalled()
  })
  it('does not fall back when the postal outbox fails', async () => {
    mock({id:'booking',email:'postal@example.test'},{code:'ERROR'})
    expect((await POST(request())).status).toBe(503)
    expect(m.sms).not.toHaveBeenCalled(); expect(m.email).not.toHaveBeenCalled()
  })
})
