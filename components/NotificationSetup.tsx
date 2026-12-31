'use client'

import { useEffect, useState } from 'react'
import { Bell, BellOff } from 'lucide-react'
import { STAFF_PUSH_CATEGORIES, normaliseStaffPushPreferences, type StaffPushPreferences } from '@/lib/staff-push-preferences'
import StaffPushHistory from '@/components/StaffPushHistory'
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
  const [preferences, setPreferences] = useState<StaffPushPreferences>(() => normaliseStaffPushPreferences(null))
  const [legacyFallback, setLegacyFallback] = useState(true)
  const [canDisableFallback, setCanDisableFallback] = useState(false)
  async function readDevice(endpoint: string) {
    const status = await post({ action: 'device-status', endpoint })
    return status
  }
  useEffect(() => {
    if (!('serviceWorker' in navigator) || !('Notification' in window) || !('PushManager' in window)) { setEnabled(false); return }
    let cancelled = false
    void registerServiceWorker().then(async registration => {
      if (!registration) throw new Error('Service worker unavailable')
      const sub = await registration.pushManager.getSubscription()
      if (!sub || Notification.permission !== 'granted') { if (!cancelled) setEnabled(false); return }
      const status = await readDevice(sub.endpoint)
      if (!cancelled) {
        setEnabled(!!status.enabled)
        setPreferences(normaliseStaffPushPreferences(status.preferences))
        setLegacyFallback(status.legacyFallback !== false)
      }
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
      let existing = await registration.pushManager.getSubscription()
      if (!enabled && existing) {
        const state = await readDevice(existing.endpoint)
        if (state.expired) { await existing.unsubscribe(); existing = null }
      }
      const subscription = existing || (!enabled ? await subscribeToPushNotifications() : null)
      if (!subscription) throw new Error('Could not find this device’s notification subscription.')
      await post({ action: 'alert-device', enabled: !enabled, subscription: subscription.toJSON() })
      setEnabled(!enabled)
      if (!enabled) {
        const current = await readDevice(subscription.endpoint)
        setPreferences(normaliseStaffPushPreferences(current.preferences))
        setLegacyFallback(current.legacyFallback !== false)
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not change alerts.')
    } finally { setBusy(false) }
  }
  async function save(next: StaffPushPreferences, fallback: boolean) {
    setBusy(true); setMessage('')
    try {
      const registration = await navigator.serviceWorker.getRegistration()
      const sub = await registration?.pushManager.getSubscription()
      if (!sub) throw new Error('Enable this device first.')
      await post({ action: 'device-preferences', endpoint: sub.endpoint, preferences: next, legacyFallback: fallback })
      setPreferences(next); setLegacyFallback(fallback)
      setMessage('Notification preferences saved.')
    } catch (e) { setMessage(e instanceof Error ? e.message : 'Could not save preferences') }
    finally { setBusy(false) }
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
          setCanDisableFallback(true)
          setMessage('Test accepted by push service. Only turn off the fallback once you have seen it on your phone.')
        } catch (error) { setMessage(error instanceof Error ? error.message : 'Test failed.') }
        finally { setBusy(false) }
      }} className="btn-primary disabled:opacity-50">Send test notification</button>}
      {settings && enabled && <div className="space-y-2 border-t border-gray-200 dark:border-gray-700 pt-3">
        <h3 className="font-semibold text-gray-900 dark:text-white">Alert types on this device</h3>
        {STAFF_PUSH_CATEGORIES.map(category => <label key={category.key} className="flex items-center justify-between gap-3 py-1.5 text-sm text-gray-700 dark:text-gray-200">
          <span>{category.label}</span>
          <input type="checkbox" className="h-5 w-5 accent-primary" checked={preferences[category.key]} disabled={busy}
            onChange={event => save({ ...preferences, [category.key]: event.target.checked }, legacyFallback)} />
        </label>)}
        <label className="flex items-center justify-between gap-3 pt-3 border-t border-gray-200 dark:border-gray-700 text-sm font-semibold text-gray-900 dark:text-white">
          <span>Keep NF Hub / MacroDroid as fallback</span>
          <input type="checkbox" className="h-5 w-5 accent-primary" checked={legacyFallback} disabled={busy || (legacyFallback && !canDisableFallback)}
            onChange={event => {
              if (!event.target.checked && !window.confirm('Have you received the test notification on this device? Turning off the fallback may mean you miss alerts if browser push fails.')) return
              void save(preferences, event.target.checked)
            }} />
        </label>
        <p className="text-xs text-gray-500 dark:text-gray-400">Legacy staff alerts only send if no browser accepts the alert. To turn them off, send a test and confirm it arrived. Customer SMS is unaffected.</p>
      </div>}
      {settings && <StaffPushHistory />}
      {message && <p role="status" className="text-xs text-amber-700 dark:text-amber-300">{message}</p>}
    </div>
  )
}

