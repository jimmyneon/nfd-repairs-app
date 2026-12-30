import { createServiceClient } from '@/lib/resilience'
import { isCheckinId, isCheckinTotal, isTrustedPushEndpoint } from '@/lib/booking-checkin'
import webpush from 'web-push'

// Only invoked after the job save succeeds. Atomic RPC ensures retries and
// late progress heartbeats never generate duplicate completion alerts.
export async function completeBookingCheckin(userId: string, sessionId: unknown, total: unknown, jobId: string) {
  if (!isCheckinId(sessionId) || !isCheckinTotal(total) || !isCheckinId(jobId)) return
  try {
    const db = createServiceClient()
    const { data: changed, error } = await db.rpc('record_booking_checkin', {
      p_user_id: userId, p_session_id: sessionId, p_sequence: 0,
      p_step: total, p_total: total, p_stage: 'complete', p_job_id: jobId,
    })
    if (error) throw error
    if (!changed) return

    const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
    const privateKey = process.env.VAPID_PRIVATE_KEY
    if (!publicKey || !privateKey) return
    const { data: devices, error: deviceError } = await db.from('booking_checkin_alert_devices')
      .select('endpoint,p256dh,auth').eq('user_id', userId)
    if (deviceError) throw deviceError

    const payload = JSON.stringify({
      title: 'Booking complete', body: 'Your customer has finished checking in.',
      type: 'BOOKING_CHECKIN_COMPLETE', jobId, url: '/app/jobs/' + jobId,
    })
    await Promise.all((devices || []).map(async device => {
      if (!isTrustedPushEndpoint(device.endpoint)) return
      try {
        await webpush.sendNotification({ endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } }, payload, {
          TTL: 60, timeout: 8000,
          vapidDetails: { subject: 'mailto:nfdrepairs@gmail.com', publicKey, privateKey },
        })
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode
        if (status === 404 || status === 410) {
          await db.from('booking_checkin_alert_devices').delete().eq('endpoint', device.endpoint).eq('user_id', userId)
        }
        console.warn('Booking check-in push unavailable:', status || 'delivery error')
      }
    }))
  } catch (error) {
    // A best-effort staff alert must never fail or delay the repair booking.
    console.warn('Booking check-in completion unavailable:', error instanceof Error ? error.message : 'database error')
  }
}
