import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
const mocks = vi.hoisted(() => ({ from: vi.fn(), transport: vi.fn(), rpc: vi.fn() }))
vi.mock('@/lib/api-auth', () => ({ requireCronSecret: () => null }))
vi.mock('@/lib/resilience', async original => ({
  ...(await original<any>()), createServiceClient: () => ({ from: mocks.from, rpc: mocks.rpc }),
  sendSms: mocks.transport, sendViaMacroDroid: mocks.transport,
}))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: mocks.from, rpc: mocks.rpc }) }))
import { isWithinUKSendingHours } from '@/lib/resilience'
import { FALLBACK_HOURS, hoursStatus, parseSpecialDates } from '@/lib/opening-hours'
import { GET as drain } from '@/app/api/sms/send-all/route'
import { POST as queued } from '@/app/api/sms/send/route'
import { GET as reminders } from '@/app/api/jobs/send-collection-reminders/route'
import { GET as reviews, POST as review } from '@/app/api/jobs/send-collection-sms/route'
import { GET as intake } from '@/app/api/jobs/send-intake-reminders/route'
import { GET as planned } from '@/app/api/enquiries/send-plan-reminders/route'
import { GET as quoteFollowup } from '@/app/api/enquiries/send-quote-followups/route'
import { GET as awaiting } from '@/app/api/jobs/send-awaiting-device-followups/route'
import { GET as parts } from '@/app/api/jobs/auto-parts-ordered/route'

const christmas = parseSpecialDates([
  { start: '2026-12-24', closed: false, open: '10:00', close: '15:00' },
  { start: '2026-12-25', end: '2026-12-26', closed: true },
  { start: '2027-01-01', closed: true },
], '2026-01-01')
beforeEach(() => { vi.useFakeTimers(); mocks.rpc.mockReset().mockImplementation(async (name: string) => {
  expect(name).toBe('automatic_sms_allowed')
  return { data: hoursStatus(FALLBACK_HOURS, christmas, new Date()).isOpen, error: null }
}); vi.stubEnv('CRON_SECRET','test-cron'); vi.stubEnv('MACRODROID_WEBHOOK_URL','https://example.test/sms'); mocks.from.mockReset(); mocks.from.mockImplementation(() => { throw Error('Must not touch the queue outside hours') }); mocks.transport.mockReset() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })
describe('automatic customer SMS window', () => {
  it('rechecks a queued single send after the database lookup crosses closing time', async () => {
    vi.setSystemTime(new Date('2026-11-30T16:59:59Z'))
    mocks.from.mockImplementation(() => {
      const query:any={select:()=>query,eq:()=>query,single:async()=>{
        vi.setSystemTime(new Date('2026-11-30T17:00:00Z'))
        return {data:{id:'one',body_rendered:'A reminder',jobs:{customer_phone:'07123456789'}},error:null}
      }}
      return query
    })
    const response=await queued(new NextRequest('https://example.test/api',{method:'POST',body:JSON.stringify({sms_log_id:'one'})}))
    expect((await response.json()).skipped).toBe(true)
    expect(mocks.transport).not.toHaveBeenCalled()
  })
  it('stops a queue batch at closing time and retains the remaining message for the next window', async () => {
    vi.setSystemTime(new Date('2026-11-30T16:59:59Z'))
    const rows = ['one','two'].map(id => ({ id, status:'PENDING', retry_count:0, created_at:'2026-11-29T10:00:00Z', body_rendered:'A reminder', jobs:{customer_phone:'07123456789'} }))
    mocks.transport.mockResolvedValue({ok:true})
    mocks.from.mockImplementation(() => {
      let status='PENDING', update:any, id:string
      const query:any={ select:()=>query, eq:(key:string,value:string)=>{if(key==='status')status=value;if(key==='id')id=value;return query},lt:()=>query,order:()=>query,limit:()=>query,
        update:(value:any)=>{update=value;return query}, then:(resolve:any)=>{
          if(update)Object.assign(rows.find(r=>r.id===id)!,update)
          return Promise.resolve({data:update?null:rows.filter(r=>r.status===status),error:null}).then(resolve)
        } }
      return query
    })
    const response = drain(new NextRequest('https://example.test/api',{headers:{Authorization:'Bearer test-cron'}}))
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.transport).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(3000)
    expect((await (await response).json()).sent).toBe(1)
    expect(rows[0].status).toBe('SENT');expect(rows[1].status).toBe('PENDING')
  })
  it.each([
    ['2026-11-29T08:00:00Z',false], ['2026-11-29T12:00:00Z',false], ['2026-11-29T19:59:59Z',false],
    ['2026-11-30T07:59:59Z',false], ['2026-11-30T08:00:00Z',true], ['2026-11-30T19:59:59Z',true], ['2026-11-30T20:00:00Z',false],
    ['2026-11-28T10:00:00Z',true], ['2026-12-01T10:00:00Z',true],
    ['2026-06-29T06:59:59Z',false], ['2026-06-29T07:00:00Z',true], ['2026-06-29T19:00:00Z',false],
    ['2026-03-29T10:00:00Z',false], ['2026-10-25T10:00:00Z',false], ['2026-06-28T23:01:00Z',false],
  ])('handles Sunday, UK midnight, GMT/BST and boundaries at %s', (date, allowed) => {
    expect(isWithinUKSendingHours(new Date(date))).toBe(allowed)
  })
  it('rejects invalid dates', () => expect(isWithinUKSendingHours(new Date('invalid'))).toBe(false))
  it.each([
    ['queue drain',drain,'GET'], ['one queued message',queued,'POST'], ['collection reminders',reminders,'GET'],
    ['scheduled reviews',reviews,'GET'], ['direct review send',review,'POST'], ['intake reminders',intake,'GET'],
    ['planned repair reminders',planned,'GET'], ['quote followups',quoteFollowup,'GET'], ['device followups',awaiting,'GET'], ['parts reminders',parts,'GET'],
  ] as const)('defers %s during shop closure without claiming or completing anything', async (_name, handler, method) => {
    for (const time of ['2026-11-29T12:00:00Z','2026-12-22T10:00:00Z','2026-12-24T15:00:00Z','2026-12-25T10:00:00Z','2026-12-26T10:00:00Z','2027-01-01T10:00:00Z']) {
    vi.setSystemTime(new Date(time))
    const request = new NextRequest('https://example.test/api?skip_hours_check=true', { method, headers: { Authorization: 'Bearer test-cron' }, ...(method === 'POST' ? { body: JSON.stringify({jobId:'test-job',manual:true}) } : {}) })
    const result = await handler(request)
    expect(result.status).toBe(200)
    expect((await result.json()).skipped).toBe(true)
    expect(mocks.from).not.toHaveBeenCalled(); expect(mocks.transport).not.toHaveBeenCalled()
    }
  })
})
