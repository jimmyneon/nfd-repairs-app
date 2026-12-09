import {afterAll,beforeAll,beforeEach,describe,expect,it} from 'vitest'
import {PGlite} from '@electric-sql/pglite'
import {readFileSync} from 'node:fs'
let db:PGlite
beforeAll(async()=>{
  db=new PGlite()
  await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;
    CREATE TABLE jobs(id text PRIMARY KEY,status text,closed_at timestamptz,collected_at timestamptz,tracking_link_expires_at timestamptz);
    CREATE FUNCTION original_expiry() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL THEN NEW.tracking_link_expires_at:=NEW.closed_at+interval '14 days'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER z_original_expiry BEFORE UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION original_expiry();
    INSERT INTO jobs VALUES('legacy-active','IN_REPAIR','2020-01-01','2020-01-01','2020-02-01'),('legacy-finished','COLLECTED','2020-01-01','2020-01-01','2020-02-01');`)
  const migration=readFileSync('supabase/migrations/20261209125411_keep_active_repair_tracking_open.sql','utf8')
  await db.exec(migration);await db.exec(migration)
})
afterAll(async()=>db?.close())
beforeEach(async()=>{
  await db.exec(`DELETE FROM jobs WHERE id NOT LIKE 'legacy-%';INSERT INTO jobs VALUES('cycle','COLLECTED','2026-11-09','2026-11-09','2026-12-09');`)
})
const cycle=async()=>(await db.query<any>("SELECT * FROM jobs WHERE id='cycle'")).rows[0]
describe('active repair tracking lifecycle',()=>{
  it('cleans legacy active closure dates without changing finished records',async()=>{
    const rows=(await db.query<any>("SELECT * FROM jobs WHERE id LIKE 'legacy-%' ORDER BY id")).rows
    expect(rows[0]).toMatchObject({status:'IN_REPAIR',closed_at:null,collected_at:null,tracking_link_expires_at:null})
    expect(rows[1].closed_at).not.toBeNull();expect(rows[1].tracking_link_expires_at).not.toBeNull()
  })
  it.each(['RECEIVED','DIAGNOSTIC','IN_REPAIR','PARTS_ORDERED','READY_TO_COLLECT'])('reactivates the same record when reopened to %s',async status=>{
    await db.query("UPDATE jobs SET status=$1 WHERE id='cycle'",[status])
    expect(await cycle()).toMatchObject({status,closed_at:null,collected_at:null,tracking_link_expires_at:null})
  })
  it('starts a fresh expiry when a reopened device is collected again',async()=>{
    await db.exec("UPDATE jobs SET status='IN_REPAIR' WHERE id='cycle'; UPDATE jobs SET status='COLLECTED',closed_at='2026-12-20',collected_at='2026-12-20' WHERE id='cycle';")
    const row=await cycle();expect(row.status).toBe('COLLECTED');expect(new Date(row.tracking_link_expires_at).toISOString()).toBe('2027-01-03T00:00:00.000Z')
  })
  it('clears expiry supplied to a new active job',async()=>{
    await db.exec("INSERT INTO jobs VALUES('new-active','RECEIVED','2020-01-01','2020-01-01','2020-02-01')")
    expect((await db.query<any>("SELECT * FROM jobs WHERE id='new-active'")).rows[0]).toMatchObject({closed_at:null,collected_at:null,tracking_link_expires_at:null})
  })
})
