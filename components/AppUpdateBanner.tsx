'use client'

import { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'

const POLL_MS = 2 * 60 * 1000

/**
 * Polls /api/app-version while the app is open. When Vercel ships a new build
 * the version changes and we show a banner — one tap reloads onto fresh code.
 * Without this, a PWA kept in memory can run a days-old bundle forever.
 */
export default function AppUpdateBanner() {
  const [stale, setStale] = useState(false)
  const baseline = useRef<string | null>(null)

  useEffect(() => {
    let cancelled = false

    async function check() {
      try {
        const res = await fetch('/api/app-version', { cache: 'no-store' })
        if (!res.ok) return
        const { version } = await res.json()
        if (cancelled || !version || version === 'local') return
        if (baseline.current === null) {
          baseline.current = version
        } else if (version !== baseline.current) {
          setStale(true)
        }
      } catch {
        // Offline — nothing to do; the service worker serves cached pages.
      }
    }

    check()
    const timer = setInterval(check, POLL_MS)
    const onVisible = () => { if (document.visibilityState === 'visible') check() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  if (!stale) return null

  return (
    <button
      onClick={() => window.location.reload()}
      className="fixed bottom-4 left-1/2 z-[100] flex -translate-x-1/2 items-center gap-2 rounded-full bg-primary px-5 py-3 text-sm font-bold text-white shadow-lg"
    >
      <RefreshCw className="h-4 w-4" />
      New version — tap to update
    </button>
  )
}
