import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { reviewRequestsAllowed } from '@/lib/repair-aftercare-message'
import { requireStaffOrCron } from '@/lib/api-auth'
import { isUkLandline } from '@/lib/landline-contact'

export const maxDuration = 300;

/**
 * POST /api/jobs/schedule-collection-sms
 * Called when job status changes to COLLECTED or COMPLETED.
 *
 * 1. Schedules a collection follow-up (with optional review request) for 6pm (via cron GET handler on send-collection-sms)
 * 2. Keeps separate aftercare check-ins manual-only
 * 3. Schedules review reminder SMS for 5 days later (only sent if no review clicked)
 * 4. Schedules post-collection email for same evening as SMS
 */
export async function POST(request: NextRequest) {
  const authResponse = await requireStaffOrCron(request)
  if (authResponse) return authResponse

  try {
    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )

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

    if (!['COLLECTED', 'COMPLETED'].includes(job.status)) return NextResponse.json({ success: true, skipped: true, message: 'Repair is still active' })

    const includeReview = reviewRequestsAllowed(job)

    // Check repair outcome - skip all post-collection SMS if not fixed
    if (job.repair_outcome === 'unrepaired') {
      console.log(`Post-collection SMS skipped - device not fixed: ${job.job_ref}`)
      await supabase.from('job_events').insert({
        job_id: jobId, type: 'SYSTEM',
        message: 'Collection follow-up skipped - device was not fixed'
      })
      return NextResponse.json({ success: true, message: 'Skipped - device not fixed', skipped: true })
    }

    const eventMessages: string[] = []
    const landline = isUkLandline(job.customer_phone)
    if (landline) eventMessages.push('Post-collection SMS skipped for landline')

    // 1. Schedule review SMS for 6pm evening (if not already scheduled or sent)
    // The cron GET handler on send-collection-sms will pick it up and send it.
    // Sending in the evening catches people when they're relaxed and sat down.
    if (!landline && !job.post_collection_sms_scheduled_at && !job.post_collection_sms_sent_at) {
      const reviewTime = calculateReviewSMSTime()
      await supabase
        .from('jobs')
        .update({ post_collection_sms_scheduled_at: reviewTime.toISOString() })
        .eq('id', jobId)
      eventMessages.push(`Collection follow-up scheduled for ${reviewTime.toLocaleString()}`)
    } else if (job.post_collection_sms_sent_at) {
      eventMessages.push('Collection follow-up already sent')
    }

    // Schedule remaining follow-up SMS and email
    const updates: Record<string, string> = {}

    // 2. Aftercare SMS is now manual-only (triggered via button on job page)
    // No automatic scheduling — too many messages were being sent

    // 3. Schedule review reminder SMS for 5 days later (if not already scheduled)
    if (!landline && includeReview && !job.review_reminder_sms_scheduled_at && !job.review_reminder_sms_sent_at) {
      const reviewReminderTime = calculateReviewReminderTime()
      updates.review_reminder_sms_scheduled_at = reviewReminderTime.toISOString()
      eventMessages.push(`Review reminder scheduled for ${reviewReminderTime.toLocaleString()}`)
    }

    // 4. Schedule email for same evening as SMS (if not already scheduled)
    if (!job.post_collection_email_scheduled_at) {
      const emailTime = calculateEmailTime()
      updates.post_collection_email_scheduled_at = emailTime.toISOString()
    }

    // Apply all scheduled updates in one call
    if (Object.keys(updates).length > 0) {
      await supabase.from('jobs').update(updates).eq('id', jobId)
    }

    await supabase.from('job_events').insert({
      job_id: jobId, type: 'SYSTEM',
      message: eventMessages.join('. ')
    })

    return NextResponse.json({
      success: true,
      message: landline ? 'Landline — post-collection SMS skipped' : 'Post-collection SMS scheduled',
      aftercareScheduledAt: updates.aftercare_sms_scheduled_at || null,
      reviewReminderScheduledAt: updates.review_reminder_sms_scheduled_at || null,
    })

  } catch (error) {
    console.error('Error in schedule-collection-sms:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

/**
 * Calculate when to send the initial review SMS — 6pm evening.
 * If it's already past 6pm, schedule for 6pm tomorrow (too late to text tonight).
 * Uses UK time to handle BST correctly.
 */
function calculateReviewSMSTime(): Date {
  const now = new Date()
  const reviewTime = new Date(now)

  // Get current hour in UK time
  const ukHour = parseInt(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    hour: 'numeric',
    hour12: false,
  }).format(now), 10)

  if (ukHour >= 18) {
    // Already past 6pm UK — schedule for 6pm tomorrow
    reviewTime.setDate(reviewTime.getDate() + 1)
  }
  // Set to 18:00 UK time. During BST that's 17:00 UTC, during GMT that's 18:00 UTC.
  // We calculate the UTC offset by comparing the UK hour to the UTC hour.
  const utcHour = now.getUTCHours()
  const offset = ukHour >= utcHour ? ukHour - utcHour : 24 - utcHour + ukHour
  reviewTime.setUTCHours(18 - offset, 0, 0, 0)

  // If the calculated time is still in the past (edge case), push to tomorrow
  if (reviewTime.getTime() <= now.getTime()) {
    reviewTime.setDate(reviewTime.getDate() + 1)
  }

  return reviewTime
}

/**
 * Calculate when to send aftercare SMS (3 days from now, within 8am-8pm)
 */
function calculateAftercareTime(): Date {
  const now = new Date()
  const aftercare = new Date(now)

  // Fixed at 3 days
  aftercare.setDate(aftercare.getDate() + 3)

  // Randomize between 10am-2pm for natural spread
  const randomHour = 10 + Math.floor(Math.random() * 4)
  const randomMinute = Math.floor(Math.random() * 60)
  aftercare.setHours(randomHour, randomMinute, 0, 0)

  // Guardrail: ensure within 8am-8pm
  const hour = aftercare.getHours()
  if (hour < 8) {
    aftercare.setHours(8, 0, 0, 0)
  } else if (hour >= 20) {
    aftercare.setHours(10, 0, 0, 0)
  }

  return aftercare
}

/**
 * Calculate when to send review reminder SMS (5 days from now, within 8am-8pm)
 * Only sent if customer hasn't clicked any review link by then
 */
function calculateReviewReminderTime(): Date {
  const now = new Date()
  const reminder = new Date(now)

  // Fixed at 5 days
  reminder.setDate(reminder.getDate() + 5)

  // Randomize between 10am-2pm for natural spread
  const randomHour = 10 + Math.floor(Math.random() * 4)
  const randomMinute = Math.floor(Math.random() * 60)
  reminder.setHours(randomHour, randomMinute, 0, 0)

  // Guardrail: ensure within 8am-8pm
  const hour = reminder.getHours()
  if (hour < 8) {
    reminder.setHours(8, 0, 0, 0)
  } else if (hour >= 20) {
    reminder.setHours(10, 0, 0, 0)
  }

  return reminder
}

/**
 * Calculate when to send post-collection email — same evening as SMS, 7pm.
 * Email goes out slightly after the SMS so the customer has already seen the text.
 */
function calculateEmailTime(): Date {
  const now = new Date()
  const emailTime = new Date(now)
  const hour = now.getHours()

  if (hour >= 20) {
    // After 8pm — schedule for 7pm tomorrow
    emailTime.setDate(emailTime.getDate() + 1)
    emailTime.setHours(19, 0, 0, 0)
  } else {
    // Before 8pm — schedule for 7pm today
    emailTime.setHours(19, 0, 0, 0)
  }

  return emailTime
}
