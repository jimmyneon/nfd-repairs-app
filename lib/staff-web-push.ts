import webpush from 'web-push'
import { randomUUID } from 'node:crypto'
import type { createServiceClient } from '@/lib/resilience'
import { isTrustedPushEndpoint } from '@/lib/booking-checkin'
import { normaliseStaffPushPreferences, staffPushCategory } from '@/lib/staff-push-preferences'

type Client = ReturnType<typeof createServiceClient>
export type StaffPushAlert = { title: string; body: string; type: string; url: string; jobId?: string; tag?: string }
type DeviceFilter = { userId: string; endpoint?: string }
type DeliveryState = 'pending' | 'accepted' | 'failed' | 'suppressed' | 'unavailable'
export type StaffPushResult = { sent: number; total: number; suppressed: boolean; shouldFallback: boolean }

export function staffPushPath(value: string): string {
  try {
    const base = new URL(process.env.NEXT_PUBLIC_APP_URL || 'https://nfd-repairs-app.vercel.app')
    const url = new URL(value, base)
    if (url.origin === base.origin && url.pathname.startsWith('/app/')) return url.pathname + url.search
  } catch { /* Fall back to the staff inbox. */ }
  return '/app/notifications'
}

// Only operational metadata is written to history: no phone, body, subscription
// endpoint, customer name, transcript or URL.
export async function logStaffAlertDelivery(db: Client, type: string, channel: 'web-push' | 'nf-hub' | 'macrodroid', status: DeliveryState, userId?: string, errorCode?: string, id = randomUUID()) {
  try {
    const { error } = await db.from('staff_push_delivery_log').insert({
      id, user_id: userId || null, event_type: type, category: type === 'TEST' ? 'test' : staffPushCategory(type),
      channel, status, error_code: errorCode || null,
    })
    if (error) console.warn('Staff alert history write unavailable')
  } catch { console.warn('Staff alert history write unavailable') }
  return id
}
async function finishDelivery(db: Client, id: string, status: DeliveryState, errorCode?: string) {
  try {
    await db.from('staff_push_delivery_log').update({ status, error_code: errorCode || null }).eq('id', id)
  } catch { /* Do not interrupt staff or customer operations. */ }
}

// Accepting a push is not proof of display. The service worker separately
// records browser display/open receipts. A disabled category never falls back.
export async function sendStaffWebPush(db: Client, alert: StaffPushAlert, filter?: DeviceFilter): Promise<StaffPushResult> {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
  const privateKey = process.env.VAPID_PRIVATE_KEY
  const category = staffPushCategory(alert.type)
  const defaultFallback = category !== 'routine' && !filter
  if (!publicKey || !privateKey) return { sent: 0, total: 0, suppressed: false, shouldFallback: defaultFallback }
  try {
    let query = db.from('booking_checkin_alert_devices').select('endpoint,p256dh,auth,user_id,enabled,preferences,legacy_fallback,expired_at')
    if (filter) query = query.eq('user_id', filter.userId)
    if (filter?.endpoint) query = query.eq('endpoint', filter.endpoint)
    const { data, error } = await query
    if (error) throw error
    const devices = (data || []).filter(device => isTrustedPushEndpoint(device.endpoint))
    const optedIn = devices.filter(device => device.enabled !== false && (alert.type === 'TEST' || normaliseStaffPushPreferences(device.preferences)[category]))
    const active = optedIn.filter(device => !device.expired_at)
    const suppressed = devices.length > 0 && !optedIn.length
    if (!active.length) {
      if (!filter) await logStaffAlertDelivery(db, alert.type, 'web-push', suppressed ? 'suppressed' : 'unavailable', undefined, suppressed ? 'preference' : 'no-active-device')
      return { sent: 0, total: 0, suppressed, shouldFallback: !suppressed && defaultFallback && (!devices.length || optedIn.some(device => device.legacy_fallback !== false)) }
    }
    const results = await Promise.all(active.map(async device => {
      const id = randomUUID()
      await logStaffAlertDelivery(db, alert.type, 'web-push', 'pending', device.user_id, undefined, id)
      const payload = JSON.stringify({
        ...alert, deliveryId: id, title: alert.title.slice(0, 120), body: alert.body.slice(0, 300),
        url: staffPushPath(alert.url), timestamp: Date.now(),
      })
      try {
        await webpush.sendNotification({
          endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth },
        }, payload, {
          TTL: alert.type === 'CALL_INCOMING' || alert.type === 'BOOKING_CHECKIN_COMPLETE' ? 60 : 1800,
          timeout: 8000, vapidDetails: { subject: 'mailto:nfdrepairs@gmail.com', publicKey, privateKey },
        })
        await finishDelivery(db, id, 'accepted')
        return true
      } catch (error) {
        const code = (error as { statusCode?: number }).statusCode
        if (code === 404 || code === 410) {
          // Preserve the explicit preferences/fallback setting even if the
          // push service expires this endpoint. Re-enabling renews it.
          try {
            await db.from('booking_checkin_alert_devices').update({ expired_at: new Date().toISOString() })
              .eq('endpoint', device.endpoint).eq('user_id', device.user_id)
          } catch { /* Best effort. */ }
        }
        await finishDelivery(db, id, 'failed', code ? String(code) : 'network')
        return false
      }
    }))
    const sent = results.filter(Boolean).length
    return { sent, total: active.length, suppressed: false, shouldFallback: sent === 0 && defaultFallback && optedIn.some(device => device.legacy_fallback !== false) }
  } catch {
    console.warn('Staff web push unavailable')
    await logStaffAlertDelivery(db, alert.type, 'web-push', 'unavailable', undefined, 'database')
    return { sent: 0, total: 0, suppressed: false, shouldFallback: defaultFallback }
  }
}
