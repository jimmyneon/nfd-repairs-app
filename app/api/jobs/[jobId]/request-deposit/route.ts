import { isPostalRepair, POSTAL_CONTACT_MESSAGE } from '@/lib/postal-repair'
import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { getFirstName, renderSmsTemplate, safeDeviceLabel } from '@/lib/sms-template'
import { repairPaymentLink, shortTrackingLink, getAppUrl } from '@/lib/utils'
import { requireStaffUser } from '@/lib/api-auth'
import { sendSms, isSmsConfigured } from '@/lib/resilience'

export async function POST(
  request: NextRequest,
  { params }: { params: { jobId: string } }
) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse

  const supabase = createServiceClient()

  try {
    const { jobId } = params
    const body = await request.json().catch(() => ({}))
    const depositAmount = body.deposit_amount ? parseFloat(body.deposit_amount) : null

    // Get the job
    const { data: job, error: jobError } = await supabase
      .from('jobs')
      .select('*')
      .eq('id', jobId)
      .single()

    if (jobError || !job) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    }
    if (isPostalRepair(job)) return NextResponse.json({ error: POSTAL_CONTACT_MESSAGE }, { status: 409 })


    // Idempotency: don't send a deposit request if it's already been received
    if (job.deposit_received || job.payment_received) {
      return NextResponse.json({
        error: 'Deposit has already been received — no need to request again',
        deposit_received: true,
      }, { status: 409 })
    }

    // Use provided amount, or existing job amount, or default
    const finalDepositAmount = depositAmount || job.deposit_amount || 20.00

    // Update job status to AWAITING_DEPOSIT and save deposit amount
    const { error: updateError } = await supabase
      .from('jobs')
      .update({
        status: 'AWAITING_DEPOSIT',
        status_changed_at: new Date().toISOString(),
        deposit_requested_at: new Date().toISOString(),
        deposit_required: true,
        deposit_amount: finalDepositAmount,
        updated_at: new Date().toISOString(),
      })
      .eq('id', jobId)

    if (updateError) {
      return NextResponse.json({ error: 'Failed to request deposit' }, { status: 500 })
    }

    // Create synthetic event for deposit request
    const { error: eventError } = await supabase
      .from('job_events')
      .insert({
        job_id: jobId,
        event_type: 'DEPOSIT_REQUESTED',
        event_data: {
          deposit_amount: finalDepositAmount,
        },
        created_at: new Date().toISOString(),
      })

    if (eventError) {
      console.error('Failed to create deposit request event:', eventError)
    }

    // Send SMS using DEPOSIT_REQUEST template from database
    try {
      const firstName = getFirstName(job.customer_name)
      const trackingUrl = shortTrackingLink(job.short_token || job.tracking_token)
      // Per-job pay page — detects deposit vs balance and creates a
      // Stripe Checkout session on demand (card + Klarna where eligible).
      // Stable link, unlike a raw Stripe session URL which expires.
      const depositUrl = repairPaymentLink(job)
      const depositAmount = finalDepositAmount.toFixed(2)

      // Fetch template from database
      const { data: template } = await supabase
        .from('sms_templates')
        .select('*')
        .eq('key', 'DEPOSIT_REQUEST')
        .eq('is_active', true)
        .single()

      let smsMessage: string
      if (template) {
        smsMessage = renderSmsTemplate(template.body, {
          first_name: firstName,
          customer_name: job.customer_name || '',
          device_make: job.device_make || '',
          device_model: safeDeviceLabel(job.device_make, job.device_model),
          device_summary: safeDeviceLabel(job.device_make, job.device_model),
          deposit_amount: depositAmount,
          deposit_link: depositUrl,
          tracking_link: trackingUrl,
          job_ref: job.job_ref,
        })
      } else {
        // Fallback if template not in database — concise, explains why deposit is needed
        smsMessage = `Hi ${firstName}!\n\nWe need to order parts for your ${job.device_model || 'device'} repair.\n\nTo get the order started, could you please arrange a £${depositAmount} deposit?\n\nThe deposit comes off your total. Or pay in full by card or Klarna where eligible. With a deposit, the remaining balance is payable by cash or card on collection.\n\nYou can choose here:\n${depositUrl}\n\nPayment is confirmed automatically.\n\nNFD Repairs`
      }

      if (job.customer_phone && String(job.customer_phone).trim()) {
        if (isSmsConfigured()) {
          await sendSms(job.customer_phone, smsMessage)
          await supabase.from('job_events').insert({
            job_id: jobId,
            type: 'SYSTEM',
            message: 'Deposit request SMS sent to customer',
          })
        } else {
          console.error('MACRODROID_WEBHOOK_URL not configured')
        }
      } else {
        console.log(`Job ${job.job_ref} has no phone number — deposit SMS skipped`)
      }
    } catch (smsError) {
      console.error('Failed to send deposit SMS:', smsError)
    }

    // Email-only customers still need the deposit request and payment link.
    // STATUS_UPDATE uses the same AWAITING_DEPOSIT job data and now falls
    // back to email when SMS is the configured channel but no phone exists.
    if (job.customer_email && !String(job.customer_phone || '').trim()) {
      try {
        const appUrl = getAppUrl()
        const emailResponse = await fetch(`${appUrl}/api/email/send`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${process.env.CRON_SECRET}`,
          },
          body: JSON.stringify({
            jobId,
            type: 'STATUS_UPDATE',
          }),
        })
        if (!emailResponse.ok) {
          console.error('Failed to send deposit email:', await emailResponse.text())
        }
      } catch (emailError) {
        console.error('Failed to send deposit email:', emailError)
      }
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error requesting deposit:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

