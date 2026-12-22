import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
const mocked = vi.hoisted(() => ({ rpc: vi.fn(), staff: true, allowed: true }))
vi.mock('@/lib/resilience',()=>({createServiceClient:()=>({rpc:mocked.rpc})}))
vi.mock('@/lib/work-log-server',()=>({workStaff:async()=>mocked.staff?{db:{rpc:mocked.rpc},user:{email:'staff@example.test'}}:{response:new Response('{}',{status:403})}}))
vi.mock('@/lib/rate-limit',()=>({getClientIP:()=> 'test',checkRateLimit:async()=>({allowed:mocked.allowed})}))
import { POST as staffPost } from '@/app/api/jobs/[jobId]/advanced-diagnostics/route'
import { POST as customerPost } from '@/app/api/tracking/[token]/diagnostic-stop/route'
const jobId='11111111-1111-4111-8111-111111111111'
const token='long-tracking-token'
const changedAt='2026-12-01T10:00:00Z'
const request=(body: any)=>new NextRequest('https://app.example.test/api',{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json'}})
const publish={action:'publish',stage:'component_testing',note:'Power circuit tested.',requestId:'22222222-2222-4222-8222-222222222222',expectedStatusChangedAt:changedAt}
beforeEach(()=>{
  mocked.staff=true; mocked.allowed=true; mocked.rpc.mockReset().mockResolvedValue({data:'ok',error:null})
})
describe('advanced diagnostic endpoints',()=>{
  it('requires staff access before publishing notes',async()=>{
    mocked.staff=false
    expect((await staffPost(request(publish),{params:{jobId}})).status).toBe(403)
    expect(mocked.rpc).not.toHaveBeenCalled()
  })
  it('only publishes explicitly supplied customer notes and validates stage and date',async()=>{
    expect((await staffPost(request({...publish,stage:'invented'}),{params:{jobId}})).status).toBe(400)
    expect((await staffPost(request({...publish,note:'  '}),{params:{jobId}})).status).toBe(400)
    expect((await staffPost(request({...publish,reviewBy:'2027-02-31'}),{params:{jobId}})).status).toBe(400)
    expect(mocked.rpc).not.toHaveBeenCalled()
    expect((await staffPost(request(publish),{params:{jobId}})).status).toBe(200)
    expect(mocked.rpc).toHaveBeenCalledWith('save_advanced_diagnostic_update',expect.objectContaining({p_job_id:jobId,p_body:'Component replacement and testing\nPower circuit tested.',p_stage:'component_testing',p_author:'staff@example.test'}))
  })
  it('returns a conflict when diagnostics have ended or a customer request is pending',async()=>{
    mocked.rpc.mockResolvedValue({data:'stop_pending',error:null})
    expect((await staffPost(request(publish),{params:{jobId}})).status).toBe(409)
    mocked.rpc.mockResolvedValue({data:'unavailable',error:null})
    expect((await customerPost(request({confirm:true,expectedStatusChangedAt:changedAt}),{params:{token}})).status).toBe(409)
  })
  it('rejects a short token, unconfirmed action or rate-limited request',async()=>{
    expect((await customerPost(request({confirm:true,expectedStatusChangedAt:changedAt}),{params:{token:'short'}})).status).toBe(400)
    expect((await customerPost(request({confirm:false,expectedStatusChangedAt:changedAt}),{params:{token}})).status).toBe(400)
    mocked.allowed=false
    expect((await customerPost(request({confirm:true,expectedStatusChangedAt:changedAt}),{params:{token}})).status).toBe(429)
    expect(mocked.rpc).not.toHaveBeenCalled()
  })
  it('only writes a stop request through a token-scoped RPC, not a status change',async()=>{
    const result=await customerPost(request({confirm:true,expectedStatusChangedAt:changedAt,status:'CANCELLED',jobId}),{params:{token}})
    expect(result.status).toBe(200)
    expect(mocked.rpc).toHaveBeenCalledWith('request_diagnostic_stop',{p_token:token,p_expected_status_changed_at:changedAt})
    expect(result.headers.get('cache-control')).toBe('private, no-store')
  })
})
