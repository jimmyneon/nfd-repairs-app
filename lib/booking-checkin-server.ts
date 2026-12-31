import { createServiceClient } from '@/lib/resilience'
import { isCheckinId, isCheckinTotal } from '@/lib/booking-checkin'
import { sendStaffWebPush } from '@/lib/staff-web-push'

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

    await sendStaffWebPush(db, {
      title: 'Booking complete', body: 'Your customer has finished checking in.',
      type: 'BOOKING_CHECKIN_COMPLETE', jobId, url: '/app/jobs/' + jobId,
    }, { userId })

  } catch (error) {
    // A best-effort staff alert must never fail or delay the repair booking.
    console.warn('Booking check-in completion unavailable:', error instanceof Error ? error.message : 'database error')
  }
}
