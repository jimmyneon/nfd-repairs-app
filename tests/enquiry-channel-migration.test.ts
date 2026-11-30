import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
let db:PGlite
beforeAll(async()=>{
 db=new PGlite()
 await db.exec(`create table public.enquiries(id text primary key,quote_source text,additional_info text,updated_at timestamptz,staff_handled_at timestamptz,status text,proceed_with_repair boolean);
 insert into enquiries values
 ('legacy-phone',null,'Caller wants a repair update',null,null,'pending',false),
 ('handled-phone','ai-desk-phone',null,null,'2026-11-29','approved',true),
 ('web','reserve_for_payday',null,null,null,'pending',false),
 ('unknown',null,'Phone battery replacement please',null,null,'pending',false);
 `)
 await db.exec(readFileSync('supabase/migrations/20261130194916_enquiry_intake_channels.sql','utf8'))
})
afterAll(async()=>db?.close())
describe('saved enquiry channels',()=>{
 it('repairs known origins and explicit legacy caller messages, retaining quote intent',async()=>{
  const {rows}=await db.query<any>('select * from enquiries order by id')
  expect(rows.find(r=>r.id==='legacy-phone').intake_channel).toBe('phone')
  expect(rows.find(r=>r.id==='web')).toMatchObject({intake_channel:'website',quote_source:'reserve_for_payday'})
  expect(rows.find(r=>r.id==='handled-phone')).toMatchObject({intake_channel:'phone',status:'approved',proceed_with_repair:true})
  expect(rows.find(r=>r.id==='handled-phone').staff_handled_at).not.toBeNull()
 })
 it('leaves unknown origins and their timestamps untouched',async()=>{
  const {rows}=await db.query<any>("select * from enquiries where id='unknown'")
  expect(rows[0].intake_channel).toBeNull();expect(rows[0].updated_at).toBeNull()
 })
 it('constrains correction values without changing business state',async()=>{
  await expect(db.exec("update enquiries set intake_channel='guessed-channel' where id='unknown'")).rejects.toThrow()
  await db.exec("update enquiries set intake_channel='phone' where id='unknown'")
  const {rows}=await db.query<any>("select * from enquiries where id='unknown'")
  expect(rows[0]).toMatchObject({intake_channel:'phone',status:'pending',proceed_with_repair:false})
 })
})
