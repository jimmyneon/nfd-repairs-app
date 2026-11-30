import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { getEnquiryQueue } from '@/lib/enquiry-inbox'

let db: PGlite
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`CREATE TABLE public.enquiries (
    id text PRIMARY KEY, enquiry_type text DEFAULT 'repair_quote', status text DEFAULT 'pending',
    created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
    customer_notes text, hesitation_reason text, customer_budget numeric,
    repair_reserved boolean, proceed_with_repair boolean, part_reserved boolean,
    dropoff_preference text, dropoff_date date, dropoff_note text,
    commitment_type text, planned_repair_date date, reminder_requested boolean,
    quote_followup_reply_at timestamptz, quote_sent_at timestamptz, responded_at timestamptz,
    staff_notes text, reminder_last_attempt_at timestamptz, converted_job_id text
  );`)
  const migration = readFileSync('supabase/migrations/20261130093000_enquiry_staff_handling.sql', 'utf8')
  await db.exec(migration)
  await db.exec(migration) // Safe to apply again during deployment/recovery.
})
beforeEach(async () => {
  await db.exec("DELETE FROM enquiries; INSERT INTO enquiries(id, staff_handled_at) VALUES ('one', now());")
})
afterAll(async () => db?.close())
const one = async () => (await db.query<any>("SELECT * FROM enquiries WHERE id='one'")).rows[0]

describe('persistent enquiry staff handling', () => {
  it('preserves the real customer status when staff mark something handled', async () => {
    await db.exec("UPDATE enquiries SET staff_handled_at=now() WHERE id='one'")
    expect((await one()).status).toBe('pending')
    expect(getEnquiryQueue(await one())).toBe('history')
  })
  it('does not reopen handled records for note edits or automatic reminder retries', async () => {
    await db.exec("UPDATE enquiries SET staff_notes='Called supplier', reminder_last_attempt_at=now(), updated_at=now() WHERE id='one'")
    expect((await one()).staff_handled_at).toBeTruthy()
    expect((await one()).customer_activity_at).toBeNull()
  })
  it('reopens handled records when a new customer message arrives', async () => {
    await db.exec("UPDATE enquiries SET customer_notes='New customer reply' WHERE id='one'")
    const record = await one()
    expect(record.staff_handled_at).toBeNull()
    expect(record.customer_activity_at).toBeTruthy()
    expect(getEnquiryQueue(record)).toBe('inbox')
  })
  it('reopens a dismissed quote on a new reply while allowing a subsequent decline', async () => {
    await db.exec("UPDATE enquiries SET status='rejected' WHERE id='one'; UPDATE enquiries SET customer_notes='Actually, can you help?' WHERE id='one';")
    expect((await one()).status).toBe('pending')
    expect(getEnquiryQueue(await one())).toBe('inbox')
    await db.exec("UPDATE enquiries SET status='rejected' WHERE id='one'")
    expect(getEnquiryQueue(await one())).toBe('history')
  })
  it.each([
    "customer_budget=50", "hesitation_reason='need_more_info'", "part_reserved=true",
    "proceed_with_repair=true", "status='approved'", "dropoff_preference='tomorrow'",
  ])('surfaces changed customer intent: %s', async change => {
    await db.exec(`UPDATE enquiries SET ${change} WHERE id='one'`)
    const record = await one()
    expect(record.staff_handled_at).toBeNull()
    expect(record.customer_activity_at).toBeTruthy()
    expect(getEnquiryQueue(record)).toBe('inbox')
  })
  it('keeps converted enquiries in history even when messages arrive', async () => {
    await db.exec("UPDATE enquiries SET status='converted', converted_job_id='job', customer_notes='Thanks' WHERE id='one'")
    expect(getEnquiryQueue(await one())).toBe('history')
  })
  it('moves a newly sent staff reply from history into waiting without inventing customer activity', async () => {
    await db.exec("UPDATE enquiries SET responded_at=now(), status='more_info_requested' WHERE id='one'")
    expect((await one()).staff_handled_at).toBeNull()
    expect((await one()).customer_activity_at).toBeNull()
    expect(getEnquiryQueue(await one())).toBe('waiting')
  })
})
