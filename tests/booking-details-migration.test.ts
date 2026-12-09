import { afterAll,beforeAll,beforeEach,describe,expect,it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
let db:PGlite
const job='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222',person='33333333-3333-4333-8333-333333333333'
beforeAll(async()=>{
  db=new PGlite()
  await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE jobs(id uuid PRIMARY KEY,job_ref text,customer_name text,customer_phone text,customer_email text,customer_id uuid,customer_flag text,customer_flag_notes text,marketing_opt_in boolean,marketing_opt_in_at timestamptz,tracking_token varchar(64) UNIQUE,short_token varchar(8) UNIQUE,quote_action_token text,quote_action_token_revoked_at timestamptz,quote_request_id uuid,status text,tracking_link_expires_at timestamptz,created_at timestamptz DEFAULT now(),status_changed_at timestamptz DEFAULT now());
    CREATE TABLE job_events(job_id uuid,type text,message text,metadata jsonb);CREATE TABLE warranty_tickets(id uuid PRIMARY KEY);CREATE TABLE sms_templates(key text,body text);
    CREATE TABLE enquiries(id uuid,converted_job_id uuid,quote_action_token_revoked_at timestamptz);
    CREATE TABLE sms_logs(id uuid DEFAULT gen_random_uuid(),job_id uuid,status text,retry_count integer DEFAULT 0,error_message text);
    CREATE TABLE notifications(type text,title text,body text,job_id uuid,link text);
    CREATE TABLE billing_invoices(id uuid DEFAULT gen_random_uuid(),job_id uuid,payload jsonb);
    GRANT ALL ON jobs,job_events,enquiries,sms_logs,notifications TO service_role;`)
  await db.exec(readFileSync('supabase/migrations/20261209103326_tracking_aftercare_contacts.sql','utf8'))
  const sql=readFileSync('supabase/migrations/20261209122342_verified_booking_contact_changes.sql','utf8')
  await db.exec(sql);await db.exec(sql)
})
afterAll(async()=>db?.close())
beforeEach(async()=>{
  await db.exec(`TRUNCATE job_booking_changes,job_contact_challenges,job_contact_updates,job_authorised_contacts,job_events,enquiries,sms_logs,notifications,billing_invoices,jobs CASCADE;
    INSERT INTO jobs(id,job_ref,customer_name,customer_phone,customer_email,customer_id,tracking_token,short_token,status,quote_action_token,marketing_opt_in) VALUES
      ('${job}','TEST-1','Alex','07700900111','alex@example.test','${person}','old-long-token','oldshort','IN_REPAIR','old-action',true),
      ('${other}','TEST-2','Alex','07700900111','alex@example.test','${person}','other-long-token','othersho','IN_REPAIR','other-action',true);
    INSERT INTO enquiries(id,converted_job_id) VALUES('${person}','${job}');
    INSERT INTO sms_logs(job_id,status) VALUES('${job}','PENDING');
    INSERT INTO billing_invoices(job_id,payload) VALUES('${job}','{"customer_name":"Alex","paid_pence":10000}');`)
})
const create=async(kind='update',newPhone='+447700900333',needs=true)=> (await db.query<any>(`INSERT INTO job_booking_changes(job_id,kind,expected_token,booking_phone,booking_name,booking_email,new_name,new_phone,needs_new_number,code_hash,salt)
  VALUES($1,$2,'old-long-token','07700900111','Alex','alex@example.test','Pat',$3,$4,'owner-hash','owner-salt') RETURNING id`,[job,kind,newPhone,needs])).rows[0].id
const verify=async(id:string,hash='owner-hash')=>(await db.query<any>('SELECT verify_job_booking_change($1,$2,$3,$4,$5) AS result',[job,id,hash,'recipient-hash','recipient-salt'])).rows[0].result
const current=async()=>(await db.query<any>('SELECT * FROM jobs WHERE id=$1',[job])).rows[0]
describe('verified main booking changes',()=>{
  it('keeps details unchanged until both current and new numbers are verified',async()=>{
    const id=await create();expect(await verify(id)).toMatchObject({success:true,complete:false,nextStep:'new_number'})
    expect((await current()).customer_phone).toBe('07700900111')
    expect(await verify(id,'wrong-new-code')).toMatchObject({success:false})
    expect((await current()).customer_phone).toBe('07700900111')
    expect(await verify(id,'recipient-hash')).toMatchObject({success:true,complete:true,linkChanged:true})
    expect(await current()).toMatchObject({customer_name:'Pat',customer_phone:'+447700900333',customer_email:'alex@example.test',customer_id:person})
  })
  it('permits a name correction with only the current-number code and keeps its link',async()=>{
    const id=await create('update','+447700900111',false)
    expect(await verify(id)).toMatchObject({success:true,complete:true,linkChanged:false})
    expect(await current()).toMatchObject({customer_name:'Pat',tracking_token:'old-long-token',short_token:'oldshort'})
  })
  it('hands over only this booking, rotates old links and removes previous contact permissions',async()=>{
    await db.exec(`INSERT INTO job_authorised_contacts(job_id,name,phone,consent_version,consent_method,receive_updates) VALUES('${job}','Sam','+447700900444','v1','booking_sms_code',true)`)
    const invoice=(await db.query('SELECT * FROM billing_invoices')).rows
    const id=await create('transfer');await verify(id);const result=await verify(id,'recipient-hash'),row=await current()
    expect(result).toMatchObject({success:true,complete:true,kind:'transfer',linkChanged:true})
    expect(row.tracking_token).not.toBe('old-long-token');expect(row.short_token).not.toBe('oldshort')
    expect(row).toMatchObject({customer_id:null,customer_email:null,marketing_opt_in:false,quote_action_token:null})
    expect((await db.query<any>('SELECT * FROM job_authorised_contacts')).rows[0].revoked_at).toBeTruthy()
    expect((await db.query('SELECT * FROM billing_invoices')).rows).toEqual(invoice)
    expect((await db.query<any>('SELECT * FROM jobs WHERE id=$1',[other])).rows[0]).toMatchObject({customer_name:'Alex',customer_phone:'07700900111',customer_id:person})
    expect((await db.query<any>('SELECT * FROM sms_logs')).rows[0]).toMatchObject({status:'FAILED',retry_count:10})
    expect((await db.query<any>('SELECT * FROM enquiries')).rows[0].quote_action_token_revoked_at).toBeTruthy()
    expect((await db.query('SELECT * FROM notifications')).rows).toHaveLength(1)
    expect((await verify(id,'recipient-hash')).success).toBe(false)
  })
  it('limits wrong current-number codes to five attempts',async()=>{
    const id=await create();for(let i=0;i<5;i++)expect((await verify(id,'wrong')).success).toBe(false)
    expect((await verify(id)).success).toBe(false);expect((await current()).tracking_token).toBe('old-long-token')
  })
  it('limits wrong new-number codes separately and never commits a failed change',async()=>{
    const id=await create();await verify(id);for(let i=0;i<5;i++)expect((await verify(id,'wrong')).success).toBe(false)
    expect((await verify(id,'recipient-hash')).success).toBe(false);expect((await current()).customer_name).toBe('Alex')
  })
  it('rejects expired and stale challenges after staff correct the booking',async()=>{
    const id=await create();await db.exec(`UPDATE job_booking_changes SET expires_at=now()-interval '1 second'`)
    expect((await verify(id)).success).toBe(false)
    const fresh=await create();await db.exec(`UPDATE jobs SET customer_name='Staff correction' WHERE id='${job}'`)
    expect((await verify(fresh)).success).toBe(false);expect((await current()).customer_name).toBe('Staff correction')
  })
  it('does not expose change records or verifier RPC to public users',async()=>{
    for(const role of ['anon','authenticated']){
      expect((await db.query<any>("SELECT has_table_privilege($1,'public.job_booking_changes','SELECT') AS allowed",[role])).rows[0].allowed).toBe(false)
      expect((await db.query<any>("SELECT has_function_privilege($1,'public.verify_job_booking_change(uuid,uuid,text,text,text)','EXECUTE') AS allowed",[role])).rows[0].allowed).toBe(false)
    }
  })
})
