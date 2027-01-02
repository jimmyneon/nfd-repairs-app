import { waitUntil } from '@vercel/functions'
import { sendStaffWebPush, type StaffPushAlert } from '@/lib/staff-web-push'
import { isPostalRepair } from '@/lib/postal-repair'
import { partsPaymentMessage } from '@/lib/parts-payment-message'
import { describeUpcomingSpecial, effectiveWeek, hoursStatus, loadHoursConfig, noticeActive, type HoursConfig } from '@/lib/opening-hours'
import { NextRequest, NextResponse } from 'next/server'
import { createClient, SupabaseClient } from '@supabase/supabase-js'
import { detectQuoteAcceptance } from '@/lib/quote-acceptance-detector'
import { sendSms, isSmsConfigured } from '@/lib/resilience'
import { getFirstName, safeDeviceLabel } from '@/lib/sms-template'
import { shortTrackingLink, shortHoursLink } from '@/lib/utils'
import { getTurnaroundEstimate, getShortEta, calculateWorkloadFromJobs, type WorkloadInfo } from '@/lib/tracking-utils'
import { SHOP_INFO } from '@/lib/constants'
import { normaliseUkPhoneForLookup, phoneLookupFilter } from '@/lib/phone-lookup'
import { linkOpenEnquiriesToJob } from '@/lib/enquiry-linking'


