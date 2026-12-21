import type { SupabaseClient } from '@supabase/supabase-js'
import { sendEmail } from '@/lib/email'
import { getFirstName, safeDeviceLabel } from '@/lib/sms-template'
import { shortTrackingLink, repairPaymentLink } from '@/lib/utils'
import { isUkLandline } from '@/lib/landline-contact'
import { isWithinShopSendingHours, sendSms } from '@/lib/resilience'

export const BOOKING_EXPIRY_NOTICE = 'BOOKING_EXPIRY_NOTICE'

type ExpiryJob = {
  id: string
  job_ref: string
  customer_name: string
  customer_phone: string | null
  customer_email: string | null
  device_make: string
  device_model: string
  status: string
  tracking_token: string
  short_token: string | null
  message_preference: string | null
  attempted_at: string
}

export function buildBookingExpiryNotice(job: ExpiryJob) {
  const name = getFirstName(job.customer_name) || 'there'
  const device = safeDeviceLabel(job.device_make, job.device_model)
  const deposit = job.status === 'AWAITING_DEPOSIT'
  const link = deposit ? repairPaymentLink(job) : shortTrackingLink(job.short_token || job.tracking_token)
  const nextStep = deposit
    ? 'If you still need the repair, you can arrange the deposit here or let us know.'
    : 'If you still need the repair, just bring it in or let us know.'
  const body = `Hi ${name},\n\nAre you still looking to get your ${device} repaired? We're keeping your booking open for another seven days, after which we'll close it if we haven't heard from you.\n\n${nextStep}\n${link}\n\nThanks,\nNFD Repairs`
  return { body, subject: `Still need your ${device} repair?` }
}

function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;')
}

/** Claim atomically, then send exactly one final notice by the preferred usable channel.
 * An unsuccessful or unconfirmed attempt never authorises automatic cancellation.
 */
export async function sendBookingExpiryNotices(supabase: SupabaseClient) {
  if (!(await isWithinShopSendingHours(supabase))) return { claimed: 0, accepted: 0, failed: 0 }
  const { data, error } = await supabase.rpc('claim_booking_expiry_notices', { p_limit: 10 })
  if (error) throw new Error(`Unable to claim booking expiry notices: ${error.message}`)
  const jobs = (data || []) as ExpiryJob[]
  let accepted = 0
  let failed = 0
  for (const job of jobs) {
    // A claim is not permission to send to a job that changed since selection.
    const { data: current, error: currentError } = await supabase
      .from('jobs')
      .select('status, device_in_shop, payment_received, deposit_received, customer_phone, customer_email, booking_expiry_notice_attempted_at, booking_keep_open_at')
      .eq('id', job.id)
      .maybeSingle()
    if (currentError || !current || current.status !== job.status || current.device_in_shop !== false ||
        current.payment_received || current.deposit_received || current.booking_keep_open_at ||
        Date.parse(current.booking_expiry_notice_attempted_at || '') !== Date.parse(job.attempted_at) ||
        current.customer_phone !== job.customer_phone || current.customer_email !== job.customer_email) {
      await supabase.from('job_events').insert({
        job_id: job.id, type: 'SYSTEM', message: 'Final booking reminder skipped after claim; staff review required',
      })
      failed++
      continue
    }
    const { body, subject } = buildBookingExpiryNotice(job)
    const phone = job.customer_phone?.trim()
    const email = job.customer_email?.trim()
    const usableSms = Boolean(phone && !isUkLandline(phone))
    const preference = job.message_preference?.toLowerCase()
    const useEmail = Boolean(email && (preference === 'email' || !usableSms))
    if (!(await isWithinShopSendingHours(supabase))) {
      // The claim has not sent anything. Release it so the next open day can retry.
      await supabase.from('jobs').update({ booking_expiry_notice_attempted_at: null })
        .eq('id', job.id).eq('booking_expiry_notice_attempted_at', job.attempted_at)
      continue
    }
    let ok = false
    try {
      if (useEmail && email) {
        const html = '<div style="font-family:Arial,sans-serif;white-space:pre-wrap">' + escapeHtml(body) + '</div>'
        const result = await sendEmail(email, subject, html, body)
        const { error: logError } = await supabase.from('email_logs').insert({
          job_id: job.id, template_key: BOOKING_EXPIRY_NOTICE, recipient_email: email,
          subject, body_html: html, body_text: body, status: result.success ? 'SENT' : 'FAILED',
          sent_at: result.success ? new Date().toISOString() : null,
          error_message: result.success ? null : String(result.error || 'Email send failed').slice(0, 500),
        })
        ok = Boolean(result.success && !logError)
      } else if (usableSms && phone) {
        const result = await sendSms(phone, body)
        const { error: logError } = await supabase.from('sms_logs').insert({
          job_id: job.id, template_key: BOOKING_EXPIRY_NOTICE, recipient_phone: phone,
          body_rendered: body, status: result.ok ? (result.queued ? 'PENDING' : 'SENT') : 'FAILED',
          sent_at: result.ok && !result.queued ? new Date().toISOString() : null,
          error_message: result.ok ? (result.relayMessageId ? `relay_message_id:${result.relayMessageId}` : null)
            : String(result.body || 'SMS send failed').slice(0, 500),
        })
        ok = Boolean(result.ok && !logError)
      }
    } catch (err) {
      console.error(`[booking-expiry] Notice failed for ${job.job_ref}:`, err)
    }
    if (ok) accepted++
    else failed++
    await supabase.from('job_events').insert({
      job_id: job.id, type: 'SYSTEM',
      message: ok ? 'Final booking expiry reminder accepted; seven-day grace starts when sent'
        : 'Final booking expiry reminder unconfirmed; no automatic cancellation',
      metadata: { notice_accepted: ok, channel: useEmail ? 'email' : usableSms ? 'sms' : 'none' },
    })
  }
  return { claimed: jobs.length, accepted, failed }
}
