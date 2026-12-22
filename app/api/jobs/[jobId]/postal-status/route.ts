import { NextRequest, NextResponse } from 'next/server'
import { requireStaffUser } from '@/lib/api-auth'
import { createServiceClient } from '@/lib/resilience'
import { JOB_STATUS_LABELS } from '@/lib/constants'
import { validateIncomingInspection } from '@/lib/postal-guidance'

// Read-only checklist for the postal workshop; the database trigger also
// enforces evidence on actual status changes, including manual changes.
export async function GET(request: NextRequest, { params }: { params: { jobId: string } }) {
  const { user, response } = await requireStaffUser(request)
  if (response || !user) return response || NextResponse.json({error:'Sign in required'},{status:401})
  const db = createServiceClient({noStore:true})
  const {data:staff,error:staffError} = await db.from('staff_allowlist').select('email').eq('email',(user.email || '').toLowerCase()).maybeSingle()
  if (staffError || !staff) return NextResponse.json({error:'Staff access required'},{status:403})
  const {data,error} = await db.rpc('postal_repair_evidence',{p_job_id:params.jobId})
  if(error) return NextResponse.json({error:'Could not check repair evidence'},{status:503})
  if(!data) return NextResponse.json({error:'Postal repair not found'},{status:404})
  return NextResponse.json(data,{headers:{'Cache-Control':'private, no-store'}})
}

// Only postal jobs use this endpoint. The database's existing BEFORE/AFTER
// triggers still enforce cancellation, testing, payment and dispatch, and
// enqueue postal notifications in the same transaction as the status change.
export async function PATCH(request: NextRequest, { params }: { params: { jobId: string } }) {
  const {user,response} = await requireStaffUser(request)
  if (response || !user) return response || NextResponse.json({error:'Sign in required'}, {status:401})
  const db = createServiceClient({noStore:true})
  // The app's actual staff allowlist, not merely a signed-in customer.
  const {data:staff,error:staffError} = await db.from('staff_allowlist').select('email').eq('email',(user.email || '').toLowerCase()).maybeSingle()
  if (staffError || !staff) return NextResponse.json({error:'Staff access required'}, {status:403})
  const body = await request.json().catch(()=>null)
  if (!body || typeof body.status !== 'string' || !Object.prototype.hasOwnProperty.call(JOB_STATUS_LABELS,body.status))
    return NextResponse.json({error:'Invalid repair status'}, {status:400})
  const {data:job,error:jobError} = await db.from('jobs').select('id,source,status').eq('id',params.jobId).eq('source','hdmi_repair_uk').maybeSingle()
  if (jobError || !job) return NextResponse.json({error:'Postal repair not found'}, {status:404})
  const patch:Record<string,unknown> = {status:body.status,status_changed_at:new Date().toISOString()}
  if (['RECEIVED','DIAGNOSTIC','IN_REPAIR','READY_TO_COLLECT','IN_STORAGE','DELAYED'].includes(body.status)) patch.device_in_shop=true
  if (body.status==='COLLECTED'||body.status==='COMPLETED') {patch.device_in_shop=false;patch.customer_arrived_at=null}
  if (['READY_TO_COLLECT','COLLECTED'].includes(body.status)) {
    if (typeof body.price_total !== 'number'||!Number.isFinite(body.price_total)||body.price_total<0||body.price_total>100000||!['repaired','unrepaired'].includes(body.repair_outcome))
      return NextResponse.json({error:'Confirm the repair total and outcome first'}, {status:400})
    patch.price_total=body.price_total;patch.repair_outcome=body.repair_outcome
    if(body.repair_outcome==='unrepaired')patch.skip_review_request=true
    // Never allow a browser request to invent a postal payment.
    if(body.status==='COLLECTED') {
      const {data:booking} = await db.from('hdmi_bookings').select('paid_pence,total_pence,testing_completed_at,dispatched_at').eq('job_id',job.id).maybeSingle()
      if(!booking||booking.paid_pence<booking.total_pence||!booking.testing_completed_at||!booking.dispatched_at)
        return NextResponse.json({error:'Postal dispatch requires testing, cleared balance and carrier tracking'}, {status:409})
      patch.payment_received=true
    }
  }
  if(body.status==='DELAYED'||body.status==='CANCELLED'){
    const prefix=body.status==='DELAYED'?'delay':'cancellation'
    for(const key of [prefix+'_reason',prefix+'_notes']){
      if(typeof body[key]==='string')patch[key]=body[key].slice(0,2000)
    }
  }
  const {data:updated,error} = await db.from('jobs').update(patch).eq('id',job.id).eq('source','hdmi_repair_uk').eq('status',job.status).select('id').maybeSingle()
  if(error) return NextResponse.json({error:error.message},{status:409})
  if(!updated)return NextResponse.json({error:'Repair status changed elsewhere. Refresh and try again.'},{status:409})
  return NextResponse.json({ok:true})
}

export async function POST(request:NextRequest,{params}:{params:{jobId:string}}) {
  const {user,response}=await requireStaffUser(request)
  if(response||!user) return response||NextResponse.json({error:'Sign in required'},{status:401})
  const db=createServiceClient({noStore:true})
  const {data:staff,error:staffError}=await db.from('staff_allowlist').select('email').eq('email',(user.email||'').toLowerCase()).maybeSingle()
  if(staffError||!staff) return NextResponse.json({error:'Staff access required'},{status:403})
  const {data:job}=await db.from('jobs').select('id,status').eq('source','hdmi_repair_uk').eq('id',params.jobId).maybeSingle()
  if(!job) return NextResponse.json({error:'Postal repair not found'},{status:404})
  const body=await request.json().catch(()=>null)
  if(body?.action==='save_inspection'){
    if(job.status!=='DIAGNOSTIC') return NextResponse.json({error:'Open incoming inspection first'},{status:409})
    const validated=validateIncomingInspection(body)
    if(!validated) return NextResponse.json({error:'Capture the serial or record why it is unavailable, and select each condition.'},{status:400})
    const {data:evidence,error:readError}=await db.rpc('postal_repair_evidence',{p_job_id:job.id})
    if(readError||!evidence?.inspectionPhoto) return NextResponse.json({error:'Upload at least one incoming inspection photo first.'},{status:409})
    const report=await db.rpc('save_job_diagnostic_report',{p_job_id:job.id,p_report:{title:'Incoming postal inspection',report_text:validated.reportText,conclusion:'',recommendations:'',outcome:''},p_publish:false})
    if(report.error) return NextResponse.json({error:'Could not save inspection report'},{status:503})
    const updated=await db.from('hdmi_bookings').update({console_serial:validated.serial,inspection_checklist:validated.checklist}).eq('job_id',job.id).select('id').maybeSingle()
    if(updated.error||!updated.data) return NextResponse.json({error:'Could not save inspection checklist'},{status:503})
    return NextResponse.json({ok:true})
  }
  if(body?.action==='start_testing'){
    if(job.status!=='IN_REPAIR') return NextResponse.json({error:'Start repair first'},{status:409})
    const update=await db.from('hdmi_bookings').update({testing_started_at:new Date().toISOString()}).eq('job_id',job.id).is('testing_started_at',null)
    if(update.error) return NextResponse.json({error:'Could not start final testing'},{status:503})
    return NextResponse.json({ok:true})
  }
  return NextResponse.json({error:'Unknown postal action'},{status:400})
}
