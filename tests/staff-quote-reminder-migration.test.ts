import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
let db: PGlite
const id = '11111111-1111-4111-8111-111111111111'
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create table public.notifications(id uuid primary key,is_read boolean default false);
    create table public.enquiries(id uuid primary key,enquiry_type text default 'repair_quote',status text default 'pending',
      staff_handled_at timestamptz,staff_review_requested_at timestamptz,customer_activity_at timestamptz,
      quoted_price numeric,proceed_with_repair boolean,repair_reserved boolean,part_reserved boolean,
      converted_to_job boolean,converted_job_id uuid,quote_sent_at timestamptz,responded_at timestamptz,
      customer_notes text,hesitation_reason text,customer_budget numeric,dropoff_preference text,dropoff_date date,dropoff_note text,
      commitment_type text,planned_repair_date date,reminder_requested boolean,quote_followup_reply_at timestamptz,staff_notes text,updated_at timestamptz default now());`)
  await db.exec(readFileSync('supabase/migrations/20261130093000_enquiry_staff_handling.sql','utf8'))
  await db.exec(readFileSync('supabase/migrations/20261130154003_staff_quote_action_reminders.sql','utf8'))
})
beforeEach(async () => { await db.exec('delete from enquiries; delete from notifications;'); await db.query("insert into enquiries(id,status) values ($1,'approved')", [id]) })
afterAll(async () => db?.close())
const queue = async () => (await db.query<any>('select * from nfdr_private.staff_quote_reminders')).rows
const claim = async (repeat = true) => (await db.query<any>('select * from public.claim_staff_quote_reminders($1)', [repeat])).rows
const finish = async (token: string, outcome = 'sent') => db.query('select public.finish_staff_quote_reminders($1,$2,$3)',[token,[id],outcome])
describe('durable reminder state in PostgreSQL', () => {
  it('queues accepted requests immediately and leases them only once', async () => {
    expect((await queue())[0].kind).toBe('accepted')
    const first = await claim(); expect(first).toHaveLength(1); expect(await claim()).toHaveLength(0)
  })
  it('repeats accepted quotes after ten minutes, and other quotes hourly', async () => {
    let claimed = await claim(); await finish(claimed[0].claim_token)
    expect((await db.query<any>('select extract(epoch from due_at-last_sent_at) as delay from nfdr_private.staff_quote_reminders')).rows[0].delay).toBeCloseTo(600,0)
    await db.query("update enquiries set status='pending' where id=$1",[id])
    claimed=await claim(); await finish(claimed[0].claim_token)
    expect((await db.query<any>('select extract(epoch from due_at-last_sent_at) as delay from nfdr_private.staff_quote_reminders')).rows[0].delay).toBeCloseTo(3600,0)
  })
  it('allows immediate alerts outside hours but defers repeats', async () => {
    const first=await claim(false); expect(first).toHaveLength(1); await finish(first[0].claim_token)
    await db.exec("update nfdr_private.staff_quote_reminders set due_at=now()-interval '1 minute'")
    expect(await claim(false)).toHaveLength(0); expect(await claim(true)).toHaveLength(1)
  })
  it.each(["staff_handled_at=now()", "converted_to_job=true", "converted_job_id='22222222-2222-4222-8222-222222222222'", "status='rejected'"])('cancels immediately when %s', async change => {
    const first=await claim(); await db.query('insert into notifications(id) values ($1)',[first[0].notification_id])
    await db.exec(`update enquiries set ${change}`)
    await finish(first[0].claim_token)
    expect(await queue()).toEqual([])
    expect((await db.query<any>('select is_read from notifications')).rows[0].is_read).toBe(true)
  })
  it('does not revive reminders for staff-note edits', async () => {
    const first=await claim(); await finish(first[0].claim_token)
    const previous=(await queue())[0]
    await db.exec("update enquiries set staff_notes='Checked supplier',updated_at=now()")
    expect((await queue())[0].version).toBe(previous.version)
    expect((await queue())[0].reminder_count).toBe(1)
  })
  it('reopens a handled request on genuine new customer activity', async () => {
    await db.exec('update enquiries set staff_handled_at=now()')
    expect(await queue()).toHaveLength(0)
    await db.exec("update enquiries set customer_notes='Can you book it please?'")
    expect(await queue()).toHaveLength(1); expect((await queue())[0].reminder_count).toBe(0)
  })
  it('cannot finish an old lease after a new reply has queued a new version', async () => {
    const first=await claim()
    await db.exec("update enquiries set customer_notes='New reply'")
    await finish(first[0].claim_token)
    expect((await queue())[0].reminder_count).toBe(0)
    expect(await claim()).toHaveLength(1)
  })
  it('keeps failed deliveries pending for retry', async () => {
    const first=await claim(); await finish(first[0].claim_token,'retry')
    expect((await queue())[0].last_sent_at).toBeNull(); expect((await queue())[0].reminder_count).toBe(0)
  })
  it('does not grant anonymous or regular client access to private state/RPCs', async () => {
    const result=await db.query<any>("select has_table_privilege('anon','nfdr_private.staff_quote_reminders','select') as anonymous,has_function_privilege('authenticated','public.claim_staff_quote_reminders(boolean)','execute') as client,has_function_privilege('service_role','public.claim_staff_quote_reminders(boolean)','execute') as worker")
    expect(result.rows[0]).toEqual({anonymous:false,client:false,worker:true})
  })
})
