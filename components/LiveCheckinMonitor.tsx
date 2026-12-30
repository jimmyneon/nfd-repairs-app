'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Bell, BellOff, CheckCircle, Smartphone, WifiOff } from 'lucide-react'
import { CHECKIN_STALE_MS, CHECKIN_VISIBLE_MS, CheckinSession, checkinLabel } from '@/lib/booking-checkin'
import { registerServiceWorker, requestNotificationPermission, subscribeToPushNotifications } from '@/lib/notifications'

async function post(body: Record<string, unknown>) {
  const result = await fetch('/api/jobs/checkin', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), cache: 'no-store',
  })
  if (!result.ok) {
    const data = await result.json().catch(() => ({}))
    throw new Error(data.error || 'Check-in alerts unavailable')
  }
  return result.json()
}

function CheckinAlertSetting() {
  const [enabled, setEnabled] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => {
    if (!('serviceWorker' in navigator) || !('Notification' in window)) return
    let cancelled = false
    void navigator.serviceWorker.getRegistration().then(async registration => {
      const sub = await registration?.pushManager?.getSubscription()
      if (!sub || Notification.permission !== 'granted') return
      const status = await post({ action: 'device-status', endpoint: sub.endpoint })
      if (!cancelled) setEnabled(!!status.enabled)
    }).catch(() => {})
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
  return (
    <div className="flex flex-col items-start gap-1">
      <button type="button" disabled={busy} onClick={toggle} className="flex items-center gap-1.5 text-xs font-semibold text-gray-600 dark:text-gray-300 hover:text-primary disabled:opacity-50">
        {enabled ? <Bell className="w-4 h-4 text-primary" /> : <BellOff className="w-4 h-4" />}
        {busy ? 'Updating…' : enabled ? 'Check-in alerts on · Turn off' : 'Enable check-in alerts on this device'}
      </button>
      {message && <p role="status" className="text-xs text-amber-700 dark:text-amber-300">{message}</p>}
    </div>
  )
}

export default function LiveCheckinMonitor({ inline = false }: { inline?: boolean }) {
  const pathname = usePathname()
  const allowed = !!pathname && pathname.startsWith('/app/') &&
    !pathname.startsWith('/app/jobs/create') && !pathname.startsWith('/app/qr-display') &&
    (inline ? pathname === '/app/jobs' : pathname !== '/app/jobs')
  const [sessions, setSessions] = useState<CheckinSession[]>([])
  const [unavailable, setUnavailable] = useState(false)
  const [now, setNow] = useState(0)

  useEffect(() => {
    if (!allowed) { setSessions([]); return }
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let controller: AbortController | undefined
    let running = false
    async function refresh() {
      if (stopped || running || document.hidden) return
      running = true
      controller = new AbortController()
      let active = false
      const timeout = setTimeout(() => controller?.abort(), 6000)
      try {
        const response = await fetch('/api/jobs/checkin', { cache: 'no-store', signal: controller.signal })
        if (!response.ok) throw new Error('Unavailable')
        const result = await response.json()
        if (stopped) return
        const next: CheckinSession[] = Array.isArray(result.sessions) ? result.sessions : []
        active = next.some(session => session.stage !== 'complete')
        setSessions(next)
        setUnavailable(false)
      } catch {
        if (!stopped) setUnavailable(true)
      } finally {
        clearTimeout(timeout)
        running = false
        if (!stopped) {
          setNow(Date.now())
          if (!document.hidden) timer = setTimeout(refresh, active ? 3000 : 8000)
        }
      }
    }
    const visible = () => {
      if (timer) clearTimeout(timer)
      if (!document.hidden) void refresh()
    }
    void refresh()
    document.addEventListener('visibilitychange', visible)
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
      controller?.abort()
      document.removeEventListener('visibilitychange', visible)
    }
  }, [allowed])

  if (!allowed) return null
  const recent = sessions.filter(s => now - Date.parse(s.updated_at) <= CHECKIN_VISIBLE_MS)
  if (!inline && recent.length === 0) return null
  return (
    <section aria-label="Live customer check-in" className={inline ? 'space-y-2' : 'fixed bottom-3 right-3 z-40 w-[calc(100%_-_1.5rem)] max-w-[21rem] space-y-2 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-lg p-3'}>
      {recent.length > 0 && <div className="space-y-2" aria-live="polite">
        {recent.map(session => {
          const complete = session.stage === 'complete'
          const stale = !complete && (unavailable || now - Date.parse(session.updated_at) > CHECKIN_STALE_MS)
          return (
            <div key={session.session_id} className={complete ? 'rounded-xl bg-green-50 dark:bg-green-900/30 border border-green-200 dark:border-green-800 p-3' : 'rounded-xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 p-3'}>
              <div className="flex items-center gap-2">
                {complete ? <CheckCircle className="w-5 h-5 text-green-600 shrink-0" /> : stale ? <WifiOff className="w-5 h-5 text-amber-600 shrink-0" /> : <Smartphone className="w-5 h-5 text-primary shrink-0" />}
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium text-gray-500 dark:text-gray-400">Customer check-in</p>
                  <p className="text-sm font-bold text-gray-900 dark:text-white">{stale ? 'Connection interrupted' : checkinLabel(session, now)}</p>
                </div>
                {complete && session.job_id ? <Link href={'/app/jobs/' + session.job_id} className="text-xs font-semibold text-primary whitespace-nowrap">View repair →</Link> :
                  !complete && <span className="text-xs font-medium text-gray-500 shrink-0">{session.step}/{session.total}</span>}
              </div>
              {!complete && <div className="h-1.5 mt-2 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden" aria-label={'Step ' + session.step + ' of ' + session.total}>
                <div className={'h-full rounded-full transition-all ' + (stale ? 'bg-amber-500' : 'bg-primary')} style={{ width: (Math.max(0, session.step - 1) / session.total * 100) + '%' }} />
              </div>}
            </div>
          )
        })}
      </div>}
      {inline && <CheckinAlertSetting />}
    </section>
  )
}
