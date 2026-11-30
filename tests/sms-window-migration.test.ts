import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
let db: PGlite
const workers = [
 ['send-collection-reminders-daily','send_collection_reminders'], ['send-collection-sms-every-15-min','send_scheduled_collection_sms'],
 ['drain-pending-sms-every-5-min','drain_pending_sms'], ['send-quote-plan-reminders-every-15-min','send_quote_plan_reminders'],
 ['send-intake-reminders-daily','send_intake_reminders'], ['auto-parts-ordered-every-15-min','auto_parts_ordered_cron'],
]
beforeAll(async () => {
 db=new PGlite()
 await db.exec(`create role anon; create role authenticated; create role service_role;
 create schema cron; create table cron.job(jobid bigint generated always as identity,jobname text,command text,schedule text default '*/5 * * * *',active boolean default true);
 create function cron.alter_job(job_id bigint, command text) returns void language sql as $$ update cron.job set command=$2 where jobid=$1 $$;
 create table deliveries(worker text);`)
 for(const [name,fn] of workers){await db.query('insert into cron.job(jobname,command) values ($1,$2)',[name,`select public.${fn}();`]);await db.exec(`create function public.${fn}() returns void language sql as $$ insert into deliveries values ('${fn}') $$;`)}
 await db.exec("insert into cron.job(jobname,command) values ('staff-quote-action-reminders','select staff_only()')")
 await db.exec(readFileSync('supabase/migrations/20261130164559_automatic_sms_sending_window.sql','utf8'))
})
afterAll(async()=>db?.close())
describe('database automatic SMS guards',()=>{
 it('guards every customer SMS cron without changing unrelated work or schedules',async()=>{
  const {rows}=await db.query<any>('select * from cron.job')
  expect(rows.filter(r=>r.command.includes('automatic_sms_allowed'))).toHaveLength(6)
  expect(rows.every(r=>r.schedule==='*/5 * * * *'&&r.active)).toBe(true)
  expect(rows.find(r=>r.jobname==='staff-quote-action-reminders').command).toBe('select staff_only()')
 })
 it.each([['2026-11-29T10:00:00Z',0],['2026-11-30T07:59:59Z',0],['2026-11-30T08:00:00Z',6],['2026-11-30T20:00:00Z',0],['2026-06-29T07:00:00Z',6],['2026-06-29T19:00:00Z',0],['2026-03-29T10:00:00Z',0],['2026-10-25T10:00:00Z',0]])('only runs workers in the permitted London window: %s',async(at,count)=>{
  await db.exec('delete from deliveries')
  const {rows}=await db.query<any>("select command from cron.job where command like '%automatic_sms_allowed%'")
  for(const row of rows)await db.exec(row.command.replace('now()',`timestamptz '${at}'`))
  expect((await db.query('select * from deliveries')).rows).toHaveLength(count)
 })
 it('does not grant clients access to the scheduling gate',async()=>{
  const {rows}=await db.query<any>("select has_function_privilege('anon','public.automatic_sms_allowed(timestamptz)','execute') anon,has_function_privilege('authenticated','public.automatic_sms_allowed(timestamptz)','execute') client,has_function_privilege('service_role','public.automatic_sms_allowed(timestamptz)','execute') worker")
  expect(rows[0]).toEqual({anon:false,client:false,worker:true})
 })
})
