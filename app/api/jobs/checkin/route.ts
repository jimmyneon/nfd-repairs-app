import { NextRequest, NextResponse } from 'next/server'
import { waitUntil } from '@vercel/functions'
import { requireStaffUser } from '@/lib/api-auth'
import { createServiceClient } from '@/lib/resilience'
import { CHECKIN_VISIBLE_MS, isCheckinId, isCheckinProgress, isCheckinTotal, isTrustedPushEndpoint } from '@/lib/booking-checkin'
import { completeBookingCheckin } from '@/lib/booking-checkin-server'
import { sendStaffWebPush } from '@/lib/staff-web-push'
import { normaliseStaffPushPreferences, STAFF_PUSH_CATEGORIES } from '@/lib/staff-push-preferences'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers })

export async function GET(request: NextRequest) {
  const { user, response } = await requireStaffUser(request)
  if (response || !user) return response || json({ error: 'Sign in required' }, 401)
  const db = createServiceClient()
  const { data, error } = await db.from('booking_checkin_sessions')
    .select('session_id,step,total,stage,job_id,updated_at')
    .eq('user_id', user.id)
    .gte('updated_at', new Date(Date.now() - CHECKIN_VISIBLE_MS).toISOString())
    .order('updated_at', { ascending: false }).limit(10)
  if (error) return json({ error: 'Check-in status unavailable' }, 503)
  return json({ sessions: data || [] })
}

export async function POST(request: NextRequest) {
  const { user, response } = await requireStaffUser(request)
  if (response || !user) return response || json({ error: 'Sign in required' }, 401)
  let body
  try { body = await request.json() } catch { return json({ error: 'Invalid request' }, 400) }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Invalid request' }, 400)
  const db = createServiceClient()
  if (body.action === 'progress') {
    if (!isCheckinProgress(body)) return json({ error: 'Invalid progress' }, 400)
    const { error } = await db.rpc('record_booking_checkin', {
      p_user_id: user.id, p_session_id: body.sessionId, p_sequence: body.sequence,
      p_step: body.step, p_total: body.total, p_stage: body.stage, p_job_id: null,
    })
    if (error) return json({ error: 'Check-in status unavailable' }, 503)
    // Best-effort retention, independent of customer booking and progress.
    if (body.sequence === 1) waitUntil(Promise.resolve(db.from('booking_checkin_sessions').delete()
      .eq('user_id', user.id).lt('updated_at', new Date(Date.now() - 86400000).toISOString())).catch(() => {}))
    return json({ ok: true })
  }
  if (body.action === 'complete') {
    if (!isCheckinId(body.sessionId) || !isCheckinId(body.jobId) || !isCheckinTotal(body.total)) return json({ error: 'Invalid completion' }, 400)
    // Existing-job onboarding saves through the existing authenticated path.
    // A client completion may only refer to a recently completed real job.
    const { data: job, error } = await db.from('jobs').select('id,onboarding_completed_at')
      .eq('id', body.jobId).eq('onboarding_completed', true).maybeSingle()
    if (error || !job?.onboarding_completed_at || Date.now() - Date.parse(job.onboarding_completed_at) > 10 * 60 * 1000) {
      return json({ error: 'Booking is not confirmed' }, 409)
    }
    waitUntil(completeBookingCheckin(user.id, body.sessionId, body.total, job.id))
    return json({ ok: true })
  }
  if (body.action === 'device-status') {
    if (!isTrustedPushEndpoint(body.endpoint)) return json({ enabled: false })
    const { data, error } = await db.from('booking_checkin_alert_devices').select('endpoint,enabled,preferences,legacy_fallback,expired_at')
      .eq('endpoint', body.endpoint).eq('user_id', user.id).maybeSingle()
    return error ? json({ error: 'Alert status unavailable' }, 503) : json({
      enabled: !!data && data.enabled !== false && !data.expired_at,
      preferences: normaliseStaffPushPreferences(data?.preferences),
      legacyFallback: data?.legacy_fallback !== false,
      expired: Boolean(data?.expired_at),
    })
  }
  if (body.action === 'device-preferences') {
    if (!isTrustedPushEndpoint(body.endpoint) || typeof body.legacyFallback !== 'boolean' ||
      !body.preferences || typeof body.preferences !== 'object' || Array.isArray(body.preferences) ||
      !STAFF_PUSH_CATEGORIES.every(category => typeof body.preferences[category.key] === 'boolean')) {
      return json({ error: 'Invalid notification preferences' }, 400)
    }
    const { data, error } = await db.from('booking_checkin_alert_devices').update({
      preferences: normaliseStaffPushPreferences(body.preferences), legacy_fallback: body.legacyFallback, updated_at: new Date().toISOString(),
    }).eq('endpoint', body.endpoint).eq('user_id', user.id).select('endpoint').maybeSingle()
    return error || !data ? json({ error: 'Could not save preferences' }, 503) : json({ ok: true })
  }
  if (body.action === 'test-alert') {
    if (!isTrustedPushEndpoint(body.endpoint)) return json({ error: 'Invalid device' }, 400)
    const result = await sendStaffWebPush(db, {
      title: 'NFD Repairs test', body: 'Staff push notifications are working.',
      url: '/app/jobs', type: 'TEST', tag: 'staff-test',
    }, { userId: user.id, endpoint: body.endpoint })
    return result.sent > 0 ? json({ ok: true }) : json({ error: 'Test not accepted. Check or re-enable notifications.' }, 503)
  }
  if (body.action === 'alert-device') {
    const subscription = body.subscription
    if (typeof body.enabled !== 'boolean' || !isTrustedPushEndpoint(subscription?.endpoint)) return json({ error: 'Invalid device' }, 400)
    if (!body.enabled) {
      const { error } = await db.from('booking_checkin_alert_devices').update({ enabled: false, updated_at: new Date().toISOString() }).eq('endpoint', subscription.endpoint).eq('user_id', user.id)
      return error ? json({ error: 'Could not disable alerts' }, 503) : json({ ok: true })
    }
    if (!process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return json({ error: 'Push alerts are not configured' }, 503)
    const { p256dh, auth } = subscription.keys || {}
    if (typeof p256dh !== 'string' || !/^[A-Za-z0-9_-]{80,100}={0,2}$/.test(p256dh) ||
        typeof auth !== 'string' || !/^[A-Za-z0-9_-]{20,30}={0,2}$/.test(auth)) return json({ error: 'Invalid subscription' }, 400)
    const { error } = await db.from('booking_checkin_alert_devices').upsert({
      endpoint: subscription.endpoint, user_id: user.id, p256dh, auth, enabled: true, expired_at: null, updated_at: new Date().toISOString(),
    }, { onConflict: 'endpoint' })
    return error ? json({ error: 'Could not enable alerts' }, 503) : json({ ok: true })
  }
  return json({ error: 'Unknown action' }, 400)
}
