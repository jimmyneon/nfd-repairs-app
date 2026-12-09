import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import {
  currentVisitEvents,
  approvalInCurrentVisit,
} from '@/lib/tracking-visit'
import {
  customerStatusMessage,
  unrepairedCollectionSms,
} from '@/lib/status-messages'
let db: PGlite
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE jobs(id text PRIMARY KEY,status text,status_changed_at timestamptz,closed_at timestamptz,collected_at timestamptz,tracking_link_expires_at timestamptz,repair_outcome text,repair_agreed_at timestamptz,repair_declined_at timestamptz,customer_arrived_at timestamptz,price_total numeric,payment_received boolean);
    CREATE TABLE job_events(job_id text,type text,message text,metadata jsonb,created_at timestamptz DEFAULT now());
    INSERT INTO jobs(id,status,status_changed_at,repair_outcome,repair_agreed_at,price_total,payment_received) VALUES('backfilled','IN_REPAIR','2026-12-09','repaired','2026-11-01',80,true),('finished','COLLECTED','2026-12-01','unrepaired','2026-11-01',40,true);
    INSERT INTO job_events(job_id,type,message,created_at) VALUES('backfilled','STATUS_CHANGE','Status changed to Collected','2026-12-01'),('backfilled','STATUS_CHANGE','Status changed to Received','2026-12-08'),('backfilled','STATUS_CHANGE','Status changed to In Repair','2026-12-09');`)
  await db.exec(
    readFileSync(
      'supabase/migrations/20261209125411_keep_active_repair_tracking_open.sql',
      'utf8',
    ),
  )
  const migration = readFileSync(
    'supabase/migrations/20261209223936_repair_tracking_return_visits.sql',
    'utf8',
  )
  await db.exec(migration)
  await db.exec(migration)
})
afterAll(async () => db?.close())
describe('reopened repair visit database lifecycle', () => {
  it('backfills only active returns and archives their old result, without touching payments or finished jobs', async () => {
    const rows = (await db.query<any>('SELECT * FROM jobs ORDER BY id')).rows
    expect(rows[0]).toMatchObject({
      status: 'IN_REPAIR',
      repair_outcome: null,
      repair_agreed_at: null,
      price_total: '80',
      payment_received: true,
    })
    expect(new Date(rows[0].tracking_visit_started_at).toISOString()).toBe(
      '2026-12-08T00:00:00.000Z',
    )
    expect(rows[1]).toMatchObject({
      status: 'COLLECTED',
      repair_outcome: 'unrepaired',
      tracking_visit_started_at: null,
    })
    const events = (
      await db.query<any>("SELECT metadata FROM job_events WHERE type='SYSTEM'")
    ).rows
    expect(events).toHaveLength(1)
    expect(events[0].metadata.repair_outcome).toBe('repaired')
  })
  it.each(['RECEIVED', 'DIAGNOSTIC', 'AWAITING_WORKSHOP', 'IN_REPAIR'])(
    'starts a new visit when reopened to %s and retains a later approval',
    async (status) => {
      const id = `cycle-${status}`
      await db.query(
        "INSERT INTO jobs(id,status,closed_at,collected_at,tracking_link_expires_at,repair_outcome,repair_agreed_at,repair_declined_at,customer_arrived_at,price_total,payment_received) VALUES($1,'COLLECTED','2026-11-01','2026-11-01','2026-12-01','unrepaired','2026-10-01','2026-10-02','2026-11-01',40,true)",
        [id],
      )
      await db.query('UPDATE jobs SET status=$1 WHERE id=$2', [status, id])
      const first = (
        await db.query<any>('SELECT * FROM jobs WHERE id=$1', [id])
      ).rows[0]
      expect(first).toMatchObject({
        status,
        repair_outcome: null,
        repair_agreed_at: null,
        repair_declined_at: null,
        customer_arrived_at: null,
        closed_at: null,
        collected_at: null,
        tracking_link_expires_at: null,
        price_total: '40',
        payment_received: true,
      })
      expect(first.tracking_visit_started_at).not.toBeNull()
      await db.query(
        "UPDATE jobs SET status='IN_REPAIR',repair_agreed_at='2099-01-01' WHERE id=$1",
        [id],
      )
      const second = (
        await db.query<any>('SELECT * FROM jobs WHERE id=$1', [id])
      ).rows[0]
      expect(second.tracking_visit_started_at).toEqual(
        first.tracking_visit_started_at,
      )
      expect(second.repair_agreed_at).not.toBeNull()
      expect(
        (
          await db.query<any>(
            "SELECT metadata FROM job_events WHERE job_id=$1 AND type='SYSTEM'",
            [id],
          )
        ).rows,
      ).toHaveLength(1)
    },
  )
})
describe('customer wording and visit boundaries', () => {
  it.each([
    'READY_TO_COLLECT',
    'IN_STORAGE',
    'COLLECTED',
    'COMPLETED',
  ] as const)(
    'does not claim a successful repair after an unrepaired %s',
    (status) => {
      for (const source of ['staff_manual', 'hdmi_repair_uk']) {
        const message = customerStatusMessage({
          status,
          source,
          repair_outcome: 'unrepaired',
        })
        expect(message).toMatch(
          /could not complete|without a successful repair/,
        )
        expect(message).not.toMatch(
          /repair is complete|device is repaired|complete and tested/,
        )
      }
    },
  )
  it('filters earlier statuses while preserving current events and later approval', () => {
    const events = [
      { status: 'RECEIVED', created_at: '2026-12-09T10:00:00Z' },
      { status: 'READY_TO_COLLECT', created_at: '2026-12-01T10:00:00Z' },
    ]
    expect(currentVisitEvents(events, '2026-12-09T10:00:00Z')).toEqual([
      events[0],
    ])
    expect(currentVisitEvents(events, null)).toEqual(events)
    expect(approvalInCurrentVisit('2026-12-01', '2026-12-09')).toBe(false)
    expect(approvalInCurrentVisit('2026-12-10', '2026-12-09')).toBe(true)
  })
})

it('uses human collection wording and real line breaks in unsuccessful repair texts', () => {
  const body = unrepairedCollectionSms(
    {
      status: 'READY_TO_COLLECT',
      repair_outcome: 'unrepaired',
      customer_name: 'Alex Test',
    },
    {
      trackingUrl: 'https://example.test/t/safe',
      mapsUrl: 'https://maps.example.test',
      price: '40.00',
    },
  )
  expect(body).toContain('could not complete the repair')
  expect(body).toContain('Job total: £40.00')
  expect(body).toContain('\n\n')
  expect(body).not.toContain('\\n')
  expect(body).not.toMatch(/Good news|repair is complete/)
})
