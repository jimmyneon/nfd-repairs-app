import webpush from 'web-push'
import type { createServiceClient } from '@/lib/resilience'
import { isTrustedPushEndpoint } from '@/lib/booking-checkin'

type Client = ReturnType<typeof createServiceClient>
type Alert = { title: string; body: string; type: string; url: string; jobId?: string; tag?: string }
type DeviceFilter = { userId: string; endpoint: string }

export function staffPushPath(value: string): string {
  try {
    const base = new URL(process.env.NEXT_PUBLIC_APP_URL || 'https://nfd-repairs-app.vercel.app')
    const url = new URL(value, base)
    if (url.origin === base.origin && url.pathname.startsWith('/app/')) return url.pathname + url.search
  } catch { /* Fall back to the staff inbox. */ }
  return '/app/notifications'
}

// A push-service acknowledgement is not proof of handset display. Existing
// alert channels can be used as fallbacks when no browser accepted a push.
export async function sendStaffWebPush(db: Client, alert: Alert, filter?: DeviceFilter) {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
  const privateKey = process.env.VAPID_PRIVATE_KEY
  if (!publicKey || !privateKey) return { sent: 0, total: 0 }
  try {
    let query = db.from('booking_checkin_alert_devices').select('endpoint,p256dh,auth,user_id')
    if (filter) query = query.eq('user_id', filter.userId).eq('endpoint', filter.endpoint)
    const { data, error } = await query
    if (error) throw error
    const devices = (data || []).filter(device => isTrustedPushEndpoint(device.endpoint))
    const payload = JSON.stringify({
      ...alert, title: alert.title.slice(0, 120), body: alert.body.slice(0, 300),
      url: staffPushPath(alert.url), timestamp: Date.now(),
    })
    const results = await Promise.all(devices.map(async device => {
      try {
        await webpush.sendNotification({
          endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth },
        }, payload, {
          TTL: 1800, timeout: 8000,
          vapidDetails: { subject: 'mailto:nfdrepairs@gmail.com', publicKey, privateKey },
        })
        return true
      } catch (error) {
        const code = (error as { statusCode?: number }).statusCode
        if (code === 404 || code === 410) {
          await db.from('booking_checkin_alert_devices').delete()
            .eq('endpoint', device.endpoint).eq('user_id', device.user_id)
        }
        console.warn('Staff web push unavailable:', code || 'delivery error')
        return false
      }
    }))
    return { sent: results.filter(Boolean).length, total: devices.length }
  } catch {
    console.warn('Staff web push unavailable')
    return { sent: 0, total: 0 }
  }
}
