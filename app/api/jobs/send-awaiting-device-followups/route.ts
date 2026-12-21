import { NextRequest, NextResponse } from 'next/server'
import { sendEmail } from '@/lib/email'
import { isUkLandline } from '@/lib/landline-contact'
import { londonNow, parseSpecialDates, specialFor, DAY_NAMES } from '@/lib/opening-hours'
import { getFirstName, safeDeviceLabel } from '@/lib/sms-template'
import { shortHoursLink, shortTrackingLink } from '@/lib/utils'
import { createServiceClient, isWithinShopSendingHours, sendSms } from '@/lib/resilience'
import { requireCronSecret } from '@/lib/api-auth'
import { sendBookingExpiryNotices } from '@/lib/booking-expiry-notices'
import { isAwaitingDeviceFollowupDue, parseOpeningHours } from '@/lib/awaiting-device-followup'

export const maxDuration = 300

function escapeHtml(value: unknown): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

export async function GET(request: NextRequest) {
  const cronResponse = requireCronSecret(request)
  if (cronResponse) return cronResponse

  if (!(await isWithinShopSendingHours())) {
    return NextResponse.json({
      success: true,
      skipped: true,
      count: 0,
      message: 'Automatic texts wait until the shop is open',
    })
  }

  try {
    const supabase = createServiceClient()

    const { data: hoursSettings, error: hoursError } = await supabase
      .from('admin_settings')
      .select('key,value')
      .in('key', ['opening_hours', 'special_dates'])

    if (hoursError) throw hoursError
    const openingHours = parseOpeningHours(hoursSettings?.find(s => s.key === 'opening_hours')?.value)
    // Retain past special dates for counting trading days during holiday closures.
    const specials = parseSpecialDates(hoursSettings?.find(s => s.key === 'special_dates')?.value, '1900-01-01')
    const now = new Date()
    const today = londonNow(now)
    const special = specialFor(specials, today.date)
    if (special ? special.closed : !openingHours[DAY_NAMES[today.dayIdx]]?.isOpen) {
      return NextResponse.json({ success: true, skipped: true, count: 0, message: 'Shop closed today' })
    }
    const earliestBooking = new Date(now.getTime() - 5 * 86_400_000).toISOString()

    const { data: jobs, error } = await supabase
      .from('jobs')
      .select('id,job_ref,customer_name,customer_phone,customer_email,device_make,device_model,issue,status,source,device_in_shop,status_changed_at,created_at,updated_at,awaiting_device_followup_at,tracking_token,short_token,message_preference')
      .in('status', ['AWAITING_DEVICE', 'QUOTE_APPROVED', 'PARTS_ARRIVED'])
      .in('source', ['enquiry_conversion', 'sms_acceptance'])
      .eq('device_in_shop', false)
      .is('awaiting_device_followup_at', null)
      .is('booking_keep_open_at', null)
      .lt('created_at', earliestBooking)
      .order('created_at', { ascending: true })

    if (error) {
      console.error('[awaiting-device-followup] Query failed:', error)
      return NextResponse.json({ error: 'Failed to query awaiting-device jobs' }, { status: 500 })
    }

    let eligible = 0

    let contacted = 0
    let smsSent = 0
    let emailSent = 0
    let noContact = 0

    for (const job of jobs || []) {
      if (!(await isWithinShopSendingHours(supabase))) break
      // The customer or staff may have paused the job since the list was fetched.
      const { data: current, error: currentError } = await supabase.from('jobs')
        .select('booking_keep_open_at, awaiting_device_followup_at, device_in_shop, status, status_changed_at, updated_at, created_at, customer_phone, customer_email, message_preference')
        .eq('id', job.id).maybeSingle()
      if (currentError || !current || current.booking_keep_open_at || current.awaiting_device_followup_at ||
        current.device_in_shop !== false || current.status !== job.status) continue
      // Read engagement immediately before sending; a failed lookup must never
      // be interpreted as an inactive customer.
      const { data: context, error: contextError } = await supabase.rpc('booking_followup_context', { p_job_id: job.id })
      if (contextError || !context) {
        console.error('[awaiting-device-followup] Engagement lookup failed:', contextError)
        continue
      }
      if (!isAwaitingDeviceFollowupDue({ ...job, ...current, ...context }, openingHours, now, specials)) continue
      if (eligible >= 50) break
      eligible++
      const phone = current.customer_phone?.trim()
      const email = current.customer_email?.trim()
      const usableSms = Boolean(phone && !isUkLandline(phone))
      const useEmail = Boolean(email && (current.message_preference?.toLowerCase() === 'email' || !usableSms))
      const firstName = getFirstName(job.customer_name)
      const device = safeDeviceLabel(job.device_make, job.device_model)
      const trackingUrl = shortTrackingLink(job.short_token || job.tracking_token)
      const hoursUrl = shortHoursLink()

      const smsBody = `Hi ${firstName}! 👋\n\nJust checking you still want us to sort your ${device}. Your repair request is still open with us.\n\nIf you still want it done, just bring it in during opening hours, or reply if you need anything before coming in.\n\nHours: ${hoursUrl}\nTrack it: ${trackingUrl}\n\nNFD Repairs`
      const subject = `Still need your ${device} repair?`
      const emailText = `Hi ${firstName},\n\nJust checking you still want us to sort your ${device}. Your repair request is still open with us.\n\nIf you still want it done, just bring it in during opening hours, or reply if you need anything before coming in.\n\nOpening hours: ${hoursUrl}\nTrack your repair: ${trackingUrl}\n\nNFD Repairs`
      const emailHtml = `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#222;">
          <h2 style="color:#009B4D;">Still need your repair?</h2>
          <p>Hi ${escapeHtml(firstName)},</p>
          <p>Just checking you still want us to sort your <strong>${escapeHtml(device)}</strong>. Your repair request is still open with us.</p>
          <p>If you still want it done, just bring it in during opening hours, or reply if you need anything before coming in.</p>
          <p><a href="${escapeHtml(hoursUrl)}">Opening hours</a> &nbsp;·&nbsp; <a href="${escapeHtml(trackingUrl)}">Track your repair</a></p>
          <p>NFD Repairs</p>
        </div>`

      // Atomically claim the one-off reminder; concurrent cron runs or a newly
      // paused booking cannot send a second message.
      if (!(await isWithinShopSendingHours(supabase))) break
      const { data: claimed, error: claimError } = await supabase
        .from('jobs')
        .update({ awaiting_device_followup_at: now.toISOString() })
        .eq('id', job.id)
        .eq('status', job.status)
        .eq('device_in_shop', false)
        .is('booking_keep_open_at', null)
        .is('awaiting_device_followup_at', null)
        .select('id')
        .maybeSingle()
      if (claimError || !claimed) continue

      if (!(await isWithinShopSendingHours(supabase))) {
        // No send attempted: release this run's claim so it can retry.
        await supabase.from('jobs').update({ awaiting_device_followup_at: null }).eq('id', job.id).eq('awaiting_device_followup_at', now.toISOString())
        break
      }

      let smsOk = false
      let emailOk = false

      if (!useEmail && usableSms && phone) {
        try {
          const result = await sendSms(phone, smsBody)
          smsOk = result.ok
          if (smsOk) smsSent++

          await supabase.from('sms_logs').insert({
            job_id: job.id,
            template_key: 'AWAITING_DEVICE_FOLLOWUP',
            recipient_phone: phone,
            body_rendered: smsBody,
            status: result.ok ? (result.queued ? 'PENDING' : 'SENT') : 'FAILED',
            sent_at: result.ok && !result.queued ? now.toISOString() : null,
            error_message: result.ok
              ? (result.relayMessageId ? `relay_message_id:${result.relayMessageId}` : null)
              : String(result.body || '').slice(0, 500),
          } as any)
        } catch (error) {
          console.error(`[awaiting-device-followup] SMS failed for ${job.job_ref}:`, error)
        }
      }

      if (useEmail && email) {
        try {
          const result = await sendEmail(email, subject, emailHtml, emailText)
          emailOk = result.success === true
          if (emailOk) emailSent++

          await supabase.from('email_logs').insert({
            job_id: job.id,
            template_key: 'AWAITING_DEVICE_FOLLOWUP',
            subject,
            body_html: emailHtml,
            body_text: emailText,
            recipient_email: email,
            status: emailOk ? 'SENT' : 'FAILED',
            sent_at: emailOk ? now.toISOString() : null,
            error_message: emailOk ? null : String(result.error || 'Email send failed').slice(0, 500),
          } as any)
        } catch (error) {
          console.error(`[awaiting-device-followup] Email failed for ${job.job_ref}:`, error)
        }
      }

      if (!usableSms && !email) noContact++
      if (smsOk || emailOk) contacted++

      await supabase.from('job_events').insert({
        job_id: job.id,
        type: 'SYSTEM',
        message: 'One-off awaiting-device follow-up attempted',
        metadata: {
          sms_ok: smsOk,
          email_ok: emailOk,
          had_phone: Boolean(job.customer_phone),
          had_email: Boolean(job.customer_email),
        },
      } as any)
    }

    // Keep final booking notices in the existing daily reminder run.
    const expiry = await sendBookingExpiryNotices(supabase)
    return NextResponse.json({
      success: true,
      booking_expiry: expiry,
      eligible,
      contacted,
      sms_sent: smsSent,
      email_sent: emailSent,
      no_contact: noContact,
    })
  } catch (error) {
    console.error('[awaiting-device-followup] Unexpected error:', error)
    return NextResponse.json(
      { error: 'Internal server error', details: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
