import { getEnquiryQueue, isEnquiryAccepted, enquiryActionLabel, enquiryChannel, enquiryNextStep } from './enquiry-inbox'
import { createServiceClient } from './resilience'
import { sendStaffWebPush, logStaffAlertDelivery } from './staff-web-push'

type Client = ReturnType<typeof createServiceClient>
export const QUOTE_ALERT_FIELDS = 'id,enquiry_ref,enquiry_type,status,created_at,updated_at,staff_handled_at,staff_review_requested_at,customer_activity_at,responded_at,quote_sent_at,quoted_price,converted_job_id,converted_to_job,repair_reserved,proceed_with_repair,hesitation_reason,customer_budget,part_reserved,customer_notes,customer_name,device_make,device_model,repair_type,intake_channel,quote_source,quote_type,help_type,additional_info'

export function quoteReminderHours(now = new Date()): boolean {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'short', hour: 'numeric', hourCycle: 'h23' }).formatToParts(now)
  const day = parts.find(p => p.type === 'weekday')?.value
  const hour = Number(parts.find(p => p.type === 'hour')?.value)
  return day !== 'Tue' && day !== 'Sun' && hour >= 10 && hour < (day === 'Sat' ? 15 : 17)
}

export function quoteReminderMessage(enquiries: any[]) {
  const ordered = [...enquiries].sort((a, b) => Number(isEnquiryAccepted(b)) - Number(isEnquiryAccepted(a)))
  const accepted = ordered.filter(isEnquiryAccepted).length
  const title = accepted ? `${accepted} accepted ${accepted === 1 ? 'quote needs' : 'quotes need'} action` : ordered.length === 1 ? `${enquiryActionLabel(ordered[0])} — action needed` : `${ordered.length} quotes need attention`
  const detail = ordered.slice(0, 3).map(e => `${enquiryActionLabel(e)} · ${enquiryChannel(e).label} · ${e.customer_name}: ${e.device_model || e.device_make || 'repair'}${Number(e.quoted_price) > 0 ? ` (£${Number(e.quoted_price).toFixed(2)})` : ''}`).join('; ')
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://nfd-repairs-app.vercel.app'
  const deepLink = `${appUrl}/app/enquiries${ordered.length === 1 ? `?ref=${encodeURIComponent(ordered[0].enquiry_ref)}` : ''}`
  const nativeBody = ordered.slice(0, 3).map(e => `${enquiryChannel(e).label}: ${e.device_model || e.device_make || 'repair'}`).join('; ')
  return { title, nativeBody, body: `${detail}${ordered.length > 3 ? `; +${ordered.length - 3} more` : ''}. ${accepted ? 'Check stock and arrange the repair. ' : ''}Open the enquiry and mark Dealt with to stop reminders.`, deepLink }
}

async function deliverStaffQuoteReminder(db: Client, message: ReturnType<typeof quoteReminderMessage>) {
  const native = await sendStaffWebPush(db, {
    title: message.title, body: message.nativeBody + ' — review in the enquiry inbox.',
    type: 'ACTION_REQUIRED', url: message.deepLink, tag: 'quote-action-required',
  })
  if (native.sent > 0) return 'web-push'
  if (native.suppressed) return 'suppressed'
  if (!native.shouldFallback) throw Error('Web push unavailable; legacy fallback disabled')
  try {
    const response = await fetch(process.env.NOTIFY_API_URL || 'https://notify-50nol3u3c-jimmys-projects-9bf84ee4.vercel.app/api/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ app_id: 'nfd-repairs', title: message.title, body: message.body, category: 'status_update', priority: 'high', deep_link: message.deepLink, data: { notification_tag: 'quote-action-required' } }),
    })
    if (!response.ok) throw Error('Notify unavailable')
    const result = await response.json()
    if (result.success !== true || !(result.sent > 0)) throw Error('No device accepted the alert')
    await logStaffAlertDelivery(db, 'ACTION_REQUIRED', 'nf-hub', 'accepted')
    return 'nf-hub'
  } catch {
    await logStaffAlertDelivery(db, 'ACTION_REQUIRED', 'nf-hub', 'failed')
    // Staff alert endpoint only: this is never the customer SMS webhook.
    const response = await fetch(process.env.MACRODROID_NOTIFICATION_WEBHOOK_URL || 'https://trigger.macrodroid.com/4e59ada0-b4c6-443d-b189-3c7aa21a8454/repair-request', {
      method: 'POST', body: message.deepLink, signal: AbortSignal.timeout(8000),
    })
    await logStaffAlertDelivery(db, 'ACTION_REQUIRED', 'macrodroid', response.ok ? 'accepted' : 'failed')
    if (!response.ok) throw Error('Staff notification channels unavailable')
    return 'macrodroid'
  }
}

