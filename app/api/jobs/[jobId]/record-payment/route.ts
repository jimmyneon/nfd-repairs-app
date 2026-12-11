import { jobPaymentState } from '@/lib/job-payment-state'
import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { requireStaffUser } from '@/lib/api-auth'

export const dynamic = 'force-dynamic'

/**
 * POST /api/jobs/[jobId]/record-payment { amount: number (pounds) }
 *
 * Staff tool: record money taken in the shop (cash or card machine) toward
 * the repair balance. Writes a 'paid' row to the payments ledger so the
 * running balance, online pay links and collection messages all account
 * for it — the Stripe checkout then only ever charges what's left.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { jobId: string } }
) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse

  const supabase = createServiceClient()

  try {
    const body = await request.json().catch(() => null)
    const amountPence = Math.round(Number(body?.amount) * 100)
    if (!Number.isFinite(amountPence) || amountPence <= 0) {
      return NextResponse.json({ error: 'Enter a valid amount' }, { status: 400 })
    }

    const { data: job, error: jobError } = await supabase
      .from('jobs')
      .select('*')
      .eq('id', params.jobId)
      .single()

    if (jobError || !job) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    }

    if (job.payment_received) {
      return NextResponse.json(
        { error: 'This repair is already paid in full', already_paid: true },
        { status: 409 }
      )
    }

    // What has already been paid — on this job and its source enquiry.
    const { data: srcEnquiry, error: enquiryError } = await supabase
      .from('enquiries')
      .select('enquiry_ref')
      .eq('converted_job_id', job.id)
      .maybeSingle()
    if (enquiryError) throw enquiryError
    const { data: paidRows, error: paidErr } = await supabase
      .from('payments')
      .select('amount_pence, kind')
      .or(
        srcEnquiry
          ? `job_id.eq.${job.id},enquiry_ref.eq.${srcEnquiry.enquiry_ref}`
          : `job_id.eq.${job.id}`
      )
      .eq('status', 'paid')
    if (paidErr) throw paidErr

    const state = jobPaymentState(job, paidRows || [])
    if (!(state.total > 0)) {
      return NextResponse.json(
        { error: 'Set the repair price before taking payment' },
        { status: 409 }
      )
    }
    if (amountPence > state.balance) {
      return NextResponse.json(
        {
          error: `Only £${(state.balance / 100).toFixed(2)} left to pay on this job`,
          balance_pence: state.balance,
        },
        { status: 409 }
      )
    }

    const now = new Date().toISOString()
    const { error: insertError } = await supabase.from('payments').insert({
      // Manual payments have no Stripe session — a unique placeholder keeps
      // the NOT NULL/UNIQUE session id satisfied and marks it as in-shop.
      stripe_session_id: `manual_${crypto.randomUUID()}`,
      kind: 'job_payment',
      job_id: job.id,
      amount_pence: amountPence,
      customer_name: job.customer_name ?? null,
      customer_phone: job.customer_phone ?? null,
      customer_email: job.customer_email ?? null,
      description: `Payment of £${(amountPence / 100).toFixed(2)} — recorded in shop`,
      status: 'paid',
      paid_at: now,
      metadata: { manual: true },
    })
    if (insertError) throw insertError

    const newPaid = state.paid + amountPence
    const fullyPaid = newPaid >= state.total
    const balancePence = Math.max(state.total - newPaid, 0)

    if (fullyPaid) {
      const { error: paidUpdateError } = await supabase
        .from('jobs')
        .update({
          payment_received: true,
          ...(job.deposit_required
            ? { deposit_received: true, deposit_received_at: now }
            : {}),
          updated_at: now,
        })
        .eq('id', job.id)
      if (paidUpdateError) throw paidUpdateError
    }

    await supabase.from('job_events').insert({
      job_id: job.id,
      type: 'NOTE',
      message: fullyPaid
        ? `£${(amountPence / 100).toFixed(2)} received in shop — repair paid in full`
        : `Part payment of £${(amountPence / 100).toFixed(2)} received in shop — £${(balancePence / 100).toFixed(2)} remaining`,
      metadata: { amount_pence: amountPence, source: 'staff_manual' },
    } as any)

    return NextResponse.json({
      success: true,
      paid_pence: newPaid,
      balance_pence: balancePence,
      fully_paid: fullyPaid,
    })
  } catch (error) {
    console.error('Error recording manual payment:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
