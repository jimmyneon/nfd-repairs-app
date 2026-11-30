import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
const state=vi.hoisted(()=>({staff:true,cron:true,stale:false,fail:false,runs:0,updates:[] as any[]}))
vi.mock('@/lib/api-auth',()=>({requireStaffUser:async()=>({response:state.staff?null:NextResponse.json({}, {status:401})}),requireCronSecret:()=>state.cron?null:NextResponse.json({}, {status:401})}))
vi.mock('@/lib/staff-quote-reminders',()=>({runStaffQuoteReminders:async()=>{state.runs++;if(state.fail)throw Error('Failed');return {sent:1}}}))
vi.mock('@/lib/resilience',()=>({createServiceClient:()=>({from:()=>{let payload:any;const filters:any={};const q:any={update:(value:any)=>{payload=value;return q},eq:(key:string,value:any)=>{filters[key]=value;return q},is:(key:string,value:any)=>{filters[key]=value;return q},select:()=>q,maybeSingle:async()=>{state.updates.push({payload,filters});return {data:state.stale?null:{id:filters.id},error:state.fail?{}:null}}};return q}})}))
import {GET,POST as RUN} from '@/app/api/enquiries/staff-reminders/route'
import {POST as ACK} from '@/app/api/enquiries/acknowledge/route'
const id='11111111-1111-4111-8111-111111111111'
const request=(path:string,body?:any)=>new NextRequest('http://localhost'+path,{method:body===undefined?'GET':'POST',...(body===undefined?{}:{body:JSON.stringify(body)})})
beforeEach(()=>{state.staff=true;state.cron=true;state.stale=false;state.fail=false;state.runs=0;state.updates=[]})
describe('staff reminder route protection',()=>{
 it('rejects unauthorised worker calls before sending anything',async()=>{state.cron=false;expect((await GET(request('/api/enquiries/staff-reminders'))).status).toBe(401);expect(state.runs).toBe(0)})
 it('checks scheduler authentication without sending in dry run',async()=>{expect((await GET(request('/api/enquiries/staff-reminders?dry_run=1'))).status).toBe(200);expect(state.runs).toBe(0)})
 it('supports the post-commit wakeup and reports failed deliveries as retryable',async()=>{expect((await RUN(request('/api/enquiries/staff-reminders',{}))).status).toBe(200);state.fail=true;expect((await GET(request('/api/enquiries/staff-reminders'))).status).toBe(502)})
 it('requires a staff session before acknowledgement',async()=>{state.staff=false;expect((await ACK(request('/api/enquiries/acknowledge',{id}))).status).toBe(401);expect(state.updates).toEqual([])})
 it('preserves customer approval and only marks the observed revision handled',async()=>{const updated_at='2026-11-30T10:00:00Z';expect((await ACK(request('/api/enquiries/acknowledge',{id,updated_at}))).status).toBe(200);expect(state.updates[0].payload.staff_handled_at).toBeTruthy();expect(state.updates[0].payload).not.toHaveProperty('status');expect(state.updates[0].filters).toMatchObject({id,updated_at,staff_handled_at:null})})
 it('rejects a stale acknowledgement rather than hiding new customer activity',async()=>{state.stale=true;expect((await ACK(request('/api/enquiries/acknowledge',{id,updated_at:'2026-11-30'}))).status).toBe(409)})
 it.each([null,{}, {id:'invalid'},{id,updated_at:'bad'}])('rejects invalid acknowledgement: %o',async body=>{expect((await ACK(request('/api/enquiries/acknowledge',body))).status).toBe(400);expect(state.updates).toEqual([])})
})
