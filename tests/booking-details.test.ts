import { beforeEach,describe,expect,it,vi } from 'vitest'
import { NextRequest } from 'next/server'
import crypto from 'crypto'
const m=vi.hoisted(()=>({client:vi.fn(),send:vi.fn(),rpc:vi.fn(),allowed:true,error:false,tables:{} as Record<string,any[]>}))
vi.mock('@/lib/resilience',async()=>({...await vi.importActual<any>('@/lib/resilience'),createServiceClient:m.client,sendSms:m.send}))
vi.mock('@/lib/rate-limit',()=>({getClientIP:()=> 'test',checkRateLimit:async()=>({allowed:m.allowed})}))
import { POST } from '@/app/api/tracking/[token]/details/route'
const id='22222222-2222-4222-8222-222222222222',job='11111111-1111-4111-8111-111111111111',token='old-tracking-token'
beforeEach(()=>{
  vi.clearAllMocks();m.allowed=true;m.error=false
  m.tables={jobs:[{id:job,customer_name:'Alex',customer_phone:'07700900111',customer_email:'alex@example.test',tracking_token:token}],job_booking_changes:[]}
  m.send.mockResolvedValue({ok:true,queued:true})
  m.rpc.mockResolvedValue({data:{success:false,error:'Wrong code'},error:null})
  m.client.mockImplementation(()=>({rpc:m.rpc,from:(table:string)=>{
    let insert:any=null,update:any=null,head=false,applied=false
    const filters:((r:any)=>boolean)[]=[]
    const result=()=>{
      if(m.error)return{data:null,error:{message:'Unavailable'}}
      if(insert&&!applied){m.tables[table].push({id,...insert});applied=true}
      const rows=(m.tables[table]||[]).filter(row=>filters.every(f=>f(row)))
      if(update&&!applied){rows.forEach(row=>Object.assign(row,update));applied=true}
      return{data:head?null:rows,count:rows.length,error:null}
    }
    const q:any={select:(_c:string,opts:any)=>{head=!!opts?.head;return q},eq:(key:string,value:any)=>{filters.push(row=>row[key]===value);return q},gte:()=>q,
      insert:(row:any)=>{insert=row;return q},update:(row:any)=>{update=row;return q},maybeSingle:async()=>{const r=result();return{...r,data:r.data?.[0]||null}},single:async()=>{const r=result();return{...r,data:r.data?.[0]||null}},then:(f:any)=>Promise.resolve(result()).then(f)}
    return q
  }}))
})
const call=(body:any,t=token)=>POST(new NextRequest('https://example.test/api/tracking/x/details',{method:'POST',body:JSON.stringify(body)}),{params:{token:t}})
const input={action:'request-code',kind:'transfer',name:'Pat',phone:'07700900333',confirmed:true}
describe('booking details API',()=>{
  it('binds the proposed change and snapshot, sends only to the stored original number',async()=>{
    const response=await call(input),data=await response.json()
    expect(response.status).toBe(200);expect(data.changeId).toBe(id)
    expect(m.send.mock.calls[0][0]).toBe('07700900111')
    const code=m.send.mock.calls[0][1].match(/\b\d{6}\b/)[0],saved=m.tables.job_booking_changes[0]
    expect(saved).toMatchObject({new_name:'Pat',new_phone:'+447700900333',kind:'transfer',booking_name:'Alex',expected_token:token,needs_new_number:true})
    expect(saved.code_hash).toBe(crypto.createHash('sha256').update(`${saved.salt}:${code}`).digest('hex'))
    expect(JSON.stringify(data)).not.toMatch(/07700900111|code_hash|recipient_salt/)
    expect(m.tables.jobs[0].customer_phone).toBe('07700900111')
  })
  it('supports a name correction without changing the main number',async()=>{
    expect((await call({...input,kind:'update',phone:''})).status).toBe(200)
    expect(m.tables.job_booking_changes[0]).toMatchObject({new_phone:'+447700900111',needs_new_number:false})
  })
  it('requires explicit confirmation and rejects invalid targets before sending a code',async()=>{
    expect((await call({...input,confirmed:false})).status).toBe(400)
    expect((await call({...input,phone:'01590678901'})).status).toBe(400)
    expect((await call({...input,name:''})).status).toBe(400)
    expect(m.send).not.toHaveBeenCalled()
  })
  it('offers staff help if the current number cannot receive a code',async()=>{
    m.tables.jobs[0].customer_phone='wrong-number'
    const response=await call(input);expect(response.status).toBe(400);expect((await response.json()).error).toContain('message us')
    expect(m.send).not.toHaveBeenCalled()
  })
  it('keeps both stages bound to saved details and never exposes the new link to the old holder',async()=>{
    await call(input)
    const ownerCode=m.send.mock.calls[0][1].match(/\b\d{6}\b/)[0]
    m.rpc.mockImplementationOnce(async(_name:string,args:any)=>{
      m.tables.job_booking_changes[0].owner_verified_at='now';m.tables.job_booking_changes[0].recipient_salt=args.p_recipient_salt
      return{data:{success:true,complete:false,nextStep:'new_number',phone:'+447700900333'},error:null}
    })
    const next=await call({action:'verify',changeId:id,code:ownerCode,phone:'07700900999',name:'Forged'})
    expect((await next.json()).nextStep).toBe('new_number');expect(m.send.mock.calls[1][0]).toBe('+447700900333')
    expect(m.tables.jobs[0].customer_phone).toBe('07700900111')
    const newCode=m.send.mock.calls[1][1].match(/\b\d{6}\b/)[0]
    m.rpc.mockResolvedValueOnce({data:{success:true,complete:true,linkChanged:true,phone:'+447700900333',trackingToken:'NEW-PRIVATE-TRACKING-TOKEN'},error:null})
    const response=await call({action:'verify',changeId:id,code:newCode,phone:'07700900999'}),data=await response.json()
    expect(data).toMatchObject({complete:true,linkChanged:true});expect(JSON.stringify(data)).not.toContain('NEW-PRIVATE-TRACKING-TOKEN')
    expect(m.send.mock.calls[2][0]).toBe('+447700900333');expect(m.send.mock.calls[2][1]).toContain('NEW-PRIVATE-TRACKING-TOKEN')
    expect(JSON.stringify(m.rpc.mock.calls)).not.toMatch(/Forged|07700900999/)
  })
  it('rejects wrong codes, request throttling and unknown tokens',async()=>{
    await call(input)
    expect((await call({action:'verify',changeId:id,code:'123456'})).status).toBe(400)
    m.allowed=false;expect((await call(input)).status).toBe(429)
    m.allowed=true;expect((await call(input,'nonexistent-long-token')).status).toBe(404)
  })
  it('does not leave a usable code when delivery fails',async()=>{
    m.send.mockResolvedValue({ok:false})
    expect((await call(input)).status).toBe(503);expect(m.tables.job_booking_changes[0].used_at).toBeTruthy()
  })
  it('reports saved details honestly if delivery of the fresh link fails',async()=>{
    await call(input)
    m.rpc.mockResolvedValue({data:{success:true,complete:true,linkChanged:true,phone:'+447700900333',trackingToken:'private'},error:null})
    m.send.mockResolvedValue({ok:false})
    const response=await call({action:'verify',changeId:id,code:'123456'}),data=await response.json()
    expect(response.status).toBe(200);expect(data.complete).toBe(true);expect(data.message).toContain('details are saved')
  })
})
