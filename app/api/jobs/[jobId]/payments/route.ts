import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { requireStaffUser } from '@/lib/api-auth'

/**
 * GET /api/jobs/[jobId]/payments
 *
 * Payment ledger for a job — who paid, what for, when and its status.
 * The payments table is service-role only, so the staff job page reads it
 * through here. Includes payments taken against the source enquiry before
 * it was converted (deposits are commonly paid at enquiry stage).
 */
export async function GET(
  request: NextRequest,
  { params }: { params: { jobId: string } }
) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse

  const supabase = createServiceClient()
  const jobId = params.jobId

  // Postal checkout uses its own verified Stripe ledger, not the shop payments table.
  const {data:job,error:jobError}=await supabase.from('jobs').select('source').eq('id',jobId).maybeSingle()
  if(jobError)return NextResponse.json({error:'Could not load job'},{status:500})
  if(job?.source==='hdmi_repair_uk'){
    const {data:booking,error:bookingError}=await supabase.from('hdmi_bookings').select('id,email,paid_pence,total_pence').eq('job_id',jobId).maybeSingle()
    if(bookingError||!booking)return NextResponse.json({error:'Could not load postal booking'},{status:500})
    const {data:ledger,error:ledgerError}=await supabase.from('hdmi_payments').select('session_id,kind,amount_pence,refunded_pence,created_at').eq('booking_id',booking.id).order('created_at',{ascending:false})
    if(ledgerError)return NextResponse.json({error:'Could not load postal payments'},{status:500})
    const payments=(ledger||[]).flatMap(p=>{
      const kind=p.kind==='initial'?'postal_initial':p.kind==='balance'?'postal_balance':'postal_extra'
      const base={kind,currency:'gbp',customer_email:booking.email,created_at:p.created_at,paid_at:p.created_at}
      const net=Math.max(0,p.amount_pence-(p.refunded_pence||0))
      return [
        ...(net>0?[{...base,id:'postal-'+p.session_id,status:'paid',amount_pence:net,description:'Verified postal Stripe payment'}]:[]),
        ...((p.refunded_pence||0)>0?[{...base,id:'postal-refund-'+p.session_id,status:'refunded',amount_pence:p.refunded_pence,description:'Verified postal Stripe refund; timestamp shown is original payment time'}]:[])
      ]
    })
    return NextResponse.json({payments,postalPayment:{paid:booking.paid_pence,total:booking.total_pence}})
  }

  const { data: srcEnquiry } = await supabase
    .from('enquiries')
    .select('enquiry_ref')
    .eq('converted_job_id', jobId)
    .maybeSingle()

  const { data: payments, error } = await supabase
    .from('payments')
    .select('id, kind, status, amount_pence, currency, description, customer_email, paid_at, created_at')
    .or(
      srcEnquiry
        ? `job_id.eq.${jobId},enquiry_ref.eq.${srcEnquiry.enquiry_ref}`
        : `job_id.eq.${jobId}`
    )
    .order('created_at', { ascending: false })

  if (error) {
    console.error('[job payments] query failed:', error)
    return NextResponse.json({ error: 'Could not load payments' }, { status: 500 })
  }

  return NextResponse.json({ payments: payments || [] })
}
