import { NextRequest, NextResponse } from 'next/server'
import { generatePostCollectionEmail } from '@/lib/email-post-collection'
import { repairInvoiceEmail } from '@/lib/invoice-email'
import { sendEmail } from '@/lib/email'
import { getFirstName, renderSmsTemplate, safeDeviceLabel } from '@/lib/sms-template'
import { shortTrackingLink, shortReviewLink, getAppUrl } from '@/lib/utils'
import { createServiceClient, supabaseRetry, sendSms, sendViaMacroDroid, isWithinShopSendingHours } from '@/lib/resilience'
import { CUSTOMER_MESSAGE_TEMPLATES } from '@/lib/customer-message-templates'
import { canBackfillCollectionMessage, reviewRequestsAllowed, serviceAftercareMessage } from '@/lib/repair-aftercare-message'
import { normaliseUkPhoneForLookup } from '@/lib/phone-lookup'

// Allow up to 5 minutes for the cron handler (it has 30s delays between sends)
export const maxDuration = 300

/**
 * POST /api/jobs/send-collection-sms
 * Send scheduled post-collection SMS for a specific job
 * Can be called manually or by cron job
 */
export async function POST(request: NextRequest) {
  try {
    const supabase = createServiceClient()

    const body = await request.json()
    const { jobId, manual, platform } = body

    if (!jobId) {
      return NextResponse.json(
        { error: 'jobId is required' },
        { status: 400 }
      )
    }

    if (!(await isWithinShopSendingHours(supabase))) return NextResponse.json({ success: true, skipped: true, message: 'Review requests wait until the shop is open.' })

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

    if (!['COLLECTED', 'COMPLETED'].includes(job.status)) return NextResponse.json({ success: true, skipped: true, message: 'Repair is still active; collection follow-up deferred.' })

    // Retry each channel independently. A failed SMS must never resend an
    // email that already succeeded (and vice versa). Staff can still resend
    // deliberately using the existing manual override.
    const hasPhone = !!String(job.customer_phone || '').trim()
    const hasEmail = !!String(job.customer_email || '').trim()
    const shouldSendSms = hasPhone && (manual === true || !job.post_collection_sms_sent_at)
    const shouldSendEmail = hasEmail &&
      (manual === true || !job.post_collection_email_sent_at)

    if (!shouldSendSms && !shouldSendEmail) {
      return NextResponse.json({
        success: false,
        message: 'Post-collection notifications already sent',
        alreadySent: true
      })
    }

    // Check repair outcome - skip review if not fixed
    if (job.repair_outcome === 'unrepaired') {
      // Mark as sent so cron doesn't keep retrying
      await supabase.from('jobs').update({
        post_collection_sms_sent_at: new Date().toISOString(),
        post_collection_sms_delivery_status: 'SKIPPED_UNREPAIRED',
      }).eq('id', jobId)
      return NextResponse.json({
        success: false,
        message: `Review skipped - repair outcome: ${job.repair_outcome}`,
        skipped: true
      })
    }

    let includeReview = reviewRequestsAllowed(job)

    // The review link is now a single landing page that shows all platforms
    // The ref parameter is the job_ref so the page can track which platforms were clicked
    const reviewLink = shortReviewLink(job.job_ref)

    // Track which platform was requested (for app display purposes)
    const completedPlatforms: string[] = job.review_platforms_completed || []
    const PLATFORM_ORDER = ['google', 'trustpilot']
    let selectedPlatform = platform || PLATFORM_ORDER.find(p => !completedPlatforms.includes(p)) || 'google'
    if (completedPlatforms.includes(selectedPlatform)) {
      selectedPlatform = PLATFORM_ORDER.find(p => !completedPlatforms.includes(p)) || 'all_done'
    }

    if (selectedPlatform === 'all_done') includeReview = false

    const events: any[] = []
    let smsDeliveryStatus = job.post_collection_sms_delivery_status || 'SKIPPED'
    let emailDeliveryStatus = job.post_collection_email_delivery_status || 'SKIPPED'

    // Persist each channel immediately, before trying the other one. Surface
    // database errors instead of reporting a successful send with no record.
    const recordDelivery = async (updates: Record<string, unknown>) => {
      const result: any = await supabaseRetry(() =>
        supabase.from('jobs').update(updates).eq('id', jobId)
      )
      if (result.error) throw result.error
    }

    if (shouldSendSms) {
      // Get first name from customer name, with a safe fallback
      const firstName = getFirstName(job.customer_name)

      // Fetch the review SMS template (single template now, links to review landing page)
      const { data: reviewTemplate } = await supabase
        .from('sms_templates')
        .select('*')
        .eq('key', includeReview ? 'POST_COLLECTION_REVIEW' : 'POST_COLLECTION_AFTERCARE')
        .eq('is_active', true)
        .single()

      // Build SMS message from template, or fall back to hardcoded default
      let smsBody: string
      if (!includeReview) {
        smsBody = serviceAftercareMessage(job, reviewTemplate?.body)
      } else if (reviewTemplate && reviewTemplate.body) {
        smsBody = renderSmsTemplate(reviewTemplate.body, {
          first_name: firstName,
          customer_name: job.customer_name,
          device_make: job.device_make || '',
          device_model: safeDeviceLabel(job.device_make, job.device_model),
          device_summary: safeDeviceLabel(job.device_make, job.device_model),
          review_link: reviewLink,
          tracking_link: shortTrackingLink(job.short_token || job.tracking_token),
          job_ref: job.job_ref,
        })
      } else {
        // Fallback if template not in database
        smsBody = renderSmsTemplate(CUSTOMER_MESSAGE_TEMPLATES.POST_COLLECTION_REVIEW, { first_name: firstName, device_summary: safeDeviceLabel(job.device_make, job.device_model), tracking_link: shortTrackingLink(job.short_token || job.tracking_token), review_link: reviewLink })
      }

      // SMS configuration/template failures must not block an email-only retry.
      const webhookUrl = process.env.MACRODROID_WEBHOOK_URL
      if (!(await isWithinShopSendingHours(supabase))) return NextResponse.json({ success: true, skipped: true, message: 'Queued until the next allowed SMS window.' })
      const smsResult = webhookUrl && smsBody?.trim()
        ? await sendViaMacroDroid(webhookUrl, job.customer_phone, smsBody)
        : { ok: false }
      smsDeliveryStatus = smsResult.ok ? 'SENT' : 'FAILED'

      await recordDelivery({
        ...(smsResult.ok ? { post_collection_sms_sent_at: new Date().toISOString() } : {}),
        post_collection_sms_delivery_status: smsDeliveryStatus,
        post_collection_sms_body: smsBody,
        ...(includeReview ? { last_review_platform_requested: selectedPlatform } : {}),
      })
      events.push({
        job_id: jobId,
        type: 'SYSTEM',
        message: `Post-collection SMS ${smsDeliveryStatus.toLowerCase()}: ${includeReview ? `${selectedPlatform} review request and aftercare` : 'aftercare guidance (no review request)'}`,
      })
    }

    // Send email with dynamic cross-sell content
    if (shouldSendEmail) {
      let emailTemplate = generatePostCollectionEmail({
        job,
        googleReviewLink: reviewLink,
        includeReview
      })

      const invoiceEmail = await repairInvoiceEmail(supabase, job, emailTemplate)
      emailTemplate = { ...emailTemplate, ...invoiceEmail.template }
      const emailResult = await sendEmail(
        job.customer_email,
        emailTemplate.subject,
        emailTemplate.html,
        emailTemplate.text,
        invoiceEmail.attachments
      )

      emailDeliveryStatus = emailResult.success ? 'SENT' : 'FAILED'
      await recordDelivery({
        ...(emailResult.success ? { post_collection_email_sent_at: new Date().toISOString() } : {}),
        post_collection_email_delivery_status: emailDeliveryStatus,
        post_collection_email_subject: emailTemplate.subject,
        post_collection_email_body: emailTemplate.html,
      })
      events.push({
        job_id: jobId,
        type: 'SYSTEM',
        message: `Post-collection email ${emailDeliveryStatus.toLowerCase()}: Aftercare guidance${includeReview ? ' and review request' : ' (no review request)'}`,
      })
    }

    // Only log attempts made by this call; retain previous channel metadata.
    if (events.length > 0) {
      await supabase.from('job_events').insert(events)
    }

    console.log(`Post-collection notifications sent for job ${job.job_ref}: SMS=${smsDeliveryStatus}, Email=${emailDeliveryStatus}`)

    return NextResponse.json({
      success: smsDeliveryStatus === 'SENT' || emailDeliveryStatus === 'SENT',
      smsDeliveryStatus,
      emailDeliveryStatus,
      message: `Post-collection notifications sent: SMS ${smsDeliveryStatus}, Email ${emailDeliveryStatus}`
    })

  } catch (error) {
    console.error('Error sending post-collection SMS:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

/**
 * Helper function to check if current time is within allowed sending hours (8am-8pm UK time)
 * Uses UK timezone to handle BST/GMT correctly on Vercel (which runs in UTC).
 */

/**
 * Helper function to get next allowed send time if outside hours
 */
function getNextAllowedSendTime(): Date {
  const now = new Date()
  const hours = now.getHours()
  
  if (hours < 8) {
    // Before 8am - schedule for 8am today
    const next = new Date(now)
    next.setHours(8, 0, 0, 0)
    return next
  } else {
    // After 8pm - schedule for 8am tomorrow
    const next = new Date(now)
    next.setDate(next.getDate() + 1)
    next.setHours(8, 0, 0, 0)
    return next
  }
}

/**
 * Helper function to delay execution (for MacroDroid rate limiting)
 */
function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * GET /api/jobs/send-collection-sms
 * Cron endpoint to send all scheduled post-collection SMS
 * Call this every 15 minutes via Vercel Cron or external service
 */
export async function GET(request: NextRequest) {
  try {
    const supabase = createServiceClient()

    // Verify cron secret
    const cronSecret = request.headers.get('Authorization')
    if (cronSecret !== `Bearer ${process.env.CRON_SECRET}`) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      )
    }

    // Check if we're within allowed sending hours (8am-8pm UK time)
    if (!(await isWithinShopSendingHours(supabase))) {
      console.log('Automatic texts wait until the shop is open, skipping SMS send')
      return NextResponse.json({
        success: true,
        message: 'Automatic texts wait until the shop is open',
        count: 0,
        skipped: true
      })
    }

    // Retry pending SMS or an explicitly failed email. Do not backfill old
    // jobs that never had an email attempt, or retry deliberately skipped jobs.
    const { data: jobs, error } = await supabase
      .from('jobs')
      .select('id, job_ref, customer_phone, customer_name, post_collection_sms_sent_at')
      .not('post_collection_sms_scheduled_at', 'is', null)
      .or('post_collection_sms_sent_at.is.null,and(post_collection_sms_delivery_status.eq.SENT,post_collection_email_sent_at.is.null,post_collection_email_delivery_status.eq.FAILED,customer_email.not.is.null,customer_email.neq."")')
      .lte('post_collection_sms_scheduled_at', new Date().toISOString())
      .in('status', ['COLLECTED', 'COMPLETED'])
      .order('post_collection_sms_scheduled_at', { ascending: true })

    // Also get jobs with scheduled aftercare SMS that haven't been sent yet
    // Service guidance is independent of review settings.
    const { data: aftercareCandidates, error: aftercareError } = await supabase
      .from('jobs')
      .select('id, job_ref, customer_phone, customer_name, device_make, device_model, short_token, tracking_token, skip_review_request, customer_flag, repair_outcome, collected_at, closed_at, aftercare_sms_delivery_status')
      .not('aftercare_sms_scheduled_at', 'is', null)
      .is('aftercare_sms_sent_at', null)
      .lte('aftercare_sms_scheduled_at', new Date().toISOString())
      .in('status', ['COLLECTED', 'COMPLETED'])
      .or('repair_outcome.is.null,repair_outcome.eq.repaired')
      .order('aftercare_sms_scheduled_at', { ascending: true })

    const aftercareJobs = (aftercareCandidates || []).filter(canBackfillCollectionMessage)

    // Also get jobs with scheduled review reminder SMS that haven't been sent yet
    // (exclude flagged/skipped customers and unrepaired devices)
    const { data: reviewReminderJobs, error: reviewReminderError } = await supabase
      .from('jobs')
      .select('id, job_ref, customer_phone, customer_name, review_platforms_completed, review_reminder_sms_delivery_status')
      .not('review_reminder_sms_scheduled_at', 'is', null)
      .is('review_reminder_sms_sent_at', null)
      .lte('review_reminder_sms_scheduled_at', new Date().toISOString())
      .in('status', ['COLLECTED', 'COMPLETED'])
      .is('skip_review_request', false)
      .or('customer_flag.is.null,customer_flag.not.in.(sensitive,awkward)')
      .or('repair_outcome.is.null,repair_outcome.eq.repaired')
      .order('review_reminder_sms_scheduled_at', { ascending: true })

    if (error) {
      console.error('Error fetching scheduled SMS:', error)
      return NextResponse.json(
        { error: 'Failed to fetch scheduled SMS' },
        { status: 500 }
      )
    }

    if (aftercareError) {
      console.error('Error fetching aftercare SMS:', aftercareError)
    }

    if (reviewReminderError) {
      console.error('Error fetching review reminder SMS:', reviewReminderError)
    }

    if ((!jobs || jobs.length === 0) && (!aftercareJobs || aftercareJobs.length === 0) && (!reviewReminderJobs || reviewReminderJobs.length === 0)) {
      return NextResponse.json({
        success: true,
        message: 'No scheduled SMS to send',
        count: 0
      })
    }

    // Deduplicate review SMS by phone number
    const seenPhones = new Set<string>()
    const uniqueJobs = (jobs || []).filter(job => {
      // Email-only retries must not consume or be removed by SMS deduplication.
      if (job.post_collection_sms_sent_at) return true
      if (seenPhones.has(job.customer_phone)) {
        console.log(`Skipping duplicate for ${job.job_ref} - already sending to ${job.customer_phone}`)
        return false
      }
      seenPhones.add(job.customer_phone)
      return true
    })

    console.log(`Processing ${uniqueJobs.length} review SMS (${(jobs || []).length - uniqueJobs.length} duplicates filtered)`)

    const results = []

    // Send review SMS via POST handler (which also sends email)
    for (let i = 0; i < uniqueJobs.length; i++) {
      if (!(await isWithinShopSendingHours(supabase))) break
      const job = uniqueJobs[i]

      try {
        console.log(`Sending review SMS ${i + 1}/${uniqueJobs.length} for job ${job.job_ref} to ${job.customer_name}`)

        const response = await fetch(`${process.env.NEXT_PUBLIC_APP_URL || 'https://nfd-repairs-app.vercel.app'}/api/jobs/send-collection-sms`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jobId: job.id })
        })

        const result = await response.json()
        results.push({ jobRef: job.job_ref, customerName: job.customer_name, type: 'review', ...result })

        if (i < uniqueJobs.length - 1 || (aftercareJobs && aftercareJobs.length > 0) || (reviewReminderJobs && reviewReminderJobs.length > 0)) {
          console.log('Waiting 30 seconds before next SMS...')
          await delay(30000)
        }
      } catch (err) {
        console.error(`Error sending review SMS for job ${job.job_ref}:`, err)
        results.push({ jobRef: job.job_ref, customerName: job.customer_name, type: 'review', success: false, error: 'Failed to send' })
      }
    }

    // Mark any duplicate review jobs as sent
    const duplicateJobIds = (jobs || []).filter(job => !uniqueJobs.includes(job)).map(j => j.id)
    if (duplicateJobIds.length > 0) {
      await supabase
        .from('jobs')
        .update({
          post_collection_sms_sent_at: new Date().toISOString(),
          post_collection_sms_delivery_status: 'SKIPPED_DUPLICATE',
          post_collection_sms_body: 'Skipped - duplicate phone number'
        })
        .in('id', duplicateJobIds)
    }

    // Send service-only aftercare; review preferences never block repair help.
    const webhookUrl = process.env.MACRODROID_WEBHOOK_URL
    if (aftercareJobs && aftercareJobs.length > 0 && webhookUrl) {
      const { data: aftercareTemplate } = await supabase.from('sms_templates').select('body').eq('key', 'AFTERCARE_CHECKIN').eq('is_active', true).single()
      console.log(`Processing ${aftercareJobs.length} aftercare SMS`)

      for (let i = 0; i < aftercareJobs.length; i++) {
        if (!(await isWithinShopSendingHours(supabase))) break
        const job = aftercareJobs[i]

        try {
          // Terminal gate: missing or non-mobile numbers can never send —
          // mark them done instead of retrying every cron tick forever.
          const normalisedPhone = job.customer_phone
            ? normaliseUkPhoneForLookup(String(job.customer_phone))
            : null
          if (!normalisedPhone?.startsWith('+447')) {
            await supabaseRetry(() =>
              supabase
                .from('jobs')
                .update({
                  aftercare_sms_sent_at: new Date().toISOString(),
                  aftercare_sms_delivery_status: 'FAILED_NO_PHONE',
                })
                .eq('id', job.id)
            )
            await supabaseRetry(() =>
              supabase.from('job_events').insert({
                job_id: job.id,
                type: 'SYSTEM',
                message: 'Aftercare SMS not sent — no valid mobile number on file',
              } as any)
            )
            results.push({ jobRef: job.job_ref, customerName: job.customer_name, type: 'aftercare', success: false, error: 'No valid mobile number' })
            continue
          }

          const aftercareBody = serviceAftercareMessage(job, aftercareTemplate?.body)

          // Guard: don't send empty SMS to MacroDroid
          if (!aftercareBody || !aftercareBody.trim()) {
            console.error(`Aftercare SMS body is empty for job ${job.job_ref} - skipping`)
            await supabase.from('jobs').update({
              aftercare_sms_sent_at: new Date().toISOString(),
              aftercare_sms_delivery_status: 'FAILED_EMPTY_BODY',
              aftercare_sms_body: '',
            }).eq('id', job.id)
            results.push({ jobRef: job.job_ref, customerName: job.customer_name, type: 'aftercare', success: false, error: 'Empty SMS body' })
            continue
          }

          console.log(`Sending aftercare SMS ${i + 1}/${aftercareJobs.length} for job ${job.job_ref} to ${job.customer_name}`)

          if (!(await isWithinShopSendingHours(supabase))) break
          const smsResult = await sendSms(normalisedPhone, aftercareBody)

          const deliveryStatus = smsResult.ok ? 'SENT' : 'FAILED'
          const now = new Date().toISOString()
          // One retry on failure — a second failure stamps sent_at so the
          // job leaves the queue instead of re-failing every 15 minutes.
          const secondFailure =
            !smsResult.ok && job.aftercare_sms_delivery_status === 'FAILED'

          await supabaseRetry(() =>
            supabase
              .from('jobs')
              .update({
                ...(smsResult.ok || secondFailure ? { aftercare_sms_sent_at: now } : {}),
                aftercare_sms_delivery_status: deliveryStatus,
                aftercare_sms_body: aftercareBody,
              })
              .eq('id', job.id)
          )

          await supabaseRetry(() =>
            supabase.from('job_events').insert({
              job_id: job.id,
              type: 'SYSTEM',
              message: `Aftercare SMS ${smsResult.ok ? 'sent' : 'send failed'}: check-in`,
            } as any)
          )

          results.push({ jobRef: job.job_ref, customerName: job.customer_name, type: 'aftercare', success: smsResult.ok, deliveryStatus })

          if (i < aftercareJobs.length - 1 || (reviewReminderJobs && reviewReminderJobs.length > 0)) {
            console.log('Waiting 30 seconds before next SMS...')
            await delay(30000)
          }
        } catch (err) {
          console.error(`Error sending aftercare SMS for job ${job.job_ref}:`, err)
          results.push({ jobRef: job.job_ref, customerName: job.customer_name, type: 'aftercare', success: false, error: 'Failed to send' })
        }
      }
    }

    // Send review reminder SMS (only if no review link has been clicked)
    if (reviewReminderJobs && reviewReminderJobs.length > 0 && webhookUrl) {
      // Filter out jobs where the customer has already clicked a review link
      const jobsNeedingReminder = reviewReminderJobs.filter(job => {
        const clicked: string[] = job.review_platforms_completed || []
        if (clicked.length > 0) {
          console.log(`Skipping review reminder for ${job.job_ref} - already clicked review link(s): ${clicked.join(', ')}`)
          return false
        }
        return true
      })

      // Mark skipped jobs as sent (no need to remind them)
      const skippedJobIds = reviewReminderJobs.filter(job => !jobsNeedingReminder.includes(job)).map(j => j.id)
      if (skippedJobIds.length > 0) {
        await supabase
          .from('jobs')
          .update({
            review_reminder_sms_sent_at: new Date().toISOString(),
            review_reminder_sms_delivery_status: 'SKIPPED_REVIEW_CLICKED',
            review_reminder_sms_body: 'Skipped - customer already clicked a review link',
          })
          .in('id', skippedJobIds)
      }

      // Fetch the REVIEW_REMINDER template
      const { data: reminderTemplate } = await supabase
        .from('sms_templates')
        .select('*')
        .eq('key', 'REVIEW_REMINDER')
        .eq('is_active', true)
        .single()

      console.log(`Processing ${jobsNeedingReminder.length} review reminder SMS (${skippedJobIds.length} skipped - already clicked)`)

      for (let i = 0; i < jobsNeedingReminder.length; i++) {
        if (!(await isWithinShopSendingHours(supabase))) break
        const job = jobsNeedingReminder[i]

        try {
          // Terminal gate: missing or non-mobile numbers can never send —
          // mark them done instead of retrying (and logging) every cron
          // tick forever. Only +447 UK mobiles go through MacroDroid.
          const normalisedPhone = job.customer_phone
            ? normaliseUkPhoneForLookup(String(job.customer_phone))
            : null
          if (!normalisedPhone?.startsWith('+447')) {
            await supabaseRetry(() =>
              supabase
                .from('jobs')
                .update({
                  review_reminder_sms_sent_at: new Date().toISOString(),
                  review_reminder_sms_delivery_status: 'FAILED_NO_PHONE',
                })
                .eq('id', job.id)
            )
            await supabaseRetry(() =>
              supabase.from('job_events').insert({
                job_id: job.id,
                type: 'SYSTEM',
                message: 'Review reminder SMS not sent — no valid mobile number on file',
              } as any)
            )
            results.push({ jobRef: job.job_ref, customerName: job.customer_name, type: 'review_reminder', success: false, error: 'No valid mobile number' })
            continue
          }

          const firstName = getFirstName(job.customer_name)
          const reminderReviewLink = shortReviewLink(job.job_ref)
          let reminderBody: string

          if (reminderTemplate && reminderTemplate.body) {
            reminderBody = renderSmsTemplate(reminderTemplate.body, {
              first_name: firstName,
              customer_name: job.customer_name,
              review_link: reminderReviewLink,
              job_ref: job.job_ref,
            })
          } else {
            // Fallback if template not in database
            reminderBody = `Hi ${firstName},\n\nJust a quick follow-up — if you have not had a chance yet, we would really appreciate a review.\n\nIt takes 2 mins and means a lot to our small business:\n${reminderReviewLink}\n\nNFD Repairs`
          }

          // Guard: don't send empty SMS to MacroDroid
          if (!reminderBody || !reminderBody.trim()) {
            console.error(`Review reminder SMS body is empty for job ${job.job_ref} - skipping`)
            await supabase.from('jobs').update({
              review_reminder_sms_sent_at: new Date().toISOString(),
              review_reminder_sms_delivery_status: 'FAILED_EMPTY_BODY',
              review_reminder_sms_body: '',
            }).eq('id', job.id)
            results.push({ jobRef: job.job_ref, customerName: job.customer_name, type: 'review_reminder', success: false, error: 'Empty SMS body' })
            continue
          }

          console.log(`Sending review reminder SMS ${i + 1}/${jobsNeedingReminder.length} for job ${job.job_ref} to ${job.customer_name}`)

          if (!(await isWithinShopSendingHours(supabase))) break
          const smsResult = await sendSms(normalisedPhone, reminderBody)

          const deliveryStatus = smsResult.ok ? 'SENT' : 'FAILED'
          const now = new Date().toISOString()
          // Real send failures get ONE retry on the next tick — a second
          // failure stamps sent_at so the job leaves the queue instead of
          // re-failing (and re-logging) every 15 minutes forever.
          const secondFailure =
            !smsResult.ok && job.review_reminder_sms_delivery_status === 'FAILED'

          await supabaseRetry(() =>
            supabase
              .from('jobs')
              .update({
                ...(smsResult.ok || secondFailure ? { review_reminder_sms_sent_at: now } : {}),
                review_reminder_sms_delivery_status: deliveryStatus,
                review_reminder_sms_body: reminderBody,
              })
              .eq('id', job.id)
          )

          await supabaseRetry(() =>
            supabase.from('job_events').insert({
              job_id: job.id,
              type: 'SYSTEM',
              message: `Review reminder SMS ${smsResult.ok ? 'sent' : 'send failed'} (no review clicked within 5 days)`,
            } as any)
          )

          results.push({ jobRef: job.job_ref, customerName: job.customer_name, type: 'review_reminder', success: smsResult.ok, deliveryStatus })

          if (i < jobsNeedingReminder.length - 1) {
            console.log('Waiting 30 seconds before next SMS...')
            await delay(30000)
          }
        } catch (err) {
          console.error(`Error sending review reminder SMS for job ${job.job_ref}:`, err)
          results.push({ jobRef: job.job_ref, customerName: job.customer_name, type: 'review_reminder', success: false, error: 'Failed to send' })
        }
      }
    }

    return NextResponse.json({
      success: true,
      reviewCount: uniqueJobs.length,
      aftercareCount: aftercareJobs?.length || 0,
      reviewReminderCount: reviewReminderJobs?.length || 0,
      duplicatesSkipped: (jobs || []).length - uniqueJobs.length,
      results
    })

  } catch (error) {
    console.error('Error in cron job:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
