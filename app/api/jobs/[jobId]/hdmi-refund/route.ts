import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { requireStaffUser } from '@/lib/api-auth'
import { createServerClient } from '@supabase/ssr'

// Refund endpoint for HDMI-site (ps5hdmirepair.co.uk) bookings.
// Proxies to the hdmi-refund edge function; recording + customer email
// happen via the signed Stripe charge.refunded webhook.
const HDMI_FUNCTIONS_BASE =
  process.env.HDMI_FUNCTIONS_BASE ??
  `${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1`

export async function GET(
  request: NextRequest,
  { params }: { params: { jobId: string } }
) {
  const { user, response: authResponse } = await requireStaffUser(request)
  if (authResponse || !user) return authResponse || NextResponse.json({error:'Sign in required'},{status:401})

  const supabase = createServiceClient({noStore:true})
  const { data: staff, error: staffError } = await supabase.from('staff_allowlist').select('email').eq('email',(user.email || '').toLowerCase()).maybeSingle()
  if (staffError || !staff) return NextResponse.json({error:'Staff access required'},{status:403})
  const { data: booking, error } = await supabase
    .from('hdmi_bookings')
    .select('id,reference,model,shipping,return_service,name,phone,email,address,town,postcode,total_pence,paid_pence,cancelled_at,dispatched_at,testing_completed_at,carrier,carrier_tracking,carrier_url,inbound_label,inbound_slug,inbound_service_name,return_service_name,early_start,created_at,return_address_locked_at')
    .eq('job_id', params.jobId)
    .maybeSingle()

  if (error) return NextResponse.json({ error: 'Lookup failed' }, { status: 500 })
  if (!booking) return NextResponse.json({ error: 'No HDMI booking for this job' }, { status: 404 })

  const [{ data: payments }, { data: shipments }, { data: outbox }, { data: reviewGate, error: reviewGateError }, { data: reviewJob }] = await Promise.all([
    supabase
      .from('hdmi_payments')
      .select('kind,amount_pence,refunded_pence')
      .eq('booking_id', booking.id),
    supabase
      .from('hdmi_shipments')
      .select('direction,courier,service_name,status,tracking_number,tracking_url,label_ref,label_url,collection_date,compensation_pence,upgrade_pence,cost_pence,error,delivered_at')
      .eq('booking_id', booking.id),
    supabase
      .from('hdmi_outbox')
      .select('id,kind,key,payload,created_at,sent_at,last_error')
      .eq('booking_id', booking.id)
      .order('created_at', { ascending: false }),
    supabase.rpc('hdmi_postal_review_gate',{p_booking:booking.id}),
    supabase.from('jobs').select('skip_review_request,repair_outcome').eq('id',params.jobId).eq('source','hdmi_repair_uk').maybeSingle(),
  ])
  const returnShipment=shipments?.find(s=>s.direction==='return')
  const reviewEmail=outbox?.find(o=>o.key===`return-review:${booking.id}`)
  const reviewDue=returnShipment?.delivered_at ? new Date(new Date(returnShipment.delivered_at).getTime()+48*3600000).toISOString() : null

  // The postal page requires an HMAC-signed booking capability, not the shop job token.
  let trackingUrl: string | null = null
  try {
    // Invoke against the configured Supabase project with its existing
    // server-only service-role identity; do not expose the key or use a local token.
    const staffSession = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!,process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,{cookies:{getAll:()=>request.cookies.getAll(),setAll:()=>{}}})
    const {data:{session}}=await staffSession.auth.getSession()
    const token=session?.access_token
    const { data: payload, error: trackingError } = await supabase.functions.invoke('hdmi-tracking', {body:{bookingId:booking.id},...(token?{headers:{Authorization:`Bearer ${token}`}}:{})})
    if (!trackingError && typeof payload?.url === 'string' && payload.url.startsWith('https://ps5hdmirepair.co.uk/track/')) trackingUrl = payload.url
  } catch { /* Booking and shipment information remain usable. */ }
  const {data:verifiedAddresses}=await supabase.from('hdmi_return_address_changes').select('id,address,town,postcode,verified_at,original_address,verification_method,verified_by,evidence').eq('booking_id',booking.id).not('verified_at','is',null).order('verified_at',{ascending:true})
  const verifiedAddress=verifiedAddresses?.[verifiedAddresses.length-1]
  const refundable = (payments || []).reduce(
    (sum, p) => sum + (p.amount_pence - (p.refunded_pence || 0)),
    0
  )

  return NextResponse.json({
    reference: booking.reference,
    model: booking.model,
    shipping: booking.shipping,
    return_service: booking.return_service,
    inbound_service_name: booking.inbound_slug === 'self' ? 'Customer posts it themselves' : booking.inbound_service_name,
    return_service_name: booking.return_service_name,
    early_start: booking.early_start,
    cancellation_ends: new Date(new Date(booking.created_at).getTime() + 14 * 86400000).toISOString(),
    name: booking.name,
    phone: booking.phone,
    email: booking.email,
    address: booking.address,
    town: booking.town,
    postcode: booking.postcode,
    return_address_locked_at: booking.return_address_locked_at,
    return_address_verified_at: verifiedAddress?.verified_at || null,
    return_address_verification_method: verifiedAddress?.verification_method || null,
    return_address_verified_by: verifiedAddress?.verified_by || null,
    return_address_evidence: verifiedAddress?.evidence || null,
    original_return_address: verifiedAddresses?.[0]?.original_address || null,
    return_address_history: verifiedAddresses || [],
    total_pence: booking.total_pence,
    paid_pence: booking.paid_pence,
    refundable_pence: refundable,
    cancelled: !!booking.cancelled_at,
    dispatched_at: booking.dispatched_at,
    testing_completed_at: booking.testing_completed_at,
    carrier: booking.carrier,
    carrier_tracking: booking.carrier_tracking,
    carrier_url: booking.carrier_url,
    label_sent: !!booking.inbound_label,
    tracking_url: trackingUrl,
    shipments: shipments || [],
    review_request: {gate:reviewGateError?'unavailable':reviewGate, due_at:reviewDue, held:!!reviewJob?.skip_review_request, can_hold:reviewJob?.repair_outcome==='repaired', sent_at:reviewEmail?.sent_at && !reviewEmail.last_error ? reviewEmail.sent_at : null, error:reviewEmail?.last_error||null, queued:!!reviewEmail&&!reviewEmail.sent_at},
    // Customer-facing emails in an email_logs-compatible shape so the job
    // History panel can fold them into the Emails tab.
    emails: (outbox || [])
      .filter((o: any) => o.kind !== 'staff_notice')
      .map((o: any) => ({
        id: `hdmi-${o.id}`,
        subject: `PS5 HDMI Repair — ${o.kind === 'update' ? 'repair update' : String(o.kind).replace(/_/g, ' ')}`,
        template_key: `HDMI_${String(o.kind).toUpperCase()}`,
        recipient_email: booking.email,
        body_text: o.payload?.label || '',
        status: o.last_error && o.last_error.startsWith('FAILED') ? 'FAILED' : o.sent_at && !o.last_error ? 'SENT' : 'PENDING',
        error_message: o.last_error,
        sent_at: o.sent_at,
        created_at: o.created_at,
      })),
  })
}

export async function POST(
  request: NextRequest,
  { params }: { params: { jobId: string } }
) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse

  const secret = process.env.HDMI_STAFF_SECRET
  if (!secret) {
    return NextResponse.json({ error: 'HDMI refund not configured' }, { status: 503 })
  }

  const supabase = createServiceClient()
  const { data: booking, error } = await supabase
    .from('hdmi_bookings')
    .select('id,reference,cancelled_at')
    .eq('job_id', params.jobId)
    .maybeSingle()

  if (error) return NextResponse.json({ error: 'Lookup failed' }, { status: 500 })
  if (!booking) return NextResponse.json({ error: 'No HDMI booking for this job' }, { status: 404 })

  const body = await request.json().catch(() => ({}))
  const amountPence =
    typeof body.amount_pence === 'number' && body.amount_pence > 0
      ? Math.round(body.amount_pence)
      : undefined

  const result = await fetch(`${HDMI_FUNCTIONS_BASE}/hdmi-refund`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ bookingId: booking.id, amountPence }),
  })
  const payload = await result.json().catch(() => ({}))
  return NextResponse.json(payload, { status: result.status })
}
