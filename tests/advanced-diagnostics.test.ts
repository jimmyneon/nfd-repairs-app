import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { diagnosticReview, formatDiagnosticDate, isActiveDiagnostic } from '@/lib/advanced-diagnostics'
import { buildRepairListAlerts, alertDismissalId, isAlertDismissalId } from '@/lib/repair-list-alerts'

const jobId = '11111111-1111-4111-8111-111111111111'
const entryId = '22222222-2222-4222-8222-222222222222'
const nextId = '33333333-3333-4333-8333-333333333333'
const started = '2026-12-01T10:00:00Z'
const token = 'customer-tracking-token'
let db: PGlite
const sql = (query: string, args: any[] = []) => db.query<any>(query, args)
async function save(id = entryId, stage = 'component_testing', time = started) {
  return (await sql('select public.save_advanced_diagnostic_update($1,$2,$3,$4,$5,$6) as result', [jobId,time,stage,'Checked the power circuitry.','staff@example.test',id])).rows[0].result
}
async function stop(t = token, time = started) {
  return (await sql('select public.request_diagnostic_stop($1,$2) as result', [t,time])).rows[0].result
}
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema nfdr_private;
    create table public.jobs(id uuid primary key, status text not null, status_changed_at timestamptz, tracking_visit_started_at timestamptz, tracking_token text unique, repair_agreed_at timestamptz, price_total numeric, device_in_shop boolean);
    create table public.job_events(job_id uuid,type text,message text);
    create table public.job_work_entries(id uuid primary key, job_id uuid references jobs, category text, body text, author_email text, created_at timestamptz, updated_at timestamptz, published_at timestamptz);
    create table public.notifications(type text,title text,body text,job_id uuid,link text);
    grant insert on notifications to service_role;
    grant select, update on jobs to service_role;
    grant select, insert on job_work_entries,job_events to service_role;
  `)
  await db.exec(readFileSync('supabase/migrations/20261222141000_advanced_diagnostics.sql','utf8'))
})
beforeEach(async () => {
  await db.exec('reset role; truncate notifications,job_events,job_work_entries,jobs cascade;')
  await sql('insert into jobs(id,status,status_changed_at,tracking_token,price_total,device_in_shop) values($1,$2,$3,$4,40,true)',[jobId,'DIAGNOSTIC',started,token])
})
afterAll(async () => db?.close())

describe('advanced diagnostics lifecycle', () => {
  it('publishes only the explicit note and records the stage atomically without changing status or price', async () => {
    await sql("insert into job_work_entries(id,job_id,category,body,author_email) values($1,$2,'note','private','staff')",[nextId,jobId])
    expect(await save()).toBe('ok')
    expect(await save()).toBe('ok') // retry must not duplicate
    const job = (await sql('select * from jobs')).rows[0]
    expect(job).toMatchObject({ status: 'DIAGNOSTIC', price_total: '40', device_in_shop: true, advanced_diagnostic_stage: 'component_testing' })
    expect(new Date(job.advanced_diagnostic_started_at).toISOString()).toBe(new Date(started).toISOString())
    const publicEntries = (await sql('select body from job_work_entries where published_at is not null')).rows
    expect(publicEntries).toEqual([{ body: 'Checked the power circuitry.' }])
    expect((await sql('select * from job_events')).rows).toHaveLength(1)
  })
  it('can extend the review deadline only to a later date and keeps the diagnostic start', async () => {
    expect(await save()).toBe('ok')
    const args=[jobId,started,'viability_review','Further investigation agreed.','staff@example.test',nextId]
    expect((await sql('select public.save_advanced_diagnostic_update($1,$2,$3,$4,$5,$6,$7) as result',[...args,'2026-12-15'])).rows[0].result).toBe('invalid_review')
    const later = new Date(Date.now()+75*86400000).toISOString().slice(0,10)
    expect((await sql('select public.save_advanced_diagnostic_update($1,$2,$3,$4,$5,$6,$7) as result',[...args,later])).rows[0].result).toBe('ok')
    const row=(await sql('select * from jobs')).rows[0]
    expect(new Date(row.advanced_diagnostic_started_at).toISOString()).toBe(new Date(started).toISOString())
    expect(new Date(row.advanced_diagnostic_review_by).toISOString().slice(0,10)).toBe(later)
  })
  it('rejects invalid stages and stale screens without creating history', async () => {
    expect(await save(entryId,'invented')).toBe('invalid')
    expect(await save(entryId,'component_testing','2026-11-01')).toBe('unavailable')
    expect((await sql('select * from job_work_entries')).rows).toHaveLength(0)
  })
  it('accepts one stop request even in ordinary diagnostics and never cancels the job', async () => {
    expect(await stop()).toBe('ok')
    expect(await stop()).toBe('ok')
    const job = (await sql('select * from jobs')).rows[0]
    expect(job.diagnostic_stop_requested_at).toBeTruthy()
    expect(job).toMatchObject({status:'DIAGNOSTIC',price_total:'40',device_in_shop:true})
    expect((await sql('select * from job_events')).rows).toHaveLength(1)
    expect((await sql('select * from notifications')).rows).toHaveLength(1)
    expect(await save()).toBe('stop_pending')
    expect((await sql('select public.resolve_diagnostic_stop($1,$2) as result',[jobId,'2026-11-01'])).rows[0].result).toBe('unavailable')
    expect((await sql('select public.resolve_diagnostic_stop($1,$2) as result',[jobId,job.diagnostic_stop_requested_at])).rows[0].result).toBe('ok')
    expect(await save()).toBe('ok')
  })
  it.each(['RECEIVED','IN_REPAIR','READY_TO_COLLECT','COLLECTED','CANCELLED','PARTS_ORDERED'])('rejects stop and publication outside diagnosis (%s)',async status => {
    await sql('update jobs set status=$1',[status])
    expect(await stop()).toBe('unavailable')
    expect(await save()).toBe('unavailable')
  })
  it('rejects wrong tokens, stale diagnostic episodes and already-agreed repairs',async () => {
    expect(await stop('short')).toBe('invalid')
    expect(await stop('unknown-long-token')).toBe('not_found')
    expect(await stop(token,'2026-11-01')).toBe('unavailable')
    await sql('update jobs set repair_agreed_at=now()')
    expect(await stop()).toBe('unavailable')
    expect(await save()).toBe('unavailable')
  })
  it('preserves the review clock across parts holds and starts a new workshop visit clean',async () => {
    expect(await save()).toBe('ok')
    await sql("update jobs set status='PARTS_ORDERED'")
    await sql("update jobs set status='DIAGNOSTIC',status_changed_at='2026-12-08'")
    expect(await save(nextId,'further_investigation','2026-12-08')).toBe('ok')
    let row = (await sql('select * from jobs')).rows[0]
    expect(new Date(row.advanced_diagnostic_started_at).toISOString()).toBe(new Date(started).toISOString())
    await sql("update jobs set status='COLLECTED'")
    await sql("update jobs set status='DIAGNOSTIC', tracking_visit_started_at='2026-12-20', status_changed_at='2026-12-20'")
    row = (await sql('select * from jobs')).rows[0]
    expect(row.advanced_diagnostic_started_at).toBeNull()
    expect(row.advanced_diagnostic_stage).toBeNull()
    expect((await sql('select * from job_work_entries')).rows).toHaveLength(2)
  })
  it.each(['anon','authenticated'])('does not expose privileged RPCs to %s',async role => {
    await db.exec('set role '+role)
    await expect(stop()).rejects.toThrow(/permission denied/)
    await expect(save()).rejects.toThrow(/permission denied/)
    await db.exec('reset role')
  })
  it('allows the server role to publish and request discontinuation',async () => {
    await db.exec('set role service_role')
    expect(await save()).toBe('ok')
    expect(await stop()).toBe('ok')
    await db.exec('reset role')
  })
})

describe('21–28 day review and customer gating', () => {
  const job = {status:'DIAGNOSTIC',advanced_diagnostic_started_at:started}
  it('uses UK calendar dates and escalates on day 21 and 28', () => {
    expect(diagnosticReview(job,Date.parse('2026-12-21T23:59Z'))?.state).toBe('in_progress')
    const review = diagnosticReview(job,Date.parse('2026-12-22T00:00Z'))!
    expect(review.state).toBe('review_due')
    expect(formatDiagnosticDate(review.earliest)).toBe('22 Dec 2026')
    expect(formatDiagnosticDate(review.latest)).toBe('29 Dec 2026')
    expect(diagnosticReview(job,Date.parse('2026-12-29'))?.state).toBe('decision_due')
    expect(diagnosticReview({...job,status:'IN_REPAIR'})).toBeNull()
  })
  it('uses the agreed extension date without a stale overdue warning',()=>{
    const review=diagnosticReview({...job,advanced_diagnostic_review_by:'2027-01-10'},Date.parse('2026-12-29'))!
    expect(review.extended).toBe(true)
    expect(review.state).toBe('in_progress')
    expect(formatDiagnosticDate(review.latest)).toBe('10 Jan 2027')
    expect(diagnosticReview({...job,advanced_diagnostic_review_by:'2027-01-10'},Date.parse('2027-01-10'))?.state).toBe('decision_due')
  })
  it('does not allow requests in repair or after the customer approves',()=>{
    expect(isActiveDiagnostic(job)).toBe(true)
    expect(isActiveDiagnostic({...job,repair_agreed_at:started})).toBe(false)
    expect(isActiveDiagnostic({...job,status:'IN_REPAIR'})).toBe(false)
  })
  it('adds dashboard alerts at day 21 and a new revision at day 28, prioritising pending requests',()=>{
    const full = {...job,id:jobId,job_ref:'REF',customer_name:'Customer',device_make:'MSI',device_model:'Claw'} as any
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-22'))
      const get = (patch={})=>buildRepairListAlerts({jobs:[{...full,...patch}],enquiries:[],reminder:null})
      const review = get()[0]
      expect(review.title).toMatch(/review due/)
      expect(isAlertDismissalId(alertDismissalId(review))).toBe(true)
      vi.setSystemTime(new Date('2026-12-29'))
      expect(get()[0].title).toMatch(/decision due/)
      expect(alertDismissalId(get()[0])).not.toBe(alertDismissalId(review))
      expect(get({diagnostic_stop_requested_at:'2026-12-23'})).toHaveLength(1)
      expect(get({diagnostic_stop_requested_at:'2026-12-23'})[0].id).toBe('diagnostic-stop:'+jobId)
    } finally {vi.useRealTimers()}
  })
})