// Push only after the existing inbound SMS deduplication and routing.
// Keep customer message contents out of lock-screen notifications.
function notifyStaffSms(db: SupabaseClient<any, any, any>, phone: string, type: string, title: string, opts: { jobId?: string; enquiryId?: string; url?: string } = {}) {
  if (!process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return
  const number = normaliseUkPhoneForLookup(phone)
  const params = new URLSearchParams({ phone: number })
  if (opts.jobId) params.set('job', opts.jobId)
  if (opts.enquiryId) params.set('enquiry', opts.enquiryId)
  const alert: StaffPushAlert = { title, body: 'Open the repair app to review the message.', type,
    url: opts.url || '/app/messages?' + params.toString(), jobId: opts.jobId, tag: 'sms-' + number + '-' + type }
  waitUntil(sendStaffWebPush(db, alert).catch(() => {}))
}

/**
 * POST /api/sms/reply
 *
 * Handle inbound SMS replies from MacroDroid. Routing priority:
 *
 *   1. Active repair_quote enquiry by phone → check priced quote readiness first
 *      - Personalised quote pending → hold for staff, never invite acceptance
 *      - Priced quote available → run quote-acceptance detector
 *      - High-confidence "yes"  → auto-convert enquiry to job + text customer
 *      - Medium ("ok", "thanks") → send "Reply YES to confirm" prompt
 *      - High-confidence "no"   → mark enquiry rejected + polite close-out
 *      - Unclear                → log as note on enquiry for staff review
 *
 *   2. Active job by phone → log reply as a NOTE in job_events
 *
 *   3. Open warranty ticket by phone → update/create ticket (existing behaviour)
 *
 *   4. No match → log orphan reply + create a staff notification
 *
 * Expected payload: { phone, message, timestamp?, threadId? }
 */
export async function POST(request: NextRequest) {
  try {
    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    )

    // Support both JSON and form-encoded payloads (MacroDroid sends form-encoded)
    let body: any
    const contentType = request.headers.get('content-type') || ''
    if (contentType.includes('application/json')) {
      body = await request.json()
    } else {
      const formData = await request.formData()
      body = Object.fromEntries(formData.entries())
    }

    // Normalise field names: MacroDroid may send 'From'/'Body' or 'phone'/'message'
    const phone = body.phone || body.From || body.from || body.number || body.Number
    const message = body.message || body.Body || body.body || body.text || body.Text
    const timestamp = body.timestamp || body.Timestamp || body.ts || body.MessageSid || body.messageSid
    const threadId = body.threadId || body.thread_id || body.ThreadId

    if (!phone || !message) {
      return NextResponse.json(
        { error: 'Missing phone or message' },
        { status: 400 }
      )
    }

    console.log(`[sms/reply] === INBOUND SMS ===`)
    console.log(`[sms/reply] Raw phone: "${phone}"`)
    console.log(`[sms/reply] Message: "${message.substring(0, 120)}"`)
    console.log(`[sms/reply] Timestamp: ${timestamp || 'none'}`)
    console.log(`[sms/reply] ThreadId: ${threadId || 'none'}`)
    console.log(`[sms/reply] Source: ${body.source || 'unknown'}`)

    // Ignore alphanumeric/short-code senders such as banks and delivery
    // services. They are not reply-capable customer mobile numbers and must
    // never receive first-text welcome messages.
    const senderDigits = String(phone).replace(/\D/g, '')
    if (senderDigits.length < 7) {
      console.log(`[sms/reply] Ignored non-customer sender: "${phone}"`)
      return NextResponse.json({
        success: true,
        ignored: true,
        reason: 'NON_CUSTOMER_SENDER',
      })
    }

    // ------------------------------------------------------------------
    // Deduplication: during dual-running (MacroDroid + relay), the same
    // customer reply may arrive via both transports. Skip if we've seen
    // the same (phone, body) in the last 10 minutes.
    // ------------------------------------------------------------------
    const crypto = require('crypto')
    const dedupPhone = normaliseUkPhoneForLookup(phone)
    const bodyHash = crypto.createHash('md5').update(message.substring(0, 500)).digest('hex')
    try {
      const { error: dedupInsertError } = await supabase
        .from('inbound_dedup')
        .insert({
          phone: dedupPhone,
          body_hash: bodyHash,
        })
      // If the insert fails with a unique constraint violation, it's a duplicate
      if (dedupInsertError && dedupInsertError.code === '23505') {
        console.log(`[sms/reply] Duplicate inbound from ${phone} — already processed`)
        return NextResponse.json({
          success: true,
          duplicate: true,
          reason: 'Duplicate inbound — already processed in last 10 minutes',
        })
      }
      // Other errors (e.g. table doesn't exist yet) — don't block processing
      if (dedupInsertError && dedupInsertError.code !== '23505') {
        console.warn('[sms/reply] Dedup table not available, continuing without dedup:', dedupInsertError.message)
      }
    } catch (dedupErr) {
      console.warn('[sms/reply] Dedup check failed, continuing:', dedupErr)
    }

    // Guard: ignore SMS from the shop's own number. When the app sends a
    // text to the shop phone (e.g. a test or a job booked under the shop
    // number), the "Sms to ai" macro forwards it back here. Processing it
    // would create ghost inbound messages and potential reply loops.
    const normalisedForSelfCheck = normaliseUkPhoneForLookup(phone)
    const shopNormalised = normaliseUkPhoneForLookup(SHOP_INFO.phone)
    if (normalisedForSelfCheck === shopNormalised) {
      console.log(`[sms/reply] Ignored self-text from shop's own number (${phone})`)
      return NextResponse.json({
        success: true,
        ignored: true,
        reason: 'SHOP_OWN_NUMBER',
        message: 'Inbound SMS from shop\'s own number ignored (self-text loop prevention)',
      })
    }

    // Match the entire number across UK prefixes, spaces and punctuation.
    const phoneFilter = phoneLookupFilter(phone)

    // -----------------------------------------------------------------------
    // 1. Check for an active repair_quote enquiry
    //    BUT: if the message is clearly a status/update/collection query
    //    (not a quote acceptance), and the customer also has a job, route
    //    to the job handler instead. This prevents "can I pick it up?" from
    //    being swallowed by the enquiry handler when they have an active repair.
    // -----------------------------------------------------------------------
    const { data: enquiries, error: enquiryLookupError } = await supabase
      .from('enquiries')
      .select('*')
      .eq('enquiry_type', 'repair_quote')
      .in('status', ['pending', 'approved', 'more_info_requested', 'rejected'])
      .filter('customer_phone', phoneFilter.operator, phoneFilter.value)
      .order('created_at', { ascending: false })
      .limit(1)

    const activeEnquiry = enquiries?.[0]
    console.log(`[sms/reply] Enquiry lookup: ${activeEnquiry ? `found ${activeEnquiry.enquiry_ref} (${activeEnquiry.status})` : 'none'}`)

    // -----------------------------------------------------------------------
    // 2. Look up jobs BEFORE deciding whether the enquiry handler runs.
    //    A job the customer already has (e.g. created manually by staff while
    //    an old enquiry stayed open) supersedes a stale open enquiry — the
    //    enquiry gets linked to the job instead of auto-converting into a
    //    duplicate job.
    // -----------------------------------------------------------------------
    const { data: jobs, error: jobLookupError } = await supabase
      .from('jobs')
      .select('id, job_ref, customer_name, customer_phone, status, source, device_make, device_model, issue, tracking_token, short_token, review_platforms_completed, device_in_shop, created_at, updated_at, quote_request_id, parts_required, requires_parts_order, awaiting_device_followup_at, booking_expiry_notice_attempted_at, booking_keep_open_at')
      .filter('customer_phone', phoneFilter.operator, phoneFilter.value)
      .neq('status', 'CANCELLED')
      .order('created_at', { ascending: false })
      .limit(10)

    // A database failure is NOT evidence that the customer has no repair.
    // Alert staff rather than send an incorrect orphan/first-text response.
    if (enquiryLookupError || jobLookupError) {
      console.error('[sms/reply] Customer lookup failed:', enquiryLookupError || jobLookupError)
      const { error: notificationError } = await supabase.from('notifications').insert({
        type: 'ORPHAN_SMS',
        title: 'Customer SMS lookup failed',
        body: `From ${phone}: ${message.substring(0, 120)}${message.length > 120 ? '...' : ''}`,
        is_read: false,
      } as any)
      if (notificationError) throw notificationError
      notifyStaffSms(supabase, phone, 'ORPHAN_SMS', 'Customer SMS needs review')
      return NextResponse.json({ success: true, routed_to: 'lookup_error', sms_sent: false })
    }

    const job = pickBestJob(jobs)
    if (isPostalRepair(job)) {
      await supabase.from('job_events').insert({ job_id: job.id, type: 'CUSTOMER_SMS', message: message.substring(0, 500) })
      await supabase.from('notifications').insert({ type: 'CUSTOMER_REPLY', title: `Postal repair message: ${job.job_ref}`, body: 'Reply by PS5 HDMI email only: ' + message.substring(0, 120), job_id: job.id, is_read: false })
      notifyStaffSms(supabase, phone, 'CUSTOMER_REPLY', 'Postal repair message', { jobId: job.id, url: '/app/jobs/' + job.id })
      return NextResponse.json({ success: true, routed_to: 'postal_email_only', sms_sent: false })
    }

    console.log(`[sms/reply] Job lookup: ${job ? `found ${job.job_ref} (${job.status}) ${job.customer_name}` : 'none'}`)

    // Check if this message looks like a status/update query (not a quote response)
    const detectedIntent = detectSmsIntent(message)
    const looksLikeStatusQuery = detectedIntent !== null
    console.log(`[sms/reply] Intent: ${detectedIntent || 'null (unclear)'}`)

    const jobIsActive = !!job && !['COMPLETED', 'COLLECTED'].includes(job.status)
    const jobSupersedesEnquiry = !!(activeEnquiry && jobIsActive && (
      job.quote_request_id === activeEnquiry.id ||
      new Date(job.created_at) >= new Date(activeEnquiry.created_at)
    ))

    if (activeEnquiry && !jobSupersedesEnquiry && (!looksLikeStatusQuery || (!jobIsActive && isEnquiryAwaitingPricedQuote(activeEnquiry)))) {
      console.log(`[sms/reply] → Routing to enquiry handler (${activeEnquiry.enquiry_ref})`)
      return handleEnquiryReply({
        supabase,
        enquiry: activeEnquiry,
        message,
        phone,
        threadId,
        timestamp,
      })
    }

    if (jobSupersedesEnquiry) {
      console.log(`[sms/reply] Job ${job.job_ref} supersedes open enquiry ${activeEnquiry.enquiry_ref} — linking and routing to job`)
      await linkOpenEnquiriesToJob(supabase, job)
    }

    if (job) {
      // --- Suppress auto-replies when staff are actively in conversation ---
      // If staff sent an SMS to this customer in the last 30 minutes, don't
      // send any auto-reply. The customer is talking to a human, not a bot.
      // Still log the message and notify staff.
      const thirtyMinAgo = new Date(Date.now() - 30 * 60 * 1000).toISOString()
      const { count: recentStaffSms } = await supabase
        .from('sms_logs')
        .select('id', { count: 'exact', head: true })
        .filter('recipient_phone', phoneFilter.operator, phoneFilter.value)
        .eq('status', 'SENT')
        .gte('created_at', thirtyMinAgo)

      const staffInConversation = (recentStaffSms || 0) > 0
      console.log(`[sms/reply] Staff SMS in last 30min: ${recentStaffSms || 0} → suppress=${staffInConversation}`)

      if (staffInConversation) {
        console.log(`[sms/reply] Staff sent SMS to ${phone} in last 30min — suppressing auto-reply`)
      }

      // --- Rate limit auto-replies: 1 per 2 minutes per job ---
      // Prevents flooding from duplicate SMS delivery or rapid re-texting.
      // Customer messages are still logged and staff still notified,
      // but we don't send an auto-reply if we just sent one.
      const twoMinAgo = new Date(Date.now() - 2 * 60 * 1000).toISOString()
      const { count: recentAutoReplies } = await supabase
        .from('job_events')
        .select('id', { count: 'exact', head: true })
        .eq('job_id', job.id)
        .eq('type', 'SYSTEM')
        .like('message', 'Auto-reply sent:%')
        .gte('created_at', twoMinAgo)

      const autoReplyRateLimited = (recentAutoReplies || 0) > 0

      // Log the reply as a CUSTOMER_SMS event on the job (full chat history)
      await supabase.from('job_events').insert({
        job_id: job.id,
        type: 'CUSTOMER_SMS',
        message: message.substring(0, 500),
        metadata: {
          phone: normaliseUkPhoneForLookup(phone),
          timestamp: timestamp || new Date().toISOString(),
          thread_id: threadId || null,
        },
      })

      // --- Quote approval by SMS ---
      // Customer approved the quoted price on a job that's waiting on their
      // go-ahead (e.g. staff texted a quote while the job is in DIAGNOSTIC).
      const isQuoteApproval =
        ['DIAGNOSTIC', 'AWAITING_CUSTOMER'].includes(job.status) &&
        detectQuoteAcceptance(message).classification === 'accept'

      // Notify staff. Routine automated status requests stay quiet.
      if ((staffInConversation || isQuoteApproval || !looksLikeStatusQuery) && !['COMPLETED', 'COLLECTED', 'READY_TO_COLLECT'].includes(job.status)) {
        notifyStaffSms(supabase, phone, isQuoteApproval ? 'QUOTE_APPROVED' : 'CUSTOMER_REPLY', isQuoteApproval ? 'Quote approved by SMS' : 'Customer SMS reply', { jobId: job.id })
      }
      try {
        await supabase.from('notifications').insert({
          type: 'CUSTOMER_REPLY',
          title: isQuoteApproval ? `Quote approved: ${job.job_ref}` : `Customer replied: ${job.job_ref}`,
          body: isQuoteApproval
            ? `${job.customer_name} approved the quote by text: "${message.substring(0, 80)}"`
            : `${job.customer_name}: ${message.substring(0, 80)}${message.length > 80 ? '...' : ''}`,
          job_id: job.id,
          is_read: false,
        } as any)
      } catch (e) {
        console.error('[sms/reply] Notification insert failed:', e)
      }

      console.log(`[sms/reply] Logged reply as CUSTOMER_SMS on job ${job.job_ref}`)

      if (isQuoteApproval) {
        // Record the approval on the job timeline — used by status replies so
        // they don't tell the customer we're still "checking the device" after
        // they've already approved, and so staff can see the approval source.
        // Job status is NOT changed here — staff move it on when ready.
        await supabase.from('job_events').insert({
          job_id: job.id,
          type: 'NOTE',
          message: `Customer approved the quote by SMS: "${message.substring(0, 200)}"`,
        })

        let approvalSmsSent = false
        if (!staffInConversation && !autoReplyRateLimited && isSmsConfigured()) {
          const trackingLink = job.short_token ? shortTrackingLink(job.short_token) : shortTrackingLink(job.tracking_token)
          const first = getFirstName(job.customer_name)
          const smsBody = `Hi ${first} 👋\n\nThanks — that's noted. We'll get your ${safeDeviceLabel(job.device_make, job.device_model)} repair underway and text you with any updates.\n\nTrack it here: ${trackingLink}\n\nNFD Repairs`
          const result = await sendSms(phone, smsBody)
          await logSms(supabase, 'AUTO_QUOTE_APPROVAL_ACK', smsBody, result.ok, job.id, phone)
          await supabase.from('job_events').insert({
            job_id: job.id,
            type: 'SYSTEM',
            message: 'Auto-reply sent: AUTO_QUOTE_APPROVAL_ACK',
          })
          approvalSmsSent = result.ok
          console.log(`[sms/reply] Quote approval ack sent for job ${job.job_ref}`)
        }

        return NextResponse.json({
          success: true,
          routed_to: 'job_quote_approval',
          job_ref: job.job_ref,
          sms_sent: approvalSmsSent,
        })
      }

      // --- PAID detection: customer says they've paid the deposit ---
      // Only triggers if the job has a deposit required that hasn't been received yet
      if (/\b(paid|i.*ve.*paid|payment.*done|payment.*made|deposit.*paid|just.*paid|done.*pay|done.*payment|paid.*it|paid.*now|all.*paid|sorted.*it|sorted.*payment|sent.*payment|made.*payment)\b/i.test(message.toLowerCase())) {
        const jobData = await supabase
          .from('jobs')
          .select('id, deposit_required, deposit_received, deposit_amount, device_make, device_model, customer_name, short_token, tracking_token')
          .eq('id', job.id)
          .single()

        if (jobData.data?.deposit_required && !jobData.data?.deposit_received) {
          // Mark deposit as received
          await supabase
            .from('jobs')
            .update({
              deposit_received: true,
              deposit_received_at: new Date().toISOString(),
              status: 'PARTS_ORDERED',
              status_changed_at: new Date().toISOString(),
              parts_ordered_at: new Date().toISOString(),
            } as any)
            .eq('id', job.id)

          // Log the deposit payment event
          await supabase.from('job_events').insert({
            job_id: job.id,
            type: 'DEPOSIT_PAID',
            message: 'Customer confirmed deposit payment via SMS',
            metadata: {
              amount: jobData.data.deposit_amount || 20.00,
              source: 'sms_auto_detect',
              original_message: message.substring(0, 200),
            },
          })

          notifyStaffSms(supabase, phone, 'DEPOSIT_PAID', 'Deposit reported – review payment', { jobId: job.id, url: '/app/jobs/' + job.id })
          // Notify staff so they can actually order the parts
          try {
            await supabase.from('notifications').insert({
              type: 'DEPOSIT_PAID',
              title: `Deposit paid — order parts for ${job.job_ref}`,
              body: `${job.customer_name} has paid the £${(jobData.data.deposit_amount || 20).toFixed(2)} deposit for ${jobData.data.device_make || ''} ${jobData.data.device_model || ''}. Order the parts now.`,
              job_id: job.id,
              is_read: false,
            } as any)
          } catch (e) {
            console.error('[sms/reply] Failed to notify staff of deposit payment:', e)
          }

          // Send confirmation SMS
          const webhookUrl = process.env.MACRODROID_WEBHOOK_URL
          if (isSmsConfigured()) {
            const smsBody = `Hi ${getFirstName(jobData.data.customer_name)}! 👋\n\nThanks — we have your deposit. We will arrange the parts order.\n\nWe will text you when the parts arrive, and send a separate message when the repair is ready to collect.\n\nNFD Repairs`
            const result = await sendSms(phone, smsBody)
            await logSms(supabase, 'DEPOSIT_CONFIRMED', smsBody, result.ok, job.id, phone)
          }

          console.log(`[sms/reply] Deposit auto-confirmed for job ${job.job_ref}`)
          return NextResponse.json({
            success: true,
            routed_to: 'deposit_paid',
            job_ref: job.job_ref,
            deposit_confirmed: true,
            sms_sent: isSmsConfigured(),
          })
        }
      }

      // --- Review completion detection ---
      // If customer says they've done a Google review, mark it and send Trustpilot link
      if (/\b(i.*ve.*done.*review|left.*review|done.*google|reviewed|posted.*review|done.*it|left.*google|finished.*review)\b/i.test(message.toLowerCase())) {
        const completed: string[] = job.review_platforms_completed || []
        if (!completed.includes('google')) {
          completed.push('google')
          await supabase
            .from('jobs')
            .update({ review_platforms_completed: completed } as any)
            .eq('id', job.id)

          // If Trustpilot not yet sent, send it now
          if (!completed.includes('trustpilot')) {
            const trustpilotLink = process.env.TRUSTPILOT_REVIEW_LINK || 'https://www.trustpilot.com'
            const webhookUrl = process.env.MACRODROID_WEBHOOK_URL
            if (isSmsConfigured()) {
              const reviewBody = `Hi ${getFirstName(job.customer_name)} 👋\n\nThank you so much for the Google review — it really means a lot ⭐\n\nIf you have a spare minute, we would love a Trustpilot one too:\n${trustpilotLink}\n\nNo pressure at all — every review helps us a lot.\n\nNFD Repairs`
              const result = await sendSms(phone, reviewBody)
              await logSms(supabase, 'REVIEW_FLIP_TRUSTPILOT', reviewBody, result.ok, job.id, phone)
            }
            console.log(`[sms/reply] Review flip: Google marked done, Trustpilot sent for ${job.job_ref}`)
            return NextResponse.json({
              success: true,
              routed_to: 'review_flip',
              job_ref: job.job_ref,
              flipped_to: 'trustpilot',
              sms_sent: isSmsConfigured(),
            })
          } else {
            // Both platforms done — just acknowledge
            const webhookUrl = process.env.MACRODROID_WEBHOOK_URL
            if (isSmsConfigured()) {
              const ackBody = `Hi ${getFirstName(job.customer_name)} 👋\n\nThank you so much for leaving a review — we really appreciate it! ⭐\n\nNFD Repairs`
              const result = await sendSms(phone, ackBody)
              await logSms(supabase, 'AUTO_REVIEW_ACK', ackBody, result.ok, job.id, phone)
            }
            return NextResponse.json({
              success: true,
              routed_to: 'review_ack',
              job_ref: job.job_ref,
              sms_sent: isSmsConfigured(),
            })
          }
        }
      }

      // --- Auto-detect common questions (deterministic, no AI) ---
      // Only auto-reply to unambiguous questions. Never jump into conversations.
      // If the message doesn't match any pattern, it falls through to staff notification.
      // Count how many status-type auto-replies we've already sent for this job
      // so we can rotate through different message variants.
      let statusSmsCount = 0
      try {
        const { count: autoCount } = await supabase
          .from('job_events')
          .select('id', { count: 'exact', head: true })
          .eq('job_id', job.id)
          .eq('type', 'SYSTEM')
          .like('message', 'Auto-reply sent: AUTO_STATUS_REPLY%')
        statusSmsCount = autoCount || 0
      } catch (e) {
        console.error('[sms/reply] Failed to count status SMS:', e)
      }

      // If the job is still in DIAGNOSTIC but the customer already approved
      // the quote by SMS, flag it so status replies stop saying "we're still
      // checking your device" and instead acknowledge the approval.
      if (job.status === 'DIAGNOSTIC') {
        try {
          const { count: approvalNotes } = await supabase
            .from('job_events')
            .select('id', { count: 'exact', head: true })
            .eq('job_id', job.id)
            .eq('type', 'NOTE')
            .like('message', 'Customer approved the quote by SMS%')
          if ((approvalNotes || 0) > 0) job.quote_approved_by_customer = true
        } catch (e) {
          console.error('[sms/reply] Failed to check quote approval notes:', e)
        }
      }

      const autoReply = await detectAutoReply(message, job, statusSmsCount, supabase)
      if (autoReply) {
        // Hours/location are safe factual replies and should ALWAYS be answered,
        // even while staff are actively texting the customer. This mirrors the
        // AI responder's simple-query rule and avoids making John answer routine
        // "when are you open?" / "where are you?" questions manually.
        // Visit confirmations ("I'll come tomorrow, is that ok?") are in the
        // same group: the answer is derived purely from opening hours, and the
        // collection SMS that prompts these replies would otherwise suppress
        // the auto-reply via the staff-in-conversation rule.
        const alwaysAnswerBusinessInfo =
          autoReply.templateKey === 'AUTO_OPENING_HOURS_REPLY' ||
          autoReply.templateKey === 'AUTO_LOCATION_REPLY' ||
          autoReply.templateKey === 'AUTO_VISIT_CONFIRM'

        // Suppress contextual auto-replies if staff are in active conversation,
        // but never suppress opening-hours or location/directions replies.
        if (staffInConversation && !alwaysAnswerBusinessInfo) {
          console.log(`[sms/reply] Auto-reply suppressed for job ${job.job_ref} — staff in conversation`)
          return NextResponse.json({
            success: true,
            routed_to: 'staff_in_conversation',
            job_ref: job.job_ref,
            sms_sent: false,
            reason: 'Staff sent SMS in last 30 min — message logged, no contextual auto-reply',
          })
        }

        // Rate limit contextual auto-replies to stop flooding. Hours/location
        // bypass this because inbound deduplication already prevents duplicate
        // delivery, and customers should always get the factual answer.
        if (autoReplyRateLimited && !alwaysAnswerBusinessInfo) {
          console.log(`[sms/reply] Auto-reply rate limited for job ${job.job_ref} — sent one in last 2 min`)
          return NextResponse.json({
            success: true,
            routed_to: 'auto_reply_rate_limited',
            job_ref: job.job_ref,
            sms_sent: false,
            reason: 'Auto-reply sent in last 2 minutes — message logged, no SMS sent',
          })
        }

        const webhookUrl = process.env.MACRODROID_WEBHOOK_URL
        if (isSmsConfigured()) {
          const result = await sendSms(phone, autoReply.body)
          await logSms(supabase, autoReply.templateKey, autoReply.body, result.ok, job.id, phone)
        }
        // Log the auto-reply as a job event
        await supabase.from('job_events').insert({
          job_id: job.id,
          type: 'SYSTEM',
          message: `Auto-reply sent: ${autoReply.templateKey}`,
        })
        console.log(`[sms/reply] Auto-reply (${autoReply.templateKey}) sent for job ${job.job_ref}`)

        return NextResponse.json({
          success: true,
          routed_to: 'auto_reply',
          auto_reply_type: autoReply.templateKey,
          job_ref: job.job_ref,
          sms_sent: isSmsConfigured(),
        })
      }

      // --- Fallback auto-reply for active jobs with unclear intent ---
      // If the customer has an active (not completed/collected) job and we
      // couldn't understand their message, send a helpful generic reply with
      // their tracking link and hours, rather than leaving them with nothing.
      // Still rate-limited by the 2-minute check above.
      // Suppressed when staff are in active conversation (last 30 min).
      const completedStatuses = ['COMPLETED', 'COLLECTED', 'READY_TO_COLLECT']
      const bookingReply = !job.device_in_shop &&
        ['AWAITING_DEVICE','QUOTE_APPROVED','AWAITING_DEPOSIT','PARTS_ARRIVED'].includes(job.status) &&
        !!(job.booking_keep_open_at || job.awaiting_device_followup_at || job.booking_expiry_notice_attempted_at)
      if (!completedStatuses.includes(job.status) && !bookingReply && !autoReplyRateLimited && !staffInConversation) {
        const webhookUrl = process.env.MACRODROID_WEBHOOK_URL
        if (isSmsConfigured()) {
          const trackingLink = job.short_token ? shortTrackingLink(job.short_token) : shortTrackingLink(job.tracking_token)
          const firstName = getFirstName(job.customer_name)
          const fallbackBody = `Hi ${firstName} 👋\n\nThanks for your text — we've got your message and will get back to you.\n\nTrack your repair here: ${trackingLink}\nOur hours: ${shortHoursLink()}\n\nNFD Repairs`
          const result = await sendSms(phone, fallbackBody)
          await logSms(supabase, 'AUTO_FALLBACK_REPLY', fallbackBody, result.ok, job.id, phone)
          await supabase.from('job_events').insert({
            job_id: job.id,
            type: 'SYSTEM',
            message: 'Auto-reply sent: AUTO_FALLBACK_REPLY',
          })
          console.log(`[sms/reply] Fallback auto-reply sent for job ${job.job_ref}`)
        }
      }

      // Also route to warranty ticket flow if the job is completed/collected
      // (existing behaviour — post-repair support)
      if (completedStatuses.includes(job.status)) {
        return handleWarrantyTicket({
          supabase,
          job,
          message,
          phone,
          threadId,
          timestamp,
        })
      }

      return NextResponse.json({
        success: true,
        routed_to: 'job_note',
        job_ref: job.job_ref,
      })
    }

    // -----------------------------------------------------------------------
    // 3. No match — orphan reply
    //    If the customer is asking about an existing repair (update, done,
    //    collection, turnaround), send "cannot find your number" reply.
    //    If asking about opening hours, send hours reply.
    //    Otherwise, send generic welcome with hours/quote link.
    //    Staff are always notified. Welcome is rate-limited to 1/day.
    // -----------------------------------------------------------------------
    console.log(`[sms/reply] → ORPHAN: No matching enquiry or job for ${phone}`)
    console.log(`[sms/reply] Orphan intent: ${detectSmsIntent(message) || 'null (unclear)'}`)

    const webhookUrl = process.env.MACRODROID_WEBHOOK_URL
    let orphanSmsSent = false

    // Check if this looks like a status/update query
    const orphanIntent = detectSmsIntent(message)
    if (orphanIntent === 'opening_hours' || orphanIntent === 'location' || orphanIntent === 'visit') {
      // Hours/location/visit are always-answer factual queries. Do not route
      // these through the once-per-day welcome limiter: a repeat customer who
      // asks "where are you?" or says "I'll pop in tomorrow, is that ok?"
      // still needs an immediate reply.
      if (isSmsConfigured()) {
        let replyBody: string
        let templateKey: string
        if (orphanIntent === 'visit') {
          const visitReply = await buildVisitReply(message, null, supabase)
          replyBody = visitReply.body
          templateKey = 'AUTO_VISIT_CONFIRM'
        } else {
          const hoursStatus = await computeHoursStatus(supabase)
          replyBody = buildHoursReply(hoursStatus)
          templateKey = orphanIntent === 'location' ? 'LOCATION_REPLY' : 'OPENING_HOURS_REPLY'
        }
        const result = await sendSms(phone, replyBody)
        await logSms(supabase, templateKey, replyBody, result.ok, undefined, phone)
        orphanSmsSent = result.ok
        console.log(`[sms/reply] Sent ${orphanIntent} reply to ${phone}`)
      }
    } else if (orphanIntent === 'update' || orphanIntent === 'done_check' || orphanIntent === 'collection' || orphanIntent === 'turnaround') {
      // These are clearly about an existing repair — send the "cannot find your
      // number" reply so the customer knows to text the booking number.
      if (isSmsConfigured()) {
        const orphanBody = `Hi,\n\nWe could not find a repair linked to this number. If you booked your repair under a different number, please text us the number it is booked in under and we can look it up for you.\n\nNFD Repairs`
        const result = await sendSms(phone, orphanBody)
        await logSms(supabase, 'ORPHAN_STATUS_REPLY', orphanBody, result.ok, undefined, phone)
        orphanSmsSent = result.ok
        console.log(`[sms/reply] Sent orphan status reply to ${phone}`)
      }
    } else if (isSmsConfigured()) {
      // Not a clear status query (includes turnaround, location, and anything
      // not understood) — send the generic welcome message with useful links
      // rather than the unhelpful "cannot find a repair job" reply.
      // Rate-limited to 1 welcome per day per number to avoid flooding.
      // A missed-call reply already provides the same introduction. Count it
      // too, including existing missed_call_log rows: older MISSED_CALL SMS
      // logs did not store recipient_phone. Unrelated staff SMS do not count.
      const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
      const [recentIntroSms, recentMissedCallSms] = await Promise.all([
        supabase
          .from('sms_logs')
          .select('id', { count: 'exact', head: true })
          .filter('recipient_phone', phoneFilter.operator, phoneFilter.value)
          .in('template_key', ['FIRST_TEXT_WELCOME', 'MISSED_CALL', 'MISSED_CALL_REPEAT'])
          .eq('status', 'SENT')
          .gte('created_at', oneDayAgo),
        supabase
          .from('missed_call_log')
          .select('id', { count: 'exact', head: true })
          .filter('phone', phoneFilter.operator, phoneFilter.value)
          .eq('sms_sent', true)
          .gte('called_at', oneDayAgo),
      ])

      if (recentIntroSms.error || recentMissedCallSms.error) {
        // If history cannot be checked, avoid a possible duplicate intro.
        // Continue below so the customer's message still reaches staff.
        console.error('[sms/reply] Could not check introduction history; skipping welcome',
          recentIntroSms.error || recentMissedCallSms.error)
      } else if ((recentIntroSms.count || 0) === 0 && (recentMissedCallSms.count || 0) === 0) {
        const hoursStatus = await computeHoursStatus(supabase)
        const welcomeBody = buildWelcomeMessage(hoursStatus)
        const result = await sendSms(phone, welcomeBody)
        await logSms(supabase, 'FIRST_TEXT_WELCOME', welcomeBody, result.ok, undefined, phone)
        orphanSmsSent = result.ok
        console.log(`[sms/reply] Sent first-text welcome to ${phone}`)
      } else {
        console.log(`[sms/reply] Welcome suppressed for ${phone} (welcome or missed-call reply sent in last 24h)`)
      }
    }

    try {
      await supabase.from('notifications').insert({
        type: 'ORPHAN_SMS',
        title: 'Unmatched customer SMS reply',
        body: `From ${phone}: ${message.substring(0, 120)}${message.length > 120 ? '...' : ''}`,
        is_read: false,
      } as any)
    } catch (e) {
      console.error('[sms/reply] Orphan notification insert failed:', e)
    }

    notifyStaffSms(supabase, phone, 'ORPHAN_SMS', 'New unmatched customer SMS')
    return NextResponse.json({
      success: true,
      routed_to: 'orphan',
      message: 'No matching enquiry or job found — staff notified',
      sms_sent: orphanSmsSent,
    })
  } catch (error) {
    console.error('[sms/reply] Error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

// ---------------------------------------------------------------------------
// Enquiry reply handler — runs the acceptance detector
// ---------------------------------------------------------------------------
// Instant website quotes already display a price to the customer. Manual/
// personalised quotes must also have been successfully issued (the send
// route only sets quote_sent_at after a priced quote is sent).
function isEnquiryAwaitingPricedQuote(enquiry: any): boolean {
  const price = Number(enquiry.quoted_price)
  if (!Number.isFinite(price) || price <= 0) return true
  return enquiry.quote_type !== 'instant' && !enquiry.quote_sent_at
}

async function handleEnquiryReply({
  supabase,
  enquiry,
  message,
  phone,
  threadId,
  timestamp,
}: {
  supabase: SupabaseClient<any, any, any>
  enquiry: any
  message: string
  phone: string
  threadId?: string
  timestamp?: string
}) {
  const awaitingPricedQuote = isEnquiryAwaitingPricedQuote(enquiry)
  const detection = detectQuoteAcceptance(message)
  const webhookUrl = process.env.MACRODROID_WEBHOOK_URL
  const now = new Date().toISOString()

  console.log(`[sms/reply] Enquiry ${enquiry.enquiry_ref} → ${detection.classification} (conf ${detection.confidence})`)

  // Log the customer's reply as a note on the enquiry. If this came after
  // the one-off quote follow-up, capture the first reply for recovery analytics.
  try {
    // Website enquiries can have plain-text notes, whereas SMS replies use a
    // JSON array. Preserve either format so a reply can always reopen review.
    let existingNotes = enquiry.customer_notes || []
    if (typeof existingNotes === 'string') {
      try { existingNotes = JSON.parse(existingNotes) } catch { /* Preserve free text below. */ }
    }
    if (!Array.isArray(existingNotes)) {
      existingNotes = [{ type: 'note', message: String(enquiry.customer_notes || '') }]
    }
    const followupReplyFields =
      enquiry.quote_followup_at && !enquiry.quote_followup_reply_at
        ? { quote_followup_reply_at: now }
        : {}

    await supabase.from('enquiries').update({
      customer_notes: [
        ...existingNotes,
        { type: 'customer_sms', message: message.substring(0, 500), timestamp: timestamp || now, classification: awaitingPricedQuote ? 'awaiting_priced_quote' : detection.classification },
      ],
      ...followupReplyFields,
      updated_at: now,
    }).eq('id', enquiry.id)
  } catch (e) {
    console.error('[sms/reply] Failed to append customer note:', e)
  }

  // Never confirm a booking or decline a repair based on an SMS while a
  // personalised quote is outstanding. All replies remain visible to staff.
  if (awaitingPricedQuote) {
    const acknowledgementOnly = /^(?:ok(?:ay)?|thanks|thank you|cheers|great|perfect|brilliant|lovely)(?:[\s,.!]+(?:thanks|thank you|cheers))?[\s,.!]*$/i.test(message.trim())
    let smsSent = false

    // A simple acknowledgement needs no response. For actual questions or
    // premature acceptance, reinforce the pending state at most once in 30
    // minutes per customer, including outside opening hours.
    if (!acknowledgementOnly && enquiry.status !== 'rejected' && isSmsConfigured()) {
      const phoneFilter = phoneLookupFilter(phone)
      const { count, error } = await supabase.from('sms_logs')
        .select('id', { count: 'exact', head: true })
        .filter('recipient_phone', phoneFilter.operator, phoneFilter.value)
        .eq('template_key', 'QUOTE_PENDING_REMINDER')
        .in('status', ['SENT', 'PENDING'])
        .gte('created_at', new Date(Date.now() - 30 * 60 * 1000).toISOString())

      // Fail quietly if the rate-limit lookup fails.
      if (!error && count === 0) {
        const smsBody = enquiry.status === 'more_info_requested'
          ? `Hi ${getFirstName(enquiry.customer_name)}, thanks for your message. We'll review it as soon as possible during our opening hours. We haven't issued a repair quote yet.\n\nNFD Repairs`
          : `Hi ${getFirstName(enquiry.customer_name)}, we're still preparing your personalised quote. We'll get back to you as soon as possible during our opening hours. No repair has been booked yet, and there's no need to reply until you receive your quote.\n\nNFD Repairs`
        const result = await sendSms(phone, smsBody)
        smsSent = result.ok
        await logSms(supabase, 'QUOTE_PENDING_REMINDER', smsBody, result.ok, undefined, phone)
      }
    }

    if (!acknowledgementOnly) {
      notifyStaffSms(supabase, phone, 'QUOTE_REPLY', 'Personalised quote reply needs review', { enquiryId: enquiry.id })
      await supabase.from('notifications').insert({
        type: 'QUOTE_REPLY',
        title: `Personalised quote pending: ${enquiry.enquiry_ref}`,
        body: `${enquiry.customer_name}: "${message.substring(0, 100)}" — awaiting a priced quote.`,
        is_read: false,
      } as any)
    }

    return NextResponse.json({
      success: true,
      routed_to: 'enquiry_quote_pending',
      enquiry_ref: enquiry.enquiry_ref,
      classification: 'awaiting_priced_quote',
      sms_sent: smsSent,
    })
  }

  // ---- High-confidence ACCEPTANCE → auto-convert to job ----
  // EXCEPT for remind-later leads: these need a stock/parts check first,
  // so we mark the enquiry as accepted for staff action instead of
  // auto-creating a job.
  if (detection.classification === 'accept') {
    if (enquiry.commitment_type === 'remind_later') {
      return handleRemindLaterAcceptance({ supabase, enquiry, phone, webhookUrl })
    }
    return autoConvertEnquiry({ supabase, enquiry, phone, webhookUrl })
  }

  // ---- Medium confidence → send "Reply YES to confirm" prompt ----
  if (detection.classification === 'medium') {
    const deviceLabel = safeDeviceLabel(enquiry.device_make, enquiry.device_model)
    const smsBody = `Hi ${getFirstName(enquiry.customer_name)}! 👋\n\nJust to confirm — would you like to go ahead with the ${deviceLabel} repair${enquiry.quoted_price ? ` at £${enquiry.quoted_price}` : ''}?\n\nReply YES to book it in, or let me know if you have any questions.\n\nNFD Repairs`

    if (isSmsConfigured()) {
      const result = await sendSms(phone, smsBody)
      await logSms(supabase, 'QUOTE_CONFIRM_PROMPT', smsBody, result.ok, undefined, phone)
    }

    notifyStaffSms(supabase, phone, 'QUOTE_REPLY', 'Customer replied to quote', { enquiryId: enquiry.id })
    // Notify staff that a reply came in and we sent a confirmation prompt
    try {
      await supabase.from('notifications').insert({
        type: 'QUOTE_REPLY',
        title: `Customer replied to quote ${enquiry.enquiry_ref}`,
        body: `${enquiry.customer_name}: "${message.substring(0, 60)}" → sent confirmation prompt`,
        is_read: false,
      } as any)
    } catch (e) {
      console.error('[sms/reply] Notification insert failed:', e)
    }

    return NextResponse.json({
      success: true,
      routed_to: 'enquiry_medium',
      enquiry_ref: enquiry.enquiry_ref,
      classification: detection.classification,
      sms_sent: isSmsConfigured(),
    })
  }

  // ---- High-confidence DECLINE → mark rejected, send polite close-out ----
  if (detection.classification === 'decline') {
    await supabase
      .from('enquiries')
      .update({ status: 'rejected', updated_at: now })
      .eq('id', enquiry.id)

    const smsBody = `Hi ${getFirstName(enquiry.customer_name)} 👋\n\nNo problem at all. If you change your mind or need anything else in the future, just give us a call or text.\n\nTake care,\nNFD Repairs`

    if (isSmsConfigured()) {
      const result = await sendSms(phone, smsBody)
      await logSms(supabase, 'QUOTE_DECLINED_AUTO', smsBody, result.ok, undefined, phone)
    }

    try {
      await supabase.from('notifications').insert({
        type: 'QUOTE_DECLINED',
        title: `Quote declined: ${enquiry.enquiry_ref}`,
        body: `${enquiry.customer_name} declined the ${enquiry.device_make || ''} ${enquiry.device_model || ''} repair.`,
        is_read: false,
      } as any)
    } catch (e) {
      console.error('[sms/reply] Notification insert failed:', e)
    }

    return NextResponse.json({
      success: true,
      routed_to: 'enquiry_decline',
      enquiry_ref: enquiry.enquiry_ref,
      classification: detection.classification,
    })
  }

  notifyStaffSms(supabase, phone, 'QUOTE_REPLY', 'Quote reply needs review', { enquiryId: enquiry.id })
  // ---- Unclear → log for staff review ----
  try {
    await supabase.from('notifications').insert({
      type: 'QUOTE_REPLY',
      title: `Customer replied to quote ${enquiry.enquiry_ref}`,
      body: `${enquiry.customer_name}: "${message.substring(0, 100)}${message.length > 100 ? '...' : ''}"\nNeeds staff review.`,
      is_read: false,
    } as any)
  } catch (e) {
    console.error('[sms/reply] Notification insert failed:', e)
  }

  return NextResponse.json({
    success: true,
    routed_to: 'enquiry_unclear',
    enquiry_ref: enquiry.enquiry_ref,
    classification: detection.classification,
  })
}

// ---------------------------------------------------------------------------
// Handle acceptance from a Remind Me Later lead.
// Does NOT auto-create a job — staff must check stock/parts first.
// ---------------------------------------------------------------------------
async function handleRemindLaterAcceptance({
  supabase,
  enquiry,
  phone,
  webhookUrl,
}: {
  supabase: SupabaseClient<any, any, any>
  enquiry: any
  phone: string
  webhookUrl?: string
}) {
  const now = new Date().toISOString()

  // Mark enquiry as accepted for staff action, cancel any outstanding reminder
  await supabase
    .from('enquiries')
    .update({
      status: 'approved',
      proceed_with_repair: true,
      reminder_cancelled_at: now,
      updated_at: now,
    } as any)
    .eq('id', enquiry.id)

  // The shared enquiry trigger queues the staff alert and its acknowledgement-based repeats.

  // Send customer acknowledgement
  if (isSmsConfigured()) {
    const smsBody = `Hi ${getFirstName(enquiry.customer_name)}!\n\nThanks — we've got your request to go ahead with the ${safeDeviceLabel(enquiry.device_make, enquiry.device_model)} repair.\n\nWe'll check parts availability and text you with the next step. If a part needs ordering, we'll let you know before asking for any deposit.\n\nNFD Repairs`
    const result = await sendSms(phone, smsBody)
    await logSms(supabase, 'REMIND_LATER_ACCEPTED', smsBody, result.ok, undefined, phone)
  }

  console.log(`[sms/reply] Remind-later enquiry ${enquiry.enquiry_ref} accepted, pending stock check`)

  return NextResponse.json({
    success: true,
    routed_to: 'remind_later_accepted',
    enquiry_ref: enquiry.enquiry_ref,
  })
}

// ---------------------------------------------------------------------------
// Auto-convert enquiry to job (high-confidence "yes")
// ---------------------------------------------------------------------------
async function autoConvertEnquiry({
  supabase,
  enquiry,
  phone,
  webhookUrl,
}: {
  supabase: SupabaseClient<any, any, any>
  enquiry: any
  phone: string
  webhookUrl: string | undefined
}) {
  const now = new Date().toISOString()

  // Don't double-convert — but only trust the link if the job still
  // exists. A deleted job leaves converted_job_id dangling and would
  // otherwise swallow every future acceptance.
  if (enquiry.converted_job_id) {
    const { data: linkedJob } = await supabase
      .from('jobs')
      .select('id')
      .eq('id', enquiry.converted_job_id)
      .maybeSingle()

    if (linkedJob) {
      return NextResponse.json({
        success: true,
        routed_to: 'enquiry_already_converted',
        enquiry_ref: enquiry.enquiry_ref,
        job_id: enquiry.converted_job_id,
      })
    }

    console.warn(`[sms/reply] Enquiry ${enquiry.enquiry_ref} pointed at missing job ${enquiry.converted_job_id} — releasing and re-converting`)
    await supabase
      .from('enquiries')
      .update({
        status: 'approved',
        converted_job_id: null,
        converted_to_job: false,
        converted_at: null,
        updated_at: now,
      })
      .eq('id', enquiry.id)
    enquiry.converted_job_id = null
  }

  // Generate job ref + tracking token + short token
  const { count: jobCount } = await supabase
    .from('jobs')
    .select('id', { count: 'exact', head: true })

  const jobRef = `NF-${String((jobCount || 0) + 1).padStart(5, '0')}`
  const trackingToken = crypto.randomUUID()
  const shortToken = Array.from(crypto.getRandomValues(new Uint8Array(3))).map(b => b.toString(16).padStart(2, '0')).join('')

  const jobData: Record<string, any> = {
    job_ref: jobRef,
    tracking_token: trackingToken,
    short_token: shortToken,
    customer_name: enquiry.customer_name,
    customer_phone: enquiry.customer_phone,
    customer_email: enquiry.customer_email || null,
    device_type: enquiry.device_category || null,
    device_make: enquiry.device_make || 'Unknown',
    device_model: enquiry.device_model || 'Unknown',
    issue: enquiry.repair_type || 'Repair needed',
    description: enquiry.issue_description || null,
    additional_issues: enquiry.additional_repairs || [],
    type: 'repair',
    source: 'sms_acceptance',
    page: enquiry.quote_source || null,
    quoted_price: enquiry.quoted_price || 0,
    price_total: enquiry.quoted_price || 0,
    quoted_at: enquiry.quoted_price ? now : null,
    requires_parts_order: false,
    parts_required: false,
    deposit_required: false,
    device_in_shop: false,
    status: 'QUOTE_APPROVED',
    status_changed_at: now,
    terms_accepted: enquiry.terms_accepted || false,
    terms_accepted_at: enquiry.terms_accepted ? now : null,
    marketing_opt_in: enquiry.marketing_consent || false,
    marketing_opt_in_at: enquiry.marketing_consent ? now : null,
    quote_request_id: enquiry.id,
  }

  const { data: job, error: jobError } = await supabase
    .from('jobs')
    .insert(jobData)
    .select()
    .single()

  if (jobError || !job) {
    console.error('[sms/reply] Auto-convert failed:', jobError)
    return NextResponse.json(
      { error: 'Failed to create job from enquiry', details: jobError?.message },
      { status: 500 }
    )
  }

  // Mark enquiry as converted
  await supabase
    .from('enquiries')
    .update({
      status: 'converted',
      converted_job_id: job.id,
      converted_to_job: true,
      converted_at: now,
      proceed_with_repair: true,
      updated_at: now,
    })
    .eq('id', enquiry.id)

  // Log job event
  await supabase.from('job_events').insert({
    job_id: job.id,
    type: 'SYSTEM',
    message: `Job auto-created from SMS acceptance of enquiry ${enquiry.enquiry_ref}`,
  })

  notifyStaffSms(supabase, phone, 'NEW_JOB', 'New job from SMS acceptance', { jobId: job.id, url: '/app/jobs/' + job.id })
  // Staff notification
  try {
    await supabase.from('notifications').insert({
      type: 'NEW_JOB',
      title: 'New job from SMS acceptance',
      body: `${enquiry.customer_name} texted YES to accept the ${enquiry.device_make || ''} ${enquiry.device_model || ''} repair${enquiry.quoted_price ? ` (£${enquiry.quoted_price})` : ''}.`,
      job_id: job.id,
      is_read: false,
    } as any)
  } catch (e) {
    console.error('[sms/reply] Notification insert failed:', e)
  }

  // Send confirmation SMS to customer
  const deviceLabel = safeDeviceLabel(enquiry.device_make, enquiry.device_model)
  const smsBody = `Hi ${getFirstName(enquiry.customer_name)}! 👋\n\nGreat news — your ${deviceLabel} repair is booked in ✅\n\nPop in with your device whenever you are ready — no appointment needed.\n\n📍 Opening hours: ${shortHoursLink()}\n🔗 Track your repair: ${shortTrackingLink(shortToken)}\n\nSee you soon!\nNFD Repairs`

  if (isSmsConfigured()) {
    const result = await sendSms(phone, smsBody)
    await logSms(supabase, 'QUOTE_ACCEPTED_AUTO', smsBody, result.ok, job.id, phone)
  }

  console.log(`[sms/reply] Auto-converted enquiry ${enquiry.enquiry_ref} → job ${jobRef}`)

  return NextResponse.json({
    success: true,
    routed_to: 'enquiry_accept',
    enquiry_ref: enquiry.enquiry_ref,
    job_ref: jobRef,
    job_id: job.id,
    tracking_token: trackingToken,
    sms_sent: isSmsConfigured(),
  })
}

// ---------------------------------------------------------------------------
// Warranty ticket handler (existing behaviour, refactored)
// ---------------------------------------------------------------------------
async function handleWarrantyTicket({
  supabase,
  job,
  message,
  phone,
  threadId,
  timestamp,
}: {
  supabase: SupabaseClient<any, any, any>
  job: any
  message: string
  phone: string
  threadId?: string
  timestamp?: string
}) {
  const { data: existingTickets } = await supabase
    .from('warranty_tickets')
    .select('*')
    .eq('matched_job_id', job.id)
    .in('status', ['NEW', 'NEEDS_ATTENTION', 'IN_PROGRESS'])
    .order('created_at', { ascending: false })
    .limit(1)

  let ticket = existingTickets?.[0]

  if (ticket) {
    await supabase
      .from('warranty_tickets')
      .update({
        status: 'NEEDS_ATTENTION',
        sms_thread_id: threadId || null,
        inbound_messages: [
          ...(ticket.inbound_messages || []),
          { message, timestamp: timestamp || new Date().toISOString(), phone },
        ],
      })
      .eq('id', ticket.id)

    await supabase
      .from('warranty_ticket_events')
      .insert({
        ticket_id: ticket.id,
        type: 'SMS_RECEIVED',
        message: `Customer replied: ${message.substring(0, 100)}...`,
        metadata: { phone, threadId },
      })

    console.log(`[sms/reply] Updated warranty ticket ${ticket.ticket_ref}`)
  } else {
    const { data: newTicket, error: ticketError } = await supabase
      .from('warranty_tickets')
      .insert({
        source: 'sms_reply',
        submitted_at: timestamp || new Date().toISOString(),
        customer_name: job.customer_name,
        customer_phone: phone,
        customer_email: job.customer_email,
        matched_job_id: job.id,
        match_confidence: 'high',
        job_reference: job.job_ref,
        device_model: `${job.device_make || ''} ${job.device_model || ''}`.trim(),
        issue_description: message,
        issue_category: 'warranty',
        status: 'NEEDS_ATTENTION',
        sms_thread_id: threadId || null,
        inbound_messages: [{
          message,
          timestamp: timestamp || new Date().toISOString(),
          phone,
        }],
      })
      .select()
      .single()

    if (ticketError) {
      console.error('[sms/reply] Failed to create warranty ticket:', ticketError)
      return NextResponse.json(
        { error: 'Failed to create warranty ticket' },
        { status: 500 }
      )
    }

    ticket = newTicket

    await supabase
      .from('warranty_ticket_events')
      .insert({
        ticket_id: ticket.id,
        type: 'SMS_RECEIVED',
        message: `Customer replied via SMS: ${message.substring(0, 100)}...`,
        metadata: { phone, threadId },
      })

    console.log(`[sms/reply] Created warranty ticket ${ticket.ticket_ref}`)
  }

  await supabase.from('notifications').insert({ type: 'WARRANTY_REPLY', title: 'Warranty message needs attention', body: 'Customer replied about ' + job.job_ref, job_id: job.id, link: '/app/warranty/' + ticket.id, is_read: false })
  notifyStaffSms(supabase, phone, 'WARRANTY_REPLY', 'Warranty message needs attention', { jobId: job.id, url: '/app/warranty/' + ticket.id })
  return NextResponse.json({
    success: true,
    routed_to: 'warranty_ticket',
    ticketId: ticket.id,
    ticketRef: ticket.ticket_ref,
    status: ticket.status,
  })
}

// ---------------------------------------------------------------------------
// Helper: log SMS to sms_logs
// ---------------------------------------------------------------------------
async function logSms(
  supabase: SupabaseClient<any, any, any>,
  templateKey: string,
  body: string,
  ok: boolean,
  jobId?: string,
  recipientPhone?: string
) {
  try {
    await supabase.from('sms_logs').insert({
      job_id: jobId || null,
      template_key: templateKey,
      body_rendered: body,
      status: ok ? 'SENT' : 'FAILED',
      sent_at: ok ? new Date().toISOString() : null,
      recipient_phone: recipientPhone || null,
    } as any)
  } catch (e) {
    console.error('[sms/reply] SMS log failed:', e)
  }
}

// ---------------------------------------------------------------------------
// Helper: compute opening hours status (reused from missed-call logic)
// ---------------------------------------------------------------------------
const FALLBACK_HOURS: Record<string, { isOpen: boolean; formatted: string; open?: string; close?: string }> = {
  Sunday:    { isOpen: false, formatted: 'Closed' },
  Monday:    { isOpen: true,  formatted: '10:00 AM - 5:00 PM', open: '10:00', close: '17:00' },
  Tuesday:   { isOpen: true,  formatted: '10:00 AM - 5:00 PM', open: '10:00', close: '17:00' },
  Wednesday: { isOpen: true,  formatted: '10:00 AM - 5:00 PM', open: '10:00', close: '17:00' },
  Thursday:  { isOpen: true,  formatted: '10:00 AM - 5:00 PM', open: '10:00', close: '17:00' },
  Friday:    { isOpen: true,  formatted: '10:00 AM - 5:00 PM', open: '10:00', close: '17:00' },
  Saturday:  { isOpen: true,  formatted: '10:00 AM - 3:00 PM', open: '10:00', close: '15:00' },
}

type SpecialHours = { active?: boolean; note?: string | null; expiry_date?: string | null } | null

type WeeklyHours = Record<string, { isOpen: boolean; formatted: string; open?: string; close?: string }>

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** Current weekday index (0=Sunday) in Europe/London. */
function ukTodayIndex(): number {
  const weekday = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    weekday: 'long',
  }).format(new Date())
  return Math.max(0, DAY_NAMES.indexOf(weekday))
}

/**
 * Load opening hours from admin_settings. `weeklyHours` is the coming week
 * with special dates (Christmas etc.) already applied, so weekday-based
 * logic stays date-correct; `specialHours` is the holiday notice, active
 * only inside its date window.
 */
async function loadHoursSettings(supabase: SupabaseClient<any, any, any>): Promise<{
  weeklyHours: WeeklyHours
  specialHours: SpecialHours
  config: HoursConfig
}> {
  const config = await loadHoursConfig(supabase, 'sms/reply')
  return {
    weeklyHours: effectiveWeek(config.weeklyHours, config.specials) as WeeklyHours,
    specialHours: config.notice ? { ...config.notice, active: noticeActive(config.notice) } : null,
    config,
  }
}

async function computeHoursStatus(supabase: SupabaseClient<any, any, any>): Promise<{
  isOpen: boolean
  todayFormatted: string
  nextOpen: string | null
  specialHours: SpecialHours
  upcoming: string[]
}> {
  const { specialHours, config } = await loadHoursSettings(supabase)
  const status = hoursStatus(config.weeklyHours, config.specials)
  return {
    isOpen: status.isOpen,
    todayFormatted: status.today.formatted,
    nextOpen: status.nextOpen ? `${status.nextOpen.when} at ${status.nextOpen.open}` : null,
    specialHours,
    upcoming: describeUpcomingSpecial(status.upcomingSpecial),
  }
}

function buildWelcomeMessage(hoursStatus: {
  isOpen: boolean
  todayFormatted: string
  nextOpen: string | null
  specialHours: { active?: boolean; note?: string | null; expiry_date?: string | null } | null
}): string {
  const lines: string[] = ['Hi, thanks for texting New Forest Device Repairs! 👋']

  // Special hours / holiday notice takes priority
  if (hoursStatus.specialHours?.active && hoursStatus.specialHours?.note) {
    lines.push(hoursStatus.specialHours.note)
  } else if (hoursStatus.isOpen) {
    const closeTime = extractCloseTimeFromFormatted(hoursStatus.todayFormatted)
    lines.push(`We're open today until ${closeTime}.`)
  } else {
    if (hoursStatus.nextOpen) {
      lines.push(`We're closed now, back ${hoursStatus.nextOpen}.`)
    } else {
      lines.push(`We're closed now.`)
    }
  }

  lines.push('')
  lines.push('Get an instant repair price in 60 seconds:')
  lines.push('nfdr.uk/quote')
  lines.push('')
  lines.push('No need to book — just pop in. Hours & directions:')
  lines.push('nfdr.uk/h')
  lines.push('')
  lines.push('Existing repair? Reply UPDATE.')
  lines.push('Anything else? Just reply here.')
  lines.push('')
  lines.push('John')
  lines.push('NFD Repairs')

  return lines.join('\n')
}

function extractCloseTimeFromFormatted(hoursString: string): string {
  const match = hoursString.match(/-\s*(\d{1,2}:\d{2}\s*[AP]M)/i)
  return match ? match[1].trim() : hoursString
}

/**
 * Build a concise opening-hours reply for customers who text asking
 * "what time do you open?" etc. — works for both orphan (no job) and
 * active-job customers. Uses the same hoursStatus as the welcome message.
 */
function buildHoursReply(hoursStatus: {
  isOpen: boolean
  todayFormatted: string
  nextOpen: string | null
  specialHours: { active?: boolean; note?: string | null; expiry_date?: string | null } | null
  upcoming?: string[]
}): string {
  const lines: string[] = ['Hi, thanks for texting New Forest Device Repairs! 👋']

  if (hoursStatus.specialHours?.active && hoursStatus.specialHours?.note) {
    lines.push(hoursStatus.specialHours.note)
  } else if (hoursStatus.isOpen) {
    const closeTime = extractCloseTimeFromFormatted(hoursStatus.todayFormatted)
    lines.push(`We're open today until ${closeTime}.`)
  } else {
    if (hoursStatus.nextOpen) {
      lines.push(`We're closed now, back ${hoursStatus.nextOpen}.`)
    } else {
      lines.push(`We're closed now.`)
    }
  }

  if (hoursStatus.upcoming?.length) {
    lines.push('')
    lines.push('Holiday hours:')
    lines.push(...hoursStatus.upcoming)
  }

  lines.push('')
  lines.push('No need to book — just pop in. Hours & directions:')
  lines.push('nfdr.uk/h')
  lines.push('')
  lines.push('Anything else? Just reply here.')
  lines.push('')
  lines.push('NFD Repairs')

  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Pick the best job for an inbound reply when a customer has several.
// The jobs list is expected to be ordered by created_at descending.
// Preference: active jobs (not COMPLETED/COLLECTED); among those, jobs with
// the device in the shop first; then most recently updated. If every job is
// finished, return the newest one so the warranty/post-repair flow still works.
// ---------------------------------------------------------------------------
export function pickBestJob(jobs: any[] | null | undefined): any | null {
  if (!jobs || jobs.length === 0) return null

  const active = jobs.filter(j => !['COMPLETED', 'COLLECTED'].includes(j.status))
  if (active.length === 0) return jobs[0]

  const inShop = active.filter(j => j.device_in_shop === true)
  const pool = inShop.length > 0 ? inShop : active
  return pool.slice().sort((a, b) =>
    new Date(b.updated_at || b.created_at || 0).getTime() -
    new Date(a.updated_at || a.created_at || 0).getTime()
  )[0]
}

// ---------------------------------------------------------------------------
// Auto-reply detector: intent-based pattern matching for common questions
// Returns null if no match (falls through to staff notification)
// ---------------------------------------------------------------------------
type AutoReply = { templateKey: string; body: string }

/**
 * Intent types for SMS auto-reply.
 *
 * Different questions need different answers:
 * - "Can I pick it up?" → collection intent → answer focuses on whether it's
 *   ready AND opening hours
 * - "How long will it take?" → turnaround intent → answer gives ETA
 * - "Is it done?" → done check → yes/no answer
 * - "Update" / "Any news?" → general status → rotating status message
 */
type SmsIntent = 'collection' | 'turnaround' | 'done_check' | 'update' | 'location' | 'opening_hours' | 'visit'

/**
 * Detect the intent of a customer's SMS message.
 */
function detectSmsIntent(message: string): SmsIntent | null {
  const msg = message.toLowerCase().trim()

  // --- Standalone commands (short messages that are clearly commands) ---
  // "UPDATE", "update", "Updates" as the entire message = status request
  // This is what the welcome message tells customers to type.
  if (/^(update|updates|status)$/i.test(msg)) {
    return 'update'
  }

  // Words that exclude auto-reply (these are actions, not queries)
  // Only exclude clear action words — not descriptions like "broken" or
  // "cracked" which customers use when describing their problem alongside
  // a question like "how long will it take?"
  const excludeRegex = /\b(yes|no|book|proceed|go\s+ahead|accept|decline|cancel|paid|deposit|quote|price|how\s+much|cost)\b/i
  if (excludeRegex.test(msg)) return null

  // --- Location/directions intent ("Where are you?", "How do I get there?") ---
  if (/\b(where.*you|your.*address|find you|directions|location|where.*shop|where.*store|how.*get.*there|how.*get.*to.*you|where.*do.*i.*go)\b/i.test(msg)) {
    return 'location'
  }

  // --- Collection intent ("Can I pick it up?", "When can I collect?", "Come get it") ---
  const collectionPatterns: RegExp[] = [
    /\bcan\s+i\s+(pick|collect)\b/i,
    /\bcan\s+i\s+come\s+(get|pick|collect)\b/i,
    /\bready\s+to\s+(collect|pick)\b/i,
    /\bwhen\s+can\s+i\s+(pick|collect)\b/i,
    /\bshould\s+i\s+come\b/i,
    /\bshall\s+i\s+come\b/i,
    /\bcome\s+get\b/i,
    /\bcome\s+pick\b/i,
    /\bpick\s+it\s+up\b/i,
    /\bpick\s+\w+\s+up\b/i,
    /\bpick\s*up\b/i,
    /\bpickup\b/i,
    /\bcollect\b/i,
  ]
  if (collectionPatterns.some(re => re.test(msg))) {
    return 'collection'
  }

  // --- Opening hours intent ("What time do you open?", "When do you close?", "Opening times?") ---
  // Must be checked BEFORE turnaround, because "what time do you open" contains
  // "what time" which would otherwise match the turnaround pattern.
  if (/\b(what\s+time.*open|what\s+time.*close|when\s+(do|are).*open|when\s+(do|are).*close|opening\s+(times?|hours?)|closing\s+(times?|hours?)|what\s+are.*hours?|your\s+hours?|open\s+and\s+close|are\s+you\s+open|you\s+open\s+(today|tomorrow|now)|is\s+(the\s+)?(shop|store)\s+open|what\s+days.*(open|closed|shut))\b/i.test(msg)) {
    return 'opening_hours'
  }

  // --- Turnaround intent ("How long?", "How far along?", "When will it be ready?") ---
  // Note: "what time" is NOT included here — "what time" is almost always about
  // opening hours, not repair ETA. Opening hours is checked above.
  const turnaroundPatterns: RegExp[] = [
    /\bhow\s+long\b/i,
    /\bhow\s+far\s+along\b/i,
    /\bwhen\s+will\b/i,
    /\bwhen\s+is\b/i,
    /\bwhen\s+can\b/i,
    /\bwhen\s+ready\b/i,
    /\bwhen\s+done\b/i,
    /\bwhen\s+finished\b/i,
    /\bwhen\s+\w+\s+(be\s+)?(ready|done|finished)\b/i,
  ]
  if (turnaroundPatterns.some(re => re.test(msg))) {
    return 'turnaround'
  }

  // --- Done check intent ("Is it done?", "Is it ready?", "Done yet?") ---
  const donePatterns: RegExp[] = [
    /\bis\s+it\s+(ready|done|finished|fixed|sorted)\b/i,
    /\b(done|finished|fixed|sorted)\s+(yet|now)\b/i,
    /\byou\s+done\b/i,
    /\bare\s+you\s+done\b/i,
    /\bu\s+done\b/i,
    /\br\s+u\s+done\b/i,
    /\bhas\s+it\s+been\s+(done|fixed|sorted)\b/i,
    /\bhas\s+my\s+\w+\s+been\s+(done|fixed|sorted)\b/i,
    /\bis\s+my\s+\w+\s+(done|fixed|sorted|ready)\b/i,
    /\bphone\s+ready\b/i,
    /\bgot\s+my\s+\w+\s+ready\b/i,
    /\bready\s+yet\b/i,
  ]
  if (donePatterns.some(re => re.test(msg))) {
    return 'done_check'
  }

  // --- Visit confirmation intent ("I'll come tomorrow morning, is that ok?", "See you Saturday") ---
  // Customer announcing or asking about a planned visit. Answered with the
  // opening hours for the day they mention, so staff don't have to reassure
  // them manually. Requires a "me coming to the shop" signal plus a time/day
  // or a checking-it's-okay marker — "will the part come tomorrow?" must not match.
  const meVisitRe = /\b(i|im|i'?ll|i'?m|i'?d|we|we'?ll|we'?re|we'?d|me|us)\b[^.?!]{0,50}\b(come|coming|pop|popping|drop|dropping|swing|swinging|stop\s+by|stopping\s+by|head|heading|bring|bringing|visit|visiting|arrive|arriving|be\s+there|be\s+in|walk\s+(in|over|down))\b/i
  const visitQuestionRe = /\b(shall|can|could|may|might|should)\s+(i|we|us|me)\s+(to\s+)?(come|pop|drop|bring|swing|stop|head)\b|\bis\s+it\s+(ok|okay|alright|fine|good)\s+(if|for|to)\b|\bok(ay)?\s+if\s+(i|we|me)\b|\bsee\s+you\b/i
  const gerundVisitRe = /\b(coming|popping|dropping|swinging|heading|stopping\s+by)\s+(in|by|over|round|down)\b/i
  const visitOkayRe = /\b(ok|okay|alright|fine|good|suitable|convenient|suits?\s+you|works?\s+for\s+me)\b/i
  const visitWhenRe = /\b(today|tomorrow|tomm?orrow|tomoz|tmr|tmrw|tonight|later|morning|afternoon|evening|lunch\s*time|this\s+(morning|afternoon|evening|week)|next\s+week|(the\s+)?week\s*end|sunday|monday|tuesday|wednesday|thursday|friday|saturday|thurs|tues|weds|sun|mon|tue|wed|thur|thu|fri|sat|(at|about|around|before|after|by|until)\s+\d{1,2}(:\d{2})?|\d{1,2}(:\d{2})?\s*(am|pm)|soon|now|then|o'?clock)\b/i
  const imminentArrivalRe = /\b(on\s+my\s+way|en\s*route|nearly\s+there|just\s+leaving|just\s+left|walking\s+(over|down|up))\b/i

  const isVisitSignal = meVisitRe.test(msg) || visitQuestionRe.test(msg) || (gerundVisitRe.test(msg) && visitOkayRe.test(msg))
  if (imminentArrivalRe.test(msg) || (isVisitSignal && (visitWhenRe.test(msg) || visitOkayRe.test(msg)))) {
    return 'visit'
  }

  // --- Update intent ("Any news?", "Status", "How's it going?") ---
  // Note: bare "update" is NOT matched here because it's too ambiguous —
  // customers often say "I need a software update" or "my phone needs an update"
  // when describing their repair problem, not asking for a status update.
  // Standalone "UPDATE" is handled at the top of this function.
  // "update on" is NOT matched because "software update on my phone" is a
  // common false positive. Customers who want a status update say "any updates?"
  // or "can I get an update?" or just "UPDATE".
  const updatePatterns: RegExp[] = [
    /\bany\s+updates?\b/i,
    /\bcan\s+i\s+get\s+an?\s+update\b/i,
    /\blooking\s+for\s+an?\s+update\b/i,
    /\bupdate\s+me\b/i,
    /\bwhat.?s\s+(the\s+)?status\b/i,
    /\bmy\s+status\b/i,
    /\bany\s+news\b/i,
    /\bany\s+word\b/i,
    /\bany\s+luck\b/i,
    /\bnot\s+heard\b/i,
    /\bprogress\b/i,
    /\bhow.?s\s+it\s+going\b/i,
    /\bhow\s+is\s+it\s+going\b/i,
    /\bhow.?s\s+(my|the)\s+\w+\s+(getting|going)\b/i,
    /\bhow\s+is\s+(my|the)\s+\w+\s+(getting|going)\b/i,
    /\bwhat.?s\s+happening\b/i,
    /\bwhat.?s\s+going\s+on\b/i,
    /\bwhere.?s?\s+my\s+(phone|device|repair|mobile|tablet|laptop)\b/i,
    /\bwhere\s+is\s+my\s+(phone|device|repair|mobile|tablet|laptop)\b/i,
  ]
  if (updatePatterns.some(re => re.test(msg))) {
    return 'update'
  }

  return null
}

/**
 * Get turnaround estimate text for a job.
 * Uses the same getTurnaroundEstimate engine as the tracking page,
 * then formats it for SMS. Also factors in parts lead time and workload.
 */
function getTurnaroundText(job: any, workload?: WorkloadInfo | null): string {
  const baseEstimate = getTurnaroundEstimate(
    job.device_make || '',
    job.device_model || '',
    job.issue || '',
    job.status || ''
  )

  // Determine parts lead time
  let partsLeadDays = 0
  if (job.status === 'PARTS_ORDERED' || job.status === 'AWAITING_DEPOSIT') {
    partsLeadDays = 2 // 2-3 working days for parts
  }

  return getShortEta(baseEstimate, workload || null, partsLeadDays)
}

/**
 * Query current workload from the database.
 * Fetches actual active job records (not just counts) so the workload engine
 * can calculate bench hours ahead and apply priority rules.
 */
async function queryWorkload(supabase: SupabaseClient, job: any): Promise<WorkloadInfo | null> {
  try {
    const activeStatuses = ['RECEIVED', 'IN_REPAIR', 'DIAGNOSTIC', 'PARTS_ARRIVED', 'AWAITING_DEVICE']
    const { data: activeJobs, error } = await supabase
      .from('jobs')
      .select('device_make, device_model, issue, status')
      .in('status', activeStatuses)

    if (error || !activeJobs) {
      console.error('[sms/reply] Failed to query active jobs for workload:', error)
      return null
    }

    return calculateWorkloadFromJobs(activeJobs, {
      device_make: job.device_make,
      device_model: job.device_model,
      issue: job.issue,
    })
  } catch (e) {
    console.error('[sms/reply] Failed to query workload:', e)
    return null
  }
}

/**
 * General status message variants (for "update" intent).
 * Rotates through 3 variants per status.
 */
const STATUS_SMS_VARIANTS: Record<string, string[]> = {
  QUOTE_APPROVED: [
    "We're ready for your device — bring it in whenever suits you during opening hours. No appointment needed!",
    "All sorted on our end — just pop in with your device whenever you're ready.",
    "We're ready to start! Drop in during opening hours and we'll book it in for repair.",
  ],
  AWAITING_DEVICE: [
    "Great news — we have the parts in stock for your repair! Just bring your device in whenever suits you during opening hours. No appointment needed!",
    "We've got everything ready for your repair — just bring your device in whenever you're ready. No appointment needed!",
    "Parts are in stock and we're ready to go! Drop in with your device during opening hours and we'll book it in for repair.",
  ],
  RECEIVED: [
    "Your device is with us and in the queue. We'll text you the moment work starts — no need to chase us!",
    "We've got your device safely checked in. It's in the queue and we'll update you as soon as things get moving.",
    "Good news — your device is booked in and waiting for repair. We'll be in touch the minute there's progress.",
  ],
  IN_REPAIR: [
    "Your device is being worked on right now. We'll text you the second it's ready — sit tight!",
    "We're repairing your device as we speak. Getting it sorted for you — we'll text the moment it's done.",
    "Your repair is underway! We're working on it now and will text you the moment it's finished.",
  ],
  PARTS_ORDERED: [
    "We've ordered the parts for your device. They usually take 2-3 working days to arrive — we'll text you when they turn up.",
    "Parts are on order for your repair. Typically a 2-3 day wait, then we'll crack on with it. We'll let you know when they arrive.",
    "Your parts have been ordered and are on their way. We check deliveries every day and will text you the moment they're in.",
  ],
  PARTS_ARRIVED: [
    // These are used when device is NOT in shop — customer needs to bring it in
    "Good news — your parts have arrived! Bring your device in whenever suits you during opening hours and we'll get started.",
    "Parts are here! Whenever you're ready, just drop your device in during opening hours and we'll crack on with the repair.",
    "Your parts have landed! Bring your device in during opening hours and we'll get the repair done.",
  ],
  READY_TO_COLLECT: [
    "Great news — your device is repaired and ready to collect! Pop in during opening hours: nfdr.uk/h",
    "Your device is all fixed and waiting for you! Come and grab it during our opening hours: nfdr.uk/h",
    "It's done! Your device is ready to collect. We're open: nfdr.uk/h — come whenever suits you.",
  ],
  COMPLETED: [
    "Your device is all repaired and ready to collect. Pop in during opening hours: nfdr.uk/h",
    "All done! Your device is fixed and waiting for you. Come grab it during opening hours: nfdr.uk/h",
    "Your repair's complete and ready for collection. We're open: nfdr.uk/h — see you soon!",
  ],
  COLLECTED: [
    "Your device has been collected — thanks for choosing us! If anything's not right, just text us here.",
    "All sorted — you've collected your device. Thanks for the business! Give us a shout if you need anything else.",
    "Thanks for coming in! Your device's all sorted. If you have any issues, just text us here anytime.",
  ],
  DIAGNOSTIC: [
    "We're checking your device over to see what's needed. We'll text you with our findings and a quote — no obligation until you're happy.",
    "Your device is in diagnostics — we're working out what's going on. We'll be in touch with a quote as soon as we know.",
    "We're testing your device to pin down the issue. Once we know what's needed, we'll text you with a price. No pressure to go ahead.",
  ],
}

/** Pick a variant based on how many times the customer has texted (rotates through) */
function pickVariant(status: string, messageCount: number): string | null {
  const variants = STATUS_SMS_VARIANTS[status]
  if (!variants || variants.length === 0) return null
  return variants[messageCount % variants.length]
}

/** Fallback for statuses not in the variants table */
function fallbackStatusMessage(status: string): string {
  const readable = status.replace(/_/g, ' ').toLowerCase()
  return `Your repair is at the ${readable} stage. We'll text you as soon as there's an update.`
}

/**
 * Build a collection-specific response.
 * Answers "Can I pick it up?" / "When can I collect?"
 */
function buildCollectionReply(job: any, smsCount: number): string {
  const firstName = getFirstName(job.customer_name)
  const hoursLink = shortHoursLink()
  const status = job.status

  // Ready to collect
  if (status === 'READY_TO_COLLECT' || status === 'COMPLETED') {
    const variants = [
      `Yes! ✅ Your device is ready to collect. Pop in during opening hours: ${hoursLink}`,
      `It's all done and waiting for you! ✅ Come grab it whenever we're open: ${hoursLink}`,
      `Good news — it's ready! ✅ Come in whenever suits you: ${hoursLink}`,
    ]
    return `Hi ${firstName} 👋\n\n${variants[smsCount % variants.length]}\n\nNFD Repairs`
  }

  // Already collected
  if (status === 'COLLECTED') {
    return `Hi ${firstName} 👋\n\nYour device was already collected — hope all's well! If something's not right, just text us here.\n\nNFD Repairs`
  }

  // Not ready yet — tell them current status + when to expect
  if (status === 'IN_REPAIR') {
    const variants = [
      "Not yet — we're still working on it. We'll text you the second it's ready to collect.",
      "Still being repaired, I'm afraid. We'll give you a buzz the moment it's done and ready for you.",
      "Not quite there yet — we're still fixing it. We'll text you as soon as it's ready to pick up.",
    ]
    return `Hi ${firstName} 👋\n\n${variants[smsCount % variants.length]}\n\nOur hours: ${hoursLink}\nNFD Repairs`
  }

  if (status === 'PARTS_ORDERED') {
    const variants = [
      "Not yet — we're still waiting on parts to arrive. They usually take 2-3 working days. We'll text you the moment it's ready.",
      "Still waiting on parts, I'm afraid. Once they arrive we'll crack on with the repair and text you when it's done.",
      "Not yet — parts are on their way. We'll text you as soon as the repair's finished and it's ready to collect.",
    ]
    return `Hi ${firstName} 👋\n\n${variants[smsCount % variants.length]}\n\nOur hours: ${hoursLink}\nNFD Repairs`
  }

  if (status === 'PARTS_ARRIVED') {
    if (job.device_in_shop) {
      const variants = [
        "Not yet — parts have just arrived and we're starting on it now. Shouldn't be too long! We'll text when it's ready.",
        "Almost there — parts are in and we're working on it. We'll text you the moment it's ready to collect.",
        "Not quite — we've just started the repair with the new parts. We'll text you as soon as it's done.",
      ]
      return `Hi ${firstName} 👋\n\n${variants[smsCount % variants.length]}\n\nOur hours: ${hoursLink}\nNFD Repairs`
    } else {
      // Device still with customer
      return `Hi ${firstName} 👋\n\nNot yet — the parts have arrived but we need your device first! Bring it in during opening hours and we'll book it in for repair.\n\nOur hours: ${hoursLink}\nNFD Repairs`
    }
  }

  if (status === 'AWAITING_DEVICE' || (status === 'QUOTE_APPROVED' && !job.device_in_shop)) {
    return `Hi ${firstName} 👋\n\nNot yet — we need your device first! Bring it in during opening hours and we'll get started.\n\nOur hours: ${hoursLink}\nNFD Repairs`
  }

  if (status === 'RECEIVED' || status === 'QUOTE_APPROVED') {
    const variants = [
      "Not yet — your device is in the queue. We'll text you the moment work starts and again when it's ready to collect.",
      "Still in the queue, I'm afraid. We'll text you as soon as we start on it and again when it's ready.",
      "Not yet — we've got it checked in and waiting. We'll text you the moment it's ready to pick up.",
    ]
    return `Hi ${firstName} 👋\n\n${variants[smsCount % variants.length]}\n\nOur hours: ${hoursLink}\nNFD Repairs`
  }

  if (status === 'AWAITING_DEPOSIT') {
    return `Hi ${firstName} 👋

${partsPaymentMessage(job)}

NFD Repairs`
  }

  if (status === 'DIAGNOSTIC') {
    if (job.quote_approved_by_customer) {
      return `Hi ${firstName} 👋\n\nNot yet — thanks for approving the quote. We're getting the repair done and will text you as soon as it's ready.\n\nNFD Repairs`
    }
    return `Hi ${firstName} 👋\n\nNot yet — we're still checking your device over. We'll text you with a quote and then we can get started.\n\nNFD Repairs`
  }

  // Fallback
  const statusInfo = pickVariant(status, smsCount) || fallbackStatusMessage(status)
  return `Hi ${firstName} 👋\n\n${statusInfo}\n\nOur hours: ${hoursLink}\nNFD Repairs`
}

/**
 * Build a turnaround-specific response.
 * Answers "How long will it take?" / "When will it be ready?"
 */
function buildTurnaroundReply(job: any, smsCount: number, workload?: WorkloadInfo | null): string {
  const firstName = getFirstName(job.customer_name)
  const hoursLink = shortHoursLink()
  const status = job.status
  const eta = getTurnaroundText(job, workload)
  // Strip leading "about " or "Around " if present, since templates add their own "about"
  const cleanEta = eta.replace(/^(about|Around)\s+/i, '')

  // Already done
  if (status === 'READY_TO_COLLECT' || status === 'COMPLETED') {
    return `Hi ${firstName} 👋\n\nIt's already done and ready to collect! Pop in whenever we're open: ${hoursLink}\n\nNFD Repairs`
  }

  if (status === 'COLLECTED') {
    return `Hi ${firstName} 👋\n\nYour device was already collected — hope all's well! If anything's not right, just text us.\n\nNFD Repairs`
  }

  // In repair — give ETA from this point
  if (status === 'IN_REPAIR') {
    const variants = [
      `We're working on it right now — should be about ${cleanEta} from when we started. We'll text you the moment it's done.`,
      `Currently being repaired — typically ${cleanEta} for this type of job. We'll text you as soon as it's ready.`,
      `We're on it! Expect about ${cleanEta} for this repair. We'll be in touch the second it's finished.`,
    ]
    return `Hi ${firstName} 👋\n\n${variants[smsCount % variants.length]}\n\nNFD Repairs`
  }

  // Parts ordered — add parts wait + repair time
  if (status === 'PARTS_ORDERED') {
    const variants = [
      `Parts take 2-3 working days to arrive, then the repair itself is about ${cleanEta}. We'll text you at every step.`,
      `We're waiting on parts (2-3 days), then it's about ${cleanEta} to do the repair. We'll let you know when parts land.`,
      `Once parts arrive (usually 2-3 days), the repair takes about ${cleanEta}. We'll text you the moment it's ready.`,
    ]
    return `Hi ${firstName} 👋\n\n${variants[smsCount % variants.length]}\n\nNFD Repairs`
  }

  // Parts arrived — depends on whether device is in shop
  if (status === 'PARTS_ARRIVED') {
    if (job.device_in_shop) {
      const variants = [
        `Parts are here! The repair itself should take about ${cleanEta}. We'll text you when it's ready to collect.`,
        `Parts just landed — now it's about ${cleanEta} to do the repair. We'll be in touch the moment it's done.`,
        `Good news — parts are in. Expect about ${cleanEta} for the repair. We'll text you as soon as it's finished.`,
      ]
      return `Hi ${firstName} 👋\n\n${variants[smsCount % variants.length]}\n\nNFD Repairs`
    } else {
      // Device still with customer
      return `Hi ${firstName} 👋\n\nGood news — the parts have arrived! Once you bring your device in, the repair itself takes about ${cleanEta}.\n\nOur hours: ${hoursLink}\nNFD Repairs`
    }
  }

  // In queue — full estimate
  if (status === 'RECEIVED' || status === 'QUOTE_APPROVED' || status === 'AWAITING_DEVICE') {
    if (status === 'AWAITING_DEVICE' || (status === 'QUOTE_APPROVED' && !job.device_in_shop)) {
      // Device still with customer, parts in stock
      return `Hi ${firstName} 👋\n\nOnce you bring your device in, this type of repair takes about ${cleanEta}. No appointment needed!\n\nOur hours: ${hoursLink}\nNFD Repairs`
    }
    const variants = [
      `Once we start on it, this type of repair takes about ${cleanEta}. Your device is in the queue — we'll text you the moment work begins.`,
      `Typically ${cleanEta} for this repair once we get started. It's in the queue and we'll text you as soon as we crack on.`,
      `This repair is usually about ${cleanEta}. We'll text you the moment we start working on it.`,
    ]
    return `Hi ${firstName} 👋\n\n${variants[smsCount % variants.length]}\n\nNFD Repairs`
  }

  // Awaiting deposit
  if (status === 'AWAITING_DEPOSIT') {
    return `Hi ${firstName} 👋

${partsPaymentMessage(job)}

NFD Repairs`
  }

  // Diagnostic
  if (status === 'DIAGNOSTIC') {
    if (job.quote_approved_by_customer) {
      return `Hi ${firstName} 👋\n\nNot yet — thanks for approving the quote. We're getting the repair done and will text you as soon as it's ready.\n\nNFD Repairs`
    }
    return `Hi ${firstName} 👋\n\nWe're still checking your device over. Once we know what's needed, we'll text you a quote and an ETA. Shouldn't be too long.\n\nNFD Repairs`
  }

  // Fallback
  const statusInfo = pickVariant(status, smsCount) || fallbackStatusMessage(status)
  return `Hi ${firstName} 👋\n\n${statusInfo}\n\nNFD Repairs`
}

/**
 * Build a done-check response.
 * Answers "Is it done?" / "Is it ready?" / "Done yet?"
 */
function buildDoneCheckReply(job: any, smsCount: number): string {
  const firstName = getFirstName(job.customer_name)
  const hoursLink = shortHoursLink()
  const status = job.status

  // Yes, it's done!
  if (status === 'READY_TO_COLLECT' || status === 'COMPLETED') {
    const variants = [
      `Yes! ✅ It's all done and ready to collect. Pop in during opening hours: ${hoursLink}`,
      `Done and dusted! ✅ Come grab it whenever we're open: ${hoursLink}`,
      `Yes, it's finished! ✅ Ready for collection — come in whenever suits you: ${hoursLink}`,
    ]
    return `Hi ${firstName} 👋\n\n${variants[smsCount % variants.length]}\n\nNFD Repairs`
  }

  if (status === 'COLLECTED') {
    return `Hi ${firstName} 👋\n\nYes — it was done and you've already collected it. Hope all's well! If anything's not right, just text us.\n\nNFD Repairs`
  }

  // No, not yet
  if (status === 'IN_REPAIR') {
    const variants = [
      "Not yet — we're still working on it. We'll text you the second it's done.",
      "Still in progress, I'm afraid. We'll text you the moment it's finished.",
      "Not quite — still being repaired. We'll be in touch as soon as it's done.",
    ]
    return `Hi ${firstName} 👋\n\n${variants[smsCount % variants.length]}\n\nNFD Repairs`
  }

  if (status === 'PARTS_ORDERED') {
    const variants = [
      "Not yet — still waiting on parts to arrive. We'll text you once they're in and we start the repair.",
      "Not yet, I'm afraid — parts are on order. We'll text you as soon as the repair's done.",
      "Still waiting on parts. Once they arrive we'll crack on and text you the moment it's finished.",
    ]
    return `Hi ${firstName} 👋\n\n${variants[smsCount % variants.length]}\n\nNFD Repairs`
  }

  if (status === 'PARTS_ARRIVED') {
    if (job.device_in_shop) {
      const variants = [
        "Not yet — parts just arrived and we're starting now. We'll text you when it's done.",
        "Not quite — we've just started the repair with the new parts. We'll text you the moment it's finished.",
        "Almost — parts are in and we're on it. We'll text you as soon as it's done.",
      ]
      return `Hi ${firstName} 👋\n\n${variants[smsCount % variants.length]}\n\nNFD Repairs`
    } else {
      return `Hi ${firstName} 👋\n\nNot yet — the parts are here but we need your device! Bring it in during opening hours and we'll get started.\n\nOur hours: ${hoursLink}\nNFD Repairs`
    }
  }

  if (status === 'AWAITING_DEVICE' || (status === 'QUOTE_APPROVED' && !job.device_in_shop)) {
    return `Hi ${firstName} 👋\n\nNot yet — we need your device first! Bring it in during opening hours and we'll get started.\n\nOur hours: ${hoursLink}\nNFD Repairs`
  }

  if (status === 'RECEIVED' || status === 'QUOTE_APPROVED') {
    const variants = [
      "Not yet — it's in the queue. We'll text you the moment we start on it and again when it's done.",
      "Not yet, I'm afraid — still waiting to be started. We'll text you as soon as it's finished.",
      "Not yet — it's checked in and in the queue. We'll text you the moment it's done.",
    ]
    return `Hi ${firstName} 👋\n\n${variants[smsCount % variants.length]}\n\nNFD Repairs`
  }

  if (status === 'AWAITING_DEPOSIT') {
    return `Hi ${firstName} 👋

${partsPaymentMessage(job)}

NFD Repairs`
  }

  if (status === 'DIAGNOSTIC') {
    if (job.quote_approved_by_customer) {
      return `Hi ${firstName} 👋\n\nNot yet — thanks for approving the quote. We're getting the repair done and will text you as soon as it's ready.\n\nNFD Repairs`
    }
    return `Hi ${firstName} 👋\n\nNot yet — we're still checking your device over. We'll text you with a quote and then we can get started.\n\nNFD Repairs`
  }

  // Fallback
  const statusInfo = pickVariant(status, smsCount) || fallbackStatusMessage(status)
  return `Hi ${firstName} 👋\n\n${statusInfo}\n\nNFD Repairs`
}

/**
 * Build a general update response (for "update", "any news", "status", etc.)
 */
function buildUpdateReply(job: any, smsCount: number): AutoReply {
  const firstName = getFirstName(job.customer_name)
  const trackingLink = job.short_token ? shortTrackingLink(job.short_token) : shortTrackingLink(job.tracking_token)
  const statusInfo = job.status === 'AWAITING_DEPOSIT'
    ? partsPaymentMessage(job)
    : (job.status === 'DIAGNOSTIC' && job.quote_approved_by_customer)
    ? "Not yet — thanks for approving the quote. We're getting the repair done and will text you as soon as it's ready."
    : pickVariant(job.status, smsCount) || fallbackStatusMessage(job.status)
  return {
    templateKey: 'AUTO_STATUS_REPLY',
    body: `Hi ${firstName} 👋\n\n${statusInfo}\n\nTrack it here: ${trackingLink}\nOur hours: ${shortHoursLink()}\n\nNFD Repairs`,
  }
}

// ---------------------------------------------------------------------------
// Visit confirmation: work out which day the customer plans to come in
// ---------------------------------------------------------------------------
const DAY_ALIASES: Record<string, number> = {
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3, weds: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6,
}

const DAY_NAME_RE = /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday|thurs|tues|weds|sun|mon|tue|wed|thur|thu|fri|sat)\b/i

/**
 * Resolve which day a visit message refers to.
 * Priority: "tomorrow" > explicit weekday > "weekend" > today-ish words >
 * explicit time ("at 3") > ambiguous — the customer named no day at all
 * ("see you then"), so don't guess: reply with the generic hours instead.
 */
function resolveVisitDay(msg: string, todayIdx: number, weeklyHours: WeeklyHours): { dayIdx: number; label: string; ambiguous?: boolean } {
  const lower = msg.toLowerCase()

  if (/\b(tomorrow|tomm?orrow|tomoz|tmr|tmrw)\b/.test(lower)) {
    return { dayIdx: (todayIdx + 1) % 7, label: 'tomorrow' }
  }

  const wd = lower.match(DAY_NAME_RE)
  if (wd) {
    const idx = DAY_ALIASES[wd[1]]
    const ahead = (idx - todayIdx + 7) % 7
    return { dayIdx: idx, label: ahead === 0 ? 'today' : ahead === 1 ? 'tomorrow' : `on ${DAY_NAMES[idx]}` }
  }

  if (/\b(the\s+)?week\s*end\b/.test(lower)) {
    if (todayIdx === 0 || todayIdx === 6) return { dayIdx: todayIdx, label: 'today' }
    return { dayIdx: 6, label: 'on Saturday' }
  }

  if (/\b(today|tonight|this\s+(morning|afternoon|evening)|later|soon|now|morning|afternoon|evening)\b/.test(lower)) {
    return { dayIdx: todayIdx, label: 'today' }
  }

  // Explicit time of day ("at 3", "3pm") — today if open, else next open day
  if (/(at|about|around|before|after|by|until)\s+\d{1,2}|\d{1,2}(:\d{2})?\s*(am|pm)/.test(lower)) {
    const todayHours = weeklyHours[DAY_NAMES[todayIdx]] || FALLBACK_HOURS[DAY_NAMES[todayIdx]]
    if (todayHours?.isOpen) {
      return { dayIdx: todayIdx, label: 'today' }
    }
    return nextOpenDay(weeklyHours, todayIdx, todayIdx)
  }

  // No day or time mentioned ("see you then") — don't guess
  return { dayIdx: todayIdx, label: 'today', ambiguous: true }
}

/** Find the next open day after `fromIdx` (exclusive). Label is relative to todayIdx. */
function nextOpenDay(weeklyHours: WeeklyHours, fromIdx: number, todayIdx: number): { dayIdx: number; label: string } {
  for (let i = 1; i <= 7; i++) {
    const idx = (fromIdx + i) % 7
    const h = weeklyHours[DAY_NAMES[idx]] || FALLBACK_HOURS[DAY_NAMES[idx]]
    if (h?.isOpen) {
      const ahead = (idx - todayIdx + 7) % 7
      return { dayIdx: idx, label: ahead === 0 ? 'today' : ahead === 1 ? 'tomorrow' : `on ${DAY_NAMES[idx]}` }
    }
  }
  return { dayIdx: todayIdx, label: 'today' }
}

/**
 * Build the visit-confirmation reply: "Yes, we're open tomorrow 10:00 AM - 3:00 PM —
 * pop in any time." Uses real opening hours for the day the customer names, so
 * staff don't have to manually reassure "yes, that's fine". If that day is
 * closed, says so and points them at the next open day instead.
 * `job` may be null for orphan visitors with no repair on file.
 */
async function buildVisitReply(message: string, job: any | null, supabase: SupabaseClient<any, any, any>): Promise<AutoReply> {
  const firstName = getFirstName(job?.customer_name)
  const { weeklyHours, specialHours } = await loadHoursSettings(supabase)

  // Special-hours note (holiday closure etc.) overrides — never guess around it
  if (specialHours?.active && specialHours?.note) {
    return {
      templateKey: 'AUTO_VISIT_CONFIRM',
      body: `Hi ${firstName} 👋\n\n${specialHours.note}\n\nIf that doesn't suit, just reply here.\n\nNFD Repairs`,
    }
  }

  const todayIdx = ukTodayIndex()
  const target = resolveVisitDay(message, todayIdx, weeklyHours)
  const dayHours = weeklyHours[DAY_NAMES[target.dayIdx]] || FALLBACK_HOURS[DAY_NAMES[target.dayIdx]]

  const readyLine = job && ['READY_TO_COLLECT', 'COMPLETED'].includes(job.status)
    ? `Your ${safeDeviceLabel(job.device_make, job.device_model)} is ready and waiting for you.\n\n`
    : ''

  // No specific day mentioned — confirm generically rather than state wrong hours
  if (target.ambiguous) {
    return {
      templateKey: 'AUTO_VISIT_CONFIRM',
      body: `Hi ${firstName} 👋\n\nYes, that's fine — pop in any time during opening hours, no appointment needed.\n\n${readyLine}Hours & directions: ${shortHoursLink()}\n\nSee you then!\nNFD Repairs`,
    }
  }

  if (dayHours?.isOpen && dayHours.formatted && dayHours.formatted !== 'Closed') {
    return {
      templateKey: 'AUTO_VISIT_CONFIRM',
      body: `Hi ${firstName} 👋\n\nYes, that's fine — we're open ${target.label} ${dayHours.formatted}. Just pop in any time, no appointment needed.\n\n${readyLine}See you ${target.dayIdx === todayIdx ? 'soon' : 'then'}!\nNFD Repairs`,
    }
  }

  // Closed that day — say so and point at the next open day
  const next = nextOpenDay(weeklyHours, target.dayIdx, todayIdx)
  const nextHours = weeklyHours[DAY_NAMES[next.dayIdx]] || FALLBACK_HOURS[DAY_NAMES[next.dayIdx]]
  return {
    templateKey: 'AUTO_VISIT_CONFIRM',
    body: `Hi ${firstName} 👋\n\nAh — we're actually closed ${target.label}. We're back ${next.label} ${nextHours.formatted}, so pop in any time then.\n\nFull hours & directions: ${shortHoursLink()}\n\nNFD Repairs`,
  }
}

async function detectAutoReply(message: string, job: any, smsCount: number = 0, supabase?: SupabaseClient): Promise<AutoReply | null> {
  const intent = detectSmsIntent(message)

  if (!intent) return null

  // --- Location intent ---
  if (intent === 'location') {
    return {
      templateKey: 'AUTO_LOCATION_REPLY',
      body: `Hi ${getFirstName(job.customer_name)},\n\nHere's where we are and our opening hours: nfdr.uk/h\n\nNFD Repairs`,
    }
  }

  // --- Opening hours intent ---
  if (intent === 'opening_hours') {
    return {
      templateKey: 'AUTO_OPENING_HOURS_REPLY',
      body: `Hi ${getFirstName(job.customer_name)} 👋\n\nOur opening hours and directions: nfdr.uk/h\n\nNFD Repairs`,
    }
  }

  // --- Collection intent ---
  if (intent === 'collection') {
    return {
      templateKey: 'AUTO_COLLECTION_REPLY',
      body: buildCollectionReply(job, smsCount),
    }
  }

  // --- Turnaround intent — query workload for accurate ETA ---
  if (intent === 'turnaround') {
    let workload: WorkloadInfo | null = null
    if (supabase) {
      workload = await queryWorkload(supabase, job)
    }
    return {
      templateKey: 'AUTO_TURNAROUND_REPLY',
      body: buildTurnaroundReply(job, smsCount, workload),
    }
  }

  // --- Done check intent ---
  if (intent === 'done_check') {
    return {
      templateKey: 'AUTO_DONE_CHECK_REPLY',
      body: buildDoneCheckReply(job, smsCount),
    }
  }

  // --- Visit confirmation intent ---
  if (intent === 'visit') {
    if (!supabase) return null
    return buildVisitReply(message, job, supabase)
  }

  // --- Update intent (default) ---
  return buildUpdateReply(job, smsCount)
}


