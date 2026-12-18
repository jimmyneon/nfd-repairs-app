import { NextRequest, NextResponse } from 'next/server'
import { serviceAftercareMessage } from '@/lib/repair-aftercare-message'
import { createServiceClient, supabaseRetry, sendSms } from '@/lib/resilience'
import { sendEmail } from '@/lib/email'
import { escapeHtml } from '@/lib/invoice-template'
import { requireStaffOrCron } from '@/lib/api-auth'

export const maxDuration = 300;

/**
 * POST /api/jobs/send-aftercare-sms
 * Manually send an aftercare check-in SMS for a specific job.
 * This is triggered by the "Aftercare" button on the job detail page.
 * Unlike the old automatic scheduling, this is opt-in only.
 */
export async function POST(request: NextRequest) {
  const authResponse = await requireStaffOrCron(request)
  if (authResponse) return authResponse

  try {
    const supabase = createServiceClient()

    const { jobId } = await request.json()

    if (!jobId) {
      return NextResponse.json(
        { error: 'jobId is required' },
        { status: 400 }
      )
    }

    // Get job details
    const { data: job, error: jobError } = await supabase
      .from('jobs')
      .select('*')
      .eq('id', jobId)
      .single()

    if (jobError || !job) {
      return NextResponse.json(
        { error: 'Job not found' },
        { status: 404 }
      )
    }

    // Postal HDMI jobs are emailed by ps5hdmirepair.co.uk — never NFD-texted.
    if (job.source === 'hdmi_repair_uk') {
      return NextResponse.json({ success: true, skipped: true, message: 'Postal HDMI job — customer comms handled by email via ps5hdmirepair.co.uk' })
    }

    if (!['COLLECTED', 'COMPLETED'].includes(job.status)) return NextResponse.json({ success: true, skipped: true, message: 'Repair is still active; aftercare is available after collection.' })

    // Check if already sent
    if (job.aftercare_sms_sent_at) {
      return NextResponse.json({
        success: false,
        message: 'Aftercare SMS already sent for this job',
        alreadySent: true
      })
    }

    // Check repair outcome - skip if not fixed
    if (job.repair_outcome === 'unrepaired') {
      return NextResponse.json({
        success: false,
        message: 'Aftercare skipped - device was not fixed',
        skipped: true
      })
    }

    const { data: template } = await supabase.from('sms_templates').select('body').eq('key', 'AFTERCARE_CHECKIN').eq('is_active', true).single()
    const aftercareBody = serviceAftercareMessage(job, template?.body)
    const aftercareHtml = `<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:20px;"><p style="white-space:pre-line;">${escapeHtml(aftercareBody)}</p></div>`

    // Guard: don't send empty SMS
    if (!aftercareBody || !aftercareBody.trim()) {
      console.error(`Aftercare SMS body is empty for job ${job.job_ref} - not sending`)
      return NextResponse.json(
        { error: 'SMS body is empty - template may be missing or malformed' },
        { status: 500 }
      )
    }

    const hasPhone = !!String(job.customer_phone || '').trim()
    const hasEmail = !!String(job.customer_email || '').trim()
    const now = new Date().toISOString()

    if (!hasPhone && !hasEmail) {
      return NextResponse.json(
        { error: 'No phone number or email address on this job' },
        { status: 400 }
      )
    }

    let deliveryStatus = 'FAILED'
    let channel: 'sms' | 'email' = hasPhone ? 'sms' : 'email'

    if (hasPhone) {
      console.log(`Sending manual aftercare SMS for job ${job.job_ref} to ${job.customer_phone}`)
      const smsResult = await sendSms(job.customer_phone, aftercareBody)
      deliveryStatus = smsResult.ok ? 'SENT' : 'FAILED'
    } else {
      const emailResult = await sendEmail(
        job.customer_email,
        `How is your repair going? - ${job.job_ref}`,
        aftercareHtml,
        aftercareBody
      )
      deliveryStatus = emailResult.success ? 'SENT' : 'FAILED'

      await supabase.from('email_logs').insert({
        job_id: jobId,
        template_key: 'AFTERCARE_CHECKIN',
        recipient_email: job.customer_email,
        subject: `How is your repair going? - ${job.job_ref}`,
        body_text: aftercareBody,
        body_html: aftercareHtml,
        status: deliveryStatus,
        sent_at: deliveryStatus === 'SENT' ? now : null,
      })
    }

    await supabaseRetry(() =>
      supabase
        .from('jobs')
        .update({
          ...(deliveryStatus === 'SENT' ? { aftercare_sms_sent_at: now } : {}),
          aftercare_sms_delivery_status: deliveryStatus,
          aftercare_sms_body: aftercareBody,
        })
        .eq('id', jobId)
    )

    await supabaseRetry(() =>
      supabase.from('job_events').insert({
        job_id: jobId,
        type: 'SYSTEM',
        message: `Aftercare ${channel} ${deliveryStatus.toLowerCase()}: check-in sent manually`,
      } as any)
    )

    return NextResponse.json({
      success: deliveryStatus === 'SENT',
      deliveryStatus,
      channel,
      message: `Aftercare ${channel} ${deliveryStatus.toLowerCase()}`
    })

  } catch (error) {
    console.error('Error sending aftercare SMS:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
