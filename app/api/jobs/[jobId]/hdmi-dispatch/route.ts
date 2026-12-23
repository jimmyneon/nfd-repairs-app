import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { requireStaffUser } from '@/lib/api-auth'
import { createServerClient } from '@supabase/ssr'

// Dispatch endpoint for HDMI-site postal bookings. Proxies to the
// hdmi-dispatch edge function, which books the return courier (or records
// manual tracking) and emails the customer. The database refuses dispatch
// until testing is done and the balance is cleared.
const HDMI_FUNCTIONS_BASE =
  process.env.HDMI_FUNCTIONS_BASE ??
  `${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1`

export async function POST(
  request: NextRequest,
  { params }: { params: { jobId: string } }
) {
  const { user, response: authResponse } = await requireStaffUser(request)
  if (authResponse || !user) return authResponse || NextResponse.json({error:'Sign in required'},{status:401})
  const supabase = createServiceClient()
  const {data:staff,error:staffError}=await supabase.from('staff_allowlist').select('email').eq('email',(user.email||'').toLowerCase()).maybeSingle()
  if(staffError||!staff)return NextResponse.json({error:'Staff access required'},{status:403})
  const sessionClient = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!,process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,{cookies:{getAll:()=>request.cookies.getAll(),setAll:()=>{}}})
  const {data:{session}}=await sessionClient.auth.getSession()
  const secret = session?.access_token || process.env.HDMI_STAFF_SECRET
  if(!secret)return NextResponse.json({error:'Sign in again before dispatching'},{status:401})
  const { data: booking, error } = await supabase
    .from('hdmi_bookings')
    .select('id,reference')
    .eq('job_id', params.jobId)
    .maybeSingle()

  if (error) return NextResponse.json({ error: 'Lookup failed' }, { status: 500 })
  if (!booking) return NextResponse.json({ error: 'No HDMI booking for this job' }, { status: 404 })

  const body = await request.json().catch(() => ({}))
  if (body?.returnStatus !== undefined) {
    const {returnStatus,expectedStatus,evidence}=body
    if (!['in_transit','out_for_delivery','delivered','exception'].includes(returnStatus) || typeof expectedStatus !== 'string' || typeof evidence !== 'string' || evidence.trim().length<10 || evidence.length>1000)
      return NextResponse.json({error:'Select a courier status and record verification evidence.'},{status:400})
    const {data,error}=await supabase.rpc('hdmi_staff_return_status',{p_booking:booking.id,p_actor:user.email,p_status:returnStatus,p_expected:expectedStatus,p_evidence:evidence.trim()})
    if(error||!data)return NextResponse.json({error:'Status could not be saved. Refresh and check the current courier status.'},{status:409})
    return NextResponse.json({saved:true,delivered:returnStatus==='delivered'})
  }
  if (typeof body?.holdReview === 'boolean') {
    const {data,error}=await supabase.from('jobs').update({skip_review_request:body.holdReview})
      .eq('id',params.jobId).eq('source','hdmi_repair_uk').eq('repair_outcome','repaired')
      .in('status',['POSTAL_DISPATCHED','COMPLETED']).select('id').maybeSingle()
    if(error||!data)return NextResponse.json({error:'Review preference could not be saved.'},{status:409})
    return NextResponse.json({saved:true})
  }
  if (body?.confirmDelivery === true) {
    if(typeof body.evidence !== 'string' || body.evidence.trim().length < 10 || body.evidence.length > 1000) return NextResponse.json({error:'Record the courier delivery confirmation or customer acknowledgement.'},{status:400})
    const {data,error}=await supabase.rpc('hdmi_staff_confirm_delivery',{p_booking:booking.id,p_actor:user.email,p_evidence:body.evidence.trim()})
    if(error||!data)return NextResponse.json({error:'Delivery could not be confirmed. Check the booking and tracking.'},{status:409})
    return NextResponse.json({delivered:true})
  }
  if (body?.recordConfirmedAddress === true) {
    const {address,town,postcode,evidence,confirmed}=body
    if(confirmed!==true||![address,town,postcode,evidence].every(x=>typeof x==='string'&&x.trim()))return NextResponse.json({error:'Enter the address and written authorisation evidence'},{status:400})
    const {data,error}=await supabase.rpc('hdmi_staff_confirm_return_address',{
      p_booking:booking.id,p_address:address.trim(),p_town:town.trim(),p_postcode:postcode.toUpperCase().replace(/\s/g,'').replace(/(.{3})$/,' $1'),p_actor:user.email,p_evidence:evidence.trim()
    })
    if(error||!data)return NextResponse.json({error:'Address not saved — check the address, evidence and whether postage is already locked'},{status:409})
    return NextResponse.json({saved:true})
  }
  if (body?.lockReturnAddress === true) {
    // Freeze the address before a staff member buys an external label.
    const { data: locked, error: lockError } = await supabase.from('hdmi_bookings')
      .update({return_address_locked_at:new Date().toISOString()})
      .eq('id',booking.id).is('cancelled_at',null).is('dispatched_at',null)
      .not('testing_completed_at','is',null)
      .is('return_address_locked_at',null).select('address,town,postcode,return_address_locked_at').maybeSingle()
    if(lockError)return NextResponse.json({error:'Unable to lock return address'},{status:500})
    if(locked)return NextResponse.json(locked)
    const {data:existing,error:readError}=await supabase.from('hdmi_bookings').select('address,town,postcode,return_address_locked_at').eq('id',booking.id).is('cancelled_at',null).is('dispatched_at',null).not('return_address_locked_at','is',null).maybeSingle()
    if(readError||!existing)return NextResponse.json({error:'Return address cannot be locked for this booking'},{status:409})
    return NextResponse.json(existing)
  }
  if (['carrier','tracking','url'].some(k=>k in body) && !['carrier','tracking','url'].every(k=>typeof body[k]==='string' && body[k].trim())) return NextResponse.json({error:'Enter all manual tracking details'},{status:400})
  const manual =
    typeof body.carrier === 'string' && typeof body.tracking === 'string' && typeof body.url === 'string'
      ? { carrier: body.carrier.trim(), tracking: body.tracking.trim(), url: body.url.trim() }
      : {}
  // Optional courier collection day for the return leg (YYYY-MM-DD).
  const collectionDate =
    typeof body.collectionDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.collectionDate)
      ? { collectionDate: body.collectionDate }
      : {}

  const result = await fetch(`${HDMI_FUNCTIONS_BASE}/hdmi-dispatch`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ bookingId: booking.id, ...manual, ...collectionDate }),
  })
  const payload = await result.json().catch(() => ({}))
  return NextResponse.json(payload, { status: result.status })
}