export async function runStaffQuoteReminders(db: Client, now = new Date()) {
  const { data: claims, error } = await db.rpc('claim_staff_quote_reminders', { p_repeat_allowed: quoteReminderHours(now) })
  if (error) throw error
  if (!claims?.length) return { sent: 0, skipped: 0 }
  const token = claims[0].claim_token
  const ids = claims.map((row: any) => row.enquiry_id)
  const finish = async (selected: string[], outcome: 'sent' | 'retry' | 'cancel') => {
    if (!selected.length) return
    const { error } = await db.rpc('finish_staff_quote_reminders', { p_claim_token: token, p_enquiry_ids: selected, p_outcome: outcome })
    if (error) throw error
  }
  try {
    // Re-read after claiming. Viewing/reading an alert never counts as acknowledgement.
    const { data, error } = await db.from('enquiries').select(QUOTE_ALERT_FIELDS).in('id', ids)
    if (error) throw error
    const actionable = (data || []).filter(e => e.enquiry_type === 'repair_quote' && getEnquiryQueue(e) === 'inbox')
    const activeIds = new Set(actionable.map(e => e.id))
    await finish(ids.filter((id: string) => !activeIds.has(id)), 'cancel')
    if (!actionable.length) return { sent: 0, skipped: ids.length }
    // One stable row per enquiry prevents a new unread row on every reminder.
    const notifications = actionable.map(enquiry => ({
      id: claims.find((row: any) => row.enquiry_id === enquiry.id).notification_id,
      type: 'ACTION_REQUIRED', title: `${enquiryActionLabel(enquiry)} — action required`,
      body: `${enquiry.customer_name} · ${enquiryChannel(enquiry).label} · ${enquiry.device_model || enquiry.device_make || 'Repair'} — ${enquiryNextStep(enquiry)}. Mark Dealt with when finished.`,
      link: `/app/enquiries?ref=${encodeURIComponent(enquiry.enquiry_ref)}`, is_read: false,
    }))
    const { error: notificationError } = await db.from('notifications').upsert(notifications, { onConflict: 'id' })
    if (notificationError) throw notificationError
    // Acknowledgement can arrive while unread rows are being saved. Check again
    // immediately before contacting the phone-alert service.
    const { data: latest, error: latestError } = await db.from('enquiries').select(QUOTE_ALERT_FIELDS).in('id', [...activeIds])
    if (latestError) throw latestError
    const remaining = (latest || []).filter(e => e.enquiry_type === 'repair_quote' && getEnquiryQueue(e) === 'inbox')
    const remainingIds = new Set(remaining.map(e => e.id))
    const stopped = [...activeIds].filter(id => !remainingIds.has(id)) as string[]
    if (stopped.length) {
      const notificationIds = claims.filter((row: any) => stopped.includes(row.enquiry_id)).map((row: any) => row.notification_id)
      const { error } = await db.from('notifications').update({ is_read: true }).in('id', notificationIds)
      if (error) throw error
      await finish(stopped, 'cancel')
    }
    if (!remaining.length) return { sent: 0, skipped: ids.length }
    const channel = await deliverStaffQuoteReminder(db, quoteReminderMessage(remaining))
    await finish([...remainingIds] as string[], 'sent')
    return { sent: remaining.length, skipped: ids.length - remaining.length, channel }
  } catch (error) {
    await finish(ids, 'retry')
    throw error
  }
}
