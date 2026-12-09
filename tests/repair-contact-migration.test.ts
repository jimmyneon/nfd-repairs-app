import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
let db: PGlite
const jobId = '11111111-1111-4111-8111-111111111111', otherJob = '22222222-2222-4222-8222-222222222222'
const migration = readFileSync('supabase/migrations/20261209103326_tracking_aftercare_contacts.sql', 'utf8')
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE jobs(id uuid PRIMARY KEY,customer_phone text,status text,tracking_link_expires_at timestamptz,created_at timestamptz DEFAULT now(),status_changed_at timestamptz DEFAULT now());
    CREATE TABLE job_events(job_id uuid,type text,message text,metadata jsonb); CREATE TABLE warranty_tickets(id uuid PRIMARY KEY);
    CREATE TABLE sms_templates(key text,body text); GRANT ALL ON jobs,job_events TO service_role;`)
  await db.exec(migration); await db.exec(migration)
})
afterAll(async () => db?.close())
beforeEach(async () => {
  await db.exec(`DELETE FROM job_contact_updates; DELETE FROM job_contact_challenges; DELETE FROM job_authorised_contacts; DELETE FROM job_events; DELETE FROM jobs;
    INSERT INTO jobs(id,customer_phone,status) VALUES('${jobId}','07700900111','IN_REPAIR'),('${otherJob}','07700900222','IN_REPAIR');`)
})
const challenge = async (updates = true, operation = 'add') => (await db.query<any>(`INSERT INTO job_contact_challenges(job_id,operation,booking_phone,name,phone,receive_updates,code_hash,salt)
   VALUES($1,$2,'07700900111','Pat','+447700900333',$3,'correct-hash','salt') RETURNING id`, [jobId, operation, updates])).rows[0].id
const verify = async (id: string, hash = 'correct-hash', job = jobId) => (await db.query<any>('SELECT verify_job_contact_permission($1,$2,$3) AS result', [job, id, hash])).rows[0].result
const contacts = async () => (await db.query<any>('SELECT * FROM job_authorised_contacts')).rows
describe('verified repair contact permissions', () => {
  it('saves the requested contact and audit after a correct code, once only', async () => {
    const id = await challenge()
    expect(await verify(id)).toMatchObject({ success: true, receiveUpdates: true })
    expect((await contacts())[0]).toMatchObject({ job_id: jobId, phone: '+447700900333', receive_updates: true, consent_method: 'booking_sms_code', revoked_at: null })
    expect((await contacts())[0].unsubscribe_token).toMatch(/^[a-f\d]{64}$/)
    expect((await db.query('SELECT * FROM job_events')).rows).toHaveLength(1)
    expect((await verify(id)).success).toBe(false)
    expect((await db.query('SELECT * FROM job_events')).rows).toHaveLength(1)
  })
  it('limits failed attempts to five, including a correct sixth attempt', async () => {
    const id = await challenge()
    for (let i = 0; i < 5; i++) expect((await verify(id, 'wrong')).success).toBe(false)
    expect((await verify(id)).success).toBe(false); expect(await contacts()).toHaveLength(0)
  })
  it('rejects expired codes, different jobs and changed booking numbers', async () => {
    const id = await challenge()
    expect((await verify(id, 'correct-hash', otherJob)).success).toBe(false)
    await db.exec(`UPDATE jobs SET customer_phone='07700900999' WHERE id='${jobId}'`)
    expect((await verify(id)).success).toBe(false)
    await db.exec(`UPDATE jobs SET customer_phone='07700900111' WHERE id='${jobId}'; UPDATE job_contact_challenges SET expires_at=now()-interval '1 second'`)
    expect((await verify(id)).success).toBe(false); expect(await contacts()).toHaveLength(0)
  })
  it('blocks new permission after collection and still allows withdrawal', async () => {
    const id = await challenge()
    await db.exec(`UPDATE jobs SET status='COLLECTED' WHERE id='${jobId}'`)
    expect((await verify(id)).success).toBe(false)
    await db.exec(`UPDATE jobs SET status='IN_REPAIR' WHERE id='${jobId}'`)
    await verify(await challenge())
    await db.exec(`UPDATE jobs SET status='COLLECTED' WHERE id='${jobId}'`)
    expect((await verify(await challenge(false, 'remove'))).success).toBe(true)
    expect((await contacts())[0].revoked_at).toBeTruthy(); expect((await contacts())[0].receive_updates).toBe(false)
  })
  it('does not queue automatic texts for permission-only contacts', async () => {
    await verify(await challenge(false))
    await db.exec(`UPDATE jobs SET status='READY_TO_COLLECT',status_changed_at=now() WHERE id='${jobId}'`)
    expect((await db.query('SELECT * FROM job_contact_updates')).rows).toHaveLength(0)
  })
  it('queues current status on opt-in and status changes once, respecting opt-out', async () => {
    await verify(await challenge()); expect((await db.query('SELECT * FROM job_contact_updates')).rows).toHaveLength(1)
    await db.exec(`UPDATE jobs SET status='READY_TO_COLLECT',status_changed_at=now() WHERE id='${jobId}'; UPDATE jobs SET status='READY_TO_COLLECT' WHERE id='${jobId}'`)
    expect((await db.query('SELECT * FROM job_contact_updates')).rows).toHaveLength(2)
    await db.exec('UPDATE job_authorised_contacts SET receive_updates=false')
    await db.exec(`UPDATE jobs SET status='COLLECTED' WHERE id='${jobId}'`)
    expect((await db.query('SELECT * FROM job_contact_updates')).rows).toHaveLength(2)
  })
  it('denies public and logged-in clients access to contact details, codes and the outbox', async () => {
    for (const table of ['job_authorised_contacts', 'job_contact_challenges', 'job_contact_updates']) {
      for (const role of ['anon', 'authenticated']) expect((await db.query<any>("SELECT has_table_privilege($1,$2,'SELECT') AS allowed", [role, table])).rows[0].allowed).toBe(false)
      expect((await db.query<any>('SELECT relrowsecurity FROM pg_class WHERE relname=$1', [table])).rows[0].relrowsecurity).toBe(true)
    }
    expect((await db.query<any>("SELECT has_function_privilege('anon','public.verify_job_contact_permission(uuid,uuid,text)','EXECUTE') AS allowed")).rows[0].allowed).toBe(false)
  })
})
