import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
let db: PGlite
const one = '11111111-1111-4111-8111-111111111111', two = '22222222-2222-4222-8222-222222222222'
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`create role authenticated; create role anon; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key);
    insert into auth.users values ('${one}'), ('${two}');
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated;
    grant execute on function auth.uid() to authenticated;`)
  await db.exec(readFileSync('supabase/migrations/20261130145433_repair_list_alert_dismissals.sql', 'utf8'))
  await db.exec(`set role authenticated; set request.jwt.claim.sub = '${one}';`)
})
afterAll(async () => db?.close())
describe('dismissal ownership in Postgres', () => {
  it('lets a staff member save and read their own dismissal', async () => {
    await db.query('insert into staff_alert_dismissals(user_id,alert_id) values ($1,$2)', [one, 'one-event'])
    expect((await db.query('select * from staff_alert_dismissals')).rows).toHaveLength(1)
  })
  it('rejects writing someone else’s preferences', async () => {
    await expect(db.query('insert into staff_alert_dismissals(user_id,alert_id) values ($1,$2)', [two, 'other-event'])).rejects.toThrow(/row.level security/)
  })
  it('keeps a different user’s dismissal private and protected from deletion', async () => {
    await db.exec(`reset role; insert into staff_alert_dismissals(user_id,alert_id) values ('${two}', 'other-event'); set role authenticated;`)
    expect((await db.query('select * from staff_alert_dismissals')).rows).toHaveLength(1)
    await db.query('delete from staff_alert_dismissals where user_id=$1', [two])
    await db.exec('reset role')
    expect((await db.query('select * from staff_alert_dismissals where user_id=$1', [two])).rows).toHaveLength(1)
    await db.exec('set role authenticated')
  })
})
