import { unrepairedCollectionSms } from '@/lib/status-messages'
import { jobPaymentState } from '@/lib/job-payment-state'
import { NextRequest, NextResponse } from 'next/server'
import { getFirstName, renderSmsTemplate, safeDeviceLabel } from '@/lib/sms-template'
import { repairPaymentLink, shortTrackingLink, shortHoursLink, shortFastDropoffLink } from '@/lib/utils'
import { createServiceClient, supabaseRetry, fetchWithTimeout } from '@/lib/resilience'
import { requireStaffOrCron } from '@/lib/api-auth'
import { SHOP_INFO } from '@/lib/constants'
import { deliverJobContactUpdates } from '@/lib/job-contact-updates'
import { isUkLandline } from '@/lib/landline-contact'

export const maxDuration = 300;

export async function POST(request: NextRequest) {
  const authResponse = await requireStaffOrCron(request)
  if (authResponse) return authResponse

  try {
    const { jobId, status, sendPriceInSms, sendPaymentLinkInSms } = await request.json()

    if (!jobId || !status) {
      return NextResponse.json(
        { error: 'Missing jobId or status' },
        { status: 400 }
      )
    }

    // Use service role key for server-side operations
    const supabase = createServiceClient()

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
      return NextResponse.json({ success: true, message: 'Postal HDMI job — customer comms handled by email via ps5hdmirepair.co.uk' })
    }

    try { await deliverJobContactUpdates(supabase, jobId) } catch { console.error('[contact updates] Deferred to the regular SMS drain') }

    // Special handling for PARTS_ARRIVED: Don't send SMS if device already in shop
    if (status === 'PARTS_ARRIVED' && job.device_in_shop) {
      console.log(`PARTS_ARRIVED: Device already in shop for job ${job.job_ref} - skipping SMS`)
      return NextResponse.json({ 
        success: true, 
        message: 'Device already in shop - no need to notify customer to bring device in' 
      })
    }

    // Check notification config to see if SMS should be sent for this status
    const { data: config } = await supabase
      .from('notification_config')
      .select('send_sms, is_active')
      .eq('status_key', status)
      .single()

    if (config && (!config.send_sms || !config.is_active)) {
      console.log(`SMS disabled for status: ${status}`)
      
      // Special handling for COLLECTED status - schedule post-collection SMS
      if (status === 'COLLECTED') {
        try {
          const appUrl = 'https://nfd-repairs-app.vercel.app'
          await fetch(`${appUrl}/api/jobs/schedule-collection-sms`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.CRON_SECRET}` },
            body: JSON.stringify({ jobId })
          })
          console.log('Post-collection SMS scheduled for job:', job.job_ref)
        } catch (error) {
          console.error('Failed to schedule post-collection SMS:', error)
        }
      }
      
      return NextResponse.json({ 
        success: true, 
        message: 'SMS disabled for this status' 
      })
    }

    // Special handling for COLLECTED status - schedule post-collection SMS FIRST
    // This must run before template check since there's no immediate COLLECTED SMS template
    if (status === 'COLLECTED') {
      try {
        const appUrl = 'https://nfd-repairs-app.vercel.app'
        await fetch(`${appUrl}/api/jobs/schedule-collection-sms`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.CRON_SECRET}` },
          body: JSON.stringify({ jobId })
        })
        console.log('Post-collection SMS scheduled for job:', job.job_ref)
      } catch (error) {
        console.error('Failed to schedule post-collection SMS:', error)
      }
      
      // COLLECTED status doesn't send immediate SMS, only schedules future review SMS
      return NextResponse.json({ 
        success: true, 
        message: 'Post-collection SMS scheduled' 
      })
    }

    // Special handling for COMPLETED status - if no review request was sent at COLLECTED,
    // trigger it now (covers cases where COLLECTED was skipped via manual status change)
    if (status === 'COMPLETED' && !job.post_collection_sms_sent_at) {
      // Only trigger if customer isn't flagged and repair was fixed (or outcome not set)
      const shouldSendReview = job.repair_outcome !== 'unrepaired'
      
      if (shouldSendReview) {
        try {
          const appUrl = 'https://nfd-repairs-app.vercel.app'
          await fetch(`${appUrl}/api/jobs/schedule-collection-sms`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.CRON_SECRET}` },
            body: JSON.stringify({ jobId })
          })
          console.log('Post-collection SMS scheduled for COMPLETED job (missed at COLLECTED):', job.job_ref)
        } catch (error) {
          console.error('Failed to schedule post-collection SMS for COMPLETED job:', error)
        }
      }
    }

    if (isUkLandline(job.customer_phone)) {
      return NextResponse.json({ success: true, message: 'Landline — SMS skipped. Use Alex for diagnostics or collection.' })
    }

    // Email-only jobs have no number to text — the status email path handles
    // them separately, so never queue an SMS that can only fail.
    if (!job.customer_phone || !String(job.customer_phone).trim()) {
      console.log(`Job ${job.job_ref} has no customer phone — skipping SMS queue for ${status}`)
      return NextResponse.json({ success: true, message: 'No customer phone — SMS skipped' })
    }

    // Only send SMS for key status changes
    const smsStatuses = ['QUOTE_APPROVED', 'AWAITING_DEVICE', 'RECEIVED', 'DROPPED_OFF', 'AWAITING_DEPOSIT', 'PARTS_ORDERED', 'PARTS_ARRIVED', 'IN_REPAIR', 'READY_TO_COLLECT', 'COMPLETED', 'CANCELLED', 'DELAYED']
    
    if (!smsStatuses.includes(status)) {
      console.log(`Status ${status} does not trigger SMS notification`)
      return NextResponse.json({ success: true, message: 'Status does not trigger SMS' })
    }

    // Map status to template key (AWAITING_DEPOSIT uses DEPOSIT_REQUIRED template)
    const templateKey = status === 'AWAITING_DEPOSIT' ? 'DEPOSIT_REQUIRED' : status

    // Get SMS template for this status
    const { data: template } = await supabase
      .from('sms_templates')
      .select('*')
      .eq('key', templateKey)
      .eq('is_active', true)
      .single()

    if (!template || !template.body) {
      console.log(`No active SMS template found for status: ${status}`)
      return NextResponse.json({ success: true, message: 'No template for this status' })
    }

    // Build tracking URL (use hardcoded URL since NEXT_PUBLIC_ vars not available in API routes)
    const trackingUrl = shortTrackingLink(job.short_token || job.tracking_token)
    const depositUrl = repairPaymentLink(job)

    // Fetch links from admin settings (never hardcode location or hours)
    const { data: mapsSettings } = await supabase
      .from('admin_settings')
      .select('value')
      .eq('key', 'google_maps_link')
      .single()

    const { data: hoursSettings } = await supabase
      .from('admin_settings')
      .select('value')
      .eq('key', 'opening_hours_link')
      .single()

    const googleMapsLink = mapsSettings?.value || 'https://maps.app.goo.gl/oVczouUePXkRbrKb7'
    const hoursLink = hoursSettings?.value || shortHoursLink()

    // Only show the maps link when the customer actually needs to travel
    // (device not in shop, or it's ready to collect)
    const includeMapsLink = !job.device_in_shop || status === 'READY_TO_COLLECT'
    const mapsLink = includeMapsLink ? googleMapsLink : ''

    // Only include price if it's > 0, the caller hasn't disabled it, and the customer hasn't already paid
    const hasValidPrice = job.price_total && parseFloat(job.price_total.toString()) > 0
    const includePrice = hasValidPrice && sendPriceInSms !== false && !job.payment_received
    const priceValue = includePrice ? job.price_total!.toString() : ''

    // Work out what's already been paid (Stripe checkouts + a staff-marked
    // deposit + in-shop part payments) so the balance in the message is real.
    const { data: srcEnquiry, error: enquiryReadError } = await supabase
      .from('enquiries')
      .select('enquiry_ref')
      .eq('converted_job_id', job.id)
      .maybeSingle()
    if (enquiryReadError) throw enquiryReadError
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
    const payState = jobPaymentState(job, paidRows || [])

    // Calculate balance remaining after every payment (empty if 0 or fully paid)
    const depositAmount = job.deposit_received ? parseFloat((job.deposit_amount || 0).toString()) : 0
    const balanceNum = payState.balance / 100
    const paidSoFarNum = payState.paid / 100
    const balanceRemaining = balanceNum > 0 ? balanceNum.toFixed(2) : ''
    const paidSoFarStr = paidSoFarNum > 0 ? paidSoFarNum.toFixed(2) : ''
    const depositPaidStr = job.deposit_received && depositAmount > 0 ? depositAmount.toFixed(2) : ''

    // One-line payment status for templates — only ever a full sentence or
    // empty, so it can sit on its own line and disappear cleanly.
    const paymentLine = !hasValidPrice || sendPriceInSms === false
      ? ''
      : job.payment_received || (payState.total > 0 && payState.balance === 0)
        ? 'Paid in full — thank you.'
        : paidSoFarNum > 0
          ? `£${paidSoFarStr} already paid — £${balanceRemaining} left to pay on collection.`
          : ''
    // The pay link only goes out when there's actually money left to take
    // and the caller hasn't opted out of asking for it.
    const paymentLink = payState.canPay && balanceNum > 0 && sendPriceInSms !== false && sendPaymentLinkInSms !== false
      ? depositUrl
      : ''

    // Sanitise device labels so customers never see "your To be added is now booked in"
    const safeDevice = safeDeviceLabel(job.device_make, job.device_model)

    let smsBody = renderSmsTemplate(template.body, {
      customer_name: job.customer_name,
      first_name: getFirstName(job.customer_name),
      device_make: job.device_make,
      device_model: safeDevice,
      device_summary: safeDevice,
      repair_summary: job.issue || '',
      price_total: priceValue,
      balance_remaining: balanceRemaining,
      paid_so_far: paidSoFarStr,
      deposit_paid: depositPaidStr,
      payment_line: paymentLine,
      payment_link: paymentLink,
      tracking_link: trackingUrl,
      job_ref: job.job_ref,
      google_maps_link: mapsLink,
      location_link: mapsLink,
      hours_link: includeMapsLink ? hoursLink : '',
      shop_address: includeMapsLink ? 'Lymington, Hampshire' : '',
      opening_times: includeMapsLink ? SHOP_INFO.opening_times : '',
      deposit_amount: job.deposit_required ? (job.deposit_amount?.toString() || '20.00') : '',
      deposit_link: job.deposit_required ? depositUrl : '',
      delay_reason: status === 'DELAYED' ? (job.delay_reason || '') : '',
      delay_notes: status === 'DELAYED' ? (job.delay_notes || '') : '',
    })

    if (job.repair_outcome === 'unrepaired' && status === 'READY_TO_COLLECT') {
      smsBody = unrepairedCollectionSms(job, { trackingUrl, mapsUrl: googleMapsLink, price: includePrice ? priceValue : undefined })
    }

    // Clean up price-related lines when price was intentionally omitted
    if (!includePrice) {
      smsBody = smsBody
        .replace(/^The total is £\s*$/gim, '')
        .replace(/^The quoted price is £\s*$/gim, '')
        .replace(/£\s*repair/gi, 'repair')
        .replace(/£\s*for your/gi, 'for your')
        .replace(/^.*£\s*$/gim, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    }

    // Clean up empty deposit/balance lines
    if (!depositPaidStr) {
      smsBody = smsBody
        .replace(/^.*Deposit paid: £\s*$/gim, '')
        .replace(/^.*deposit of £\s*has been paid.*$/gim, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    }
    if (!balanceRemaining) {
      smsBody = smsBody
        .replace(/^.*Balance to pay: £\s*$/gim, '')
        .replace(/^.*balance of £\s*on collection.*$/gim, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    }

    // Clean up any dangling labels if the maps link was intentionally omitted
    if (!includeMapsLink) {
      smsBody = smsBody
        .replace(/^Find us: ?$/gim, '')
        .replace(/^Find us and check our hours: ?$/gim, '')
        .replace(/^Check our opening times before coming: ?$/gim, '')
        .replace(/^Drop it in whenever you're ready: ?$/gim, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    }

    // If the customer still has the device and the repair is ready for drop-off,
    // offer the optional one-minute agreement so they can hand over the device
    // and leave immediately. They can ignore it and complete check-in in-store.
    if (
      (status === 'AWAITING_DEVICE' || status === 'PARTS_ARRIVED') &&
      !job.device_in_shop &&
      !job.terms_accepted &&
      job.tracking_token
    ) {
      const fastDropoffUrl = shortFastDropoffLink(job.tracking_token)
      const fastDropoffBlock = `⚡ Want a quicker drop-off? Complete the 1-minute repair agreement before you come, then simply hand us the device and go:\n${fastDropoffUrl}\n\nOr ignore this and we’ll do it with you when you arrive.`
      const signature = 'NFD Repairs'
      const trimmedBody = smsBody.trimEnd()
      if (trimmedBody.endsWith(signature)) {
        smsBody = trimmedBody.slice(0, -signature.length).trimEnd() + `\n\n${fastDropoffBlock}\n\n${signature}`
      } else {
        smsBody = trimmedBody + `\n\n${fastDropoffBlock}`
      }
    }

    // DYNAMIC MESSAGING: For RECEIVED status, add email notification info if customer has email
    if (status === 'RECEIVED' && job.customer_email) {
      smsBody += '\n\nYou\'ll receive updates by text and email throughout the repair. Please check your junk folder if you don\'t see our emails.'
    } else if (status === 'RECEIVED' && !job.customer_email) {
      smsBody += '\n\nWe\'ll text you when it\'s ready for collection.'
    }

    // Add footer to READY_TO_COLLECT SMS so customers who already collected can ignore it
    if (status === 'READY_TO_COLLECT' && smsBody && smsBody.trim()) {
      smsBody += "\n\nIf you've already collected your device, please ignore this message."
    }

    // Guard: don't queue empty SMS (causes MacroDroid failures)
    if (!smsBody || !smsBody.trim()) {
      console.error(`SMS body is empty for job ${job.job_ref}, status ${status} - not queuing`)
      return NextResponse.json(
        { error: 'SMS body is empty - template may be missing or malformed' },
        { status: 500 }
      )
    }

    // Queue SMS
    const { data: smsLog, error: smsError }: any = await supabaseRetry(() =>
      supabase
        .from('sms_logs')
        .insert({
          job_id: jobId,
          template_key: templateKey,
          body_rendered: smsBody,
          status: 'PENDING',
        })
        .select()
        .single()
    )

    if (smsError) {
      console.error('Failed to queue SMS:', smsError)
      return NextResponse.json(
        { error: 'Failed to queue SMS' },
        { status: 500 }
      )
    }

    // Automatically send the SMS
    if (smsLog) {
      try {
        console.log('📤 Triggering SMS send for job:', job.job_ref, 'sms_log_id:', smsLog.id)
        // Use hardcoded URL since NEXT_PUBLIC_ vars aren't available in API routes
        const appUrl = 'https://nfd-repairs-app.vercel.app'
        const response = await fetchWithTimeout(`${appUrl}/api/sms/send`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.CRON_SECRET}` },
          body: JSON.stringify({ sms_log_id: smsLog.id }),
        }, 15000)
        console.log('SMS send trigger response:', response.status, response.ok)
      } catch (error) {
        console.error('❌ Failed to trigger SMS send:', error)
      }
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error in queue-status-sms:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

