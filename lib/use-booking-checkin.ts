'use client'
import { useEffect, useRef } from 'react'
import { CHECKIN_HEARTBEAT_MS, isCheckinId } from '@/lib/booking-checkin'

function report(body: Record<string, unknown>) {
  try {
    void fetch('/api/jobs/checkin', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), keepalive: true, cache: 'no-store',
    }).catch(() => {})
  } catch { /* Never block customer input or submission. */ }
}

// This hook receives only the wizard's position, never the form values.
export function useBookingCheckin(step: number, total: number, submitting: boolean) {
  const sessionId = useRef<string | null>(null)
  const sequence = useRef(0)
  const completed = useRef(false)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.crypto?.randomUUID) return
    sessionId.current ||= window.crypto.randomUUID()
    const send = () => {
      if (completed.current || !sessionId.current) return
      report({
        action: 'progress', sessionId: sessionId.current, sequence: ++sequence.current,
        step: Math.min(total, Math.max(1, step + 1)), total,
        stage: submitting ? 'submitting' : 'filling',
      })
    }
    send()
    const timer = window.setInterval(send, CHECKIN_HEARTBEAT_MS)
    return () => window.clearInterval(timer)
  }, [step, total, submitting])

  return {
    getSessionId: () => sessionId.current,
    complete: (jobId: unknown) => {
      completed.current = true
      if (sessionId.current && isCheckinId(jobId)) {
        report({ action: 'complete', sessionId: sessionId.current, total, jobId })
      }
    },
  }
}
