'use client'

import { useEffect, useState } from 'react'
import { Bell, BellOff } from 'lucide-react'
import { registerServiceWorker, requestNotificationPermission, subscribeToPushNotifications } from '@/lib/notifications'

async function post(body: Record<string, unknown>) {
  const result = await fetch('/api/jobs/checkin', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), cache: 'no-store',
  })
  if (!result.ok) {
    const data = await result.json().catch(() => ({}))
    throw new Error(data.error || 'Staff alerts unavailable')
  }
  return result.json()
}

export default function NotificationSetup({ settings = false }: { settings?: boolean }) {
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => {
    if (!('serviceWorker' in navigator) || !('Notification' in window) || !('PushManager' in window)) { setEnabled(false); return }
    let cancelled = false
    void registerServiceWorker().then(async registration => {
      if (!registration) throw new Error('Service worker unavailable')
      const sub = await registration.pushManager.getSubscription()
      if (!sub || Notification.permission !== 'granted') { if (!cancelled) setEnabled(false); return }
      const status = await post({ action: 'device-status', endpoint: sub.endpoint })
      if (!cancelled) setEnabled(!!status.enabled)
    }).catch(() => { if (!cancelled) { setEnabled(false); setMessage('Could not check alert status. Try enabling again.') } })
    return () => { cancelled = true }
  }, [])

  async function toggle() {
    setBusy(true)
    setMessage('')
    try {
      if (!('serviceWorker' in navigator) || !('Notification' in window) || !('PushManager' in window)) {
        throw new Error('For iPhone or iPad, add this app to your Home Screen first.')
      }
      if (!enabled && !await requestNotificationPermission()) throw new Error('Allow notifications in your phone settings first.')
      const registration = await registerServiceWorker()
      if (!registration) throw new Error('Notifications are unavailable on this device.')
      const existing = await registration.pushManager.getSubscription()
      const subscription = existing || (!enabled ? await subscribeToPushNotifications() : null)
      if (!subscription) throw new Error('Could not find this device’s notification subscription.')
      await post({ action: 'alert-device', enabled: !enabled, subscription: subscription.toJSON() })
      setEnabled(!enabled)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not change alerts.')
    } finally { setBusy(false) }
  }
  if (!settings && enabled !== false) return null
  if (enabled === null) return <p className="text-sm text-gray-500">Checking notifications…</p>
  return (
    <div className={settings ? 'space-y-2' : 'rounded-xl border-2 border-primary/30 bg-white dark:bg-gray-800 p-4 shadow-sm space-y-2'}>
      <p className="font-bold text-gray-900 dark:text-white">{settings ? 'Staff push notifications' : 'Enable staff notifications'}</p>
      <p className="text-sm text-gray-600 dark:text-gray-300">{enabled ? 'Enabled for this device.' : 'Get booking and action alerts even when the app is closed.'}</p>
      <button type="button" disabled={busy} onClick={toggle} className={enabled ? 'flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-semibold disabled:opacity-50' : 'btn-primary w-full flex items-center justify-center gap-2 disabled:opacity-50'}>
        {enabled ? <Bell className="w-4 h-4 text-primary" /> : <BellOff className="w-4 h-4" />}
        {busy ? 'Updating…' : enabled ? 'Turn off on this device' : 'Enable notifications'}
      </button>
      {settings && enabled && <button type="button" disabled={busy} onClick={async () => {
        setBusy(true); setMessage('')
        try {
          const registration = await navigator.serviceWorker.getRegistration()
          const sub = await registration?.pushManager.getSubscription()
          if (!sub) throw new Error('No device subscription found.')
          await post({ action: 'test-alert', endpoint: sub.endpoint })
          setMessage('Test accepted by push service. Check your notifications.')
        } catch (error) { setMessage(error instanceof Error ? error.message : 'Test failed.') }
        finally { setBusy(false) }
      }} className="btn-primary disabled:opacity-50">Send test notification</button>}
      {message && <p role="status" className="text-xs text-amber-700 dark:text-amber-300">{message}</p>}
    </div>
  )
}

