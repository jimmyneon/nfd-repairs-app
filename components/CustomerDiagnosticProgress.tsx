'use client'

import { useEffect, useState } from 'react'
import {
  DIAGNOSTIC_STAGES, diagnosticReview, formatDiagnosticDate, isActiveDiagnostic,
  isDiagnosticStage, type DiagnosticState,
} from '@/lib/advanced-diagnostics'

export default function CustomerDiagnosticProgress({ job, token, onUpdate }: { job: DiagnosticState; token: string; onUpdate: () => void }) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  useEffect(() => {
    if (job.diagnostic_stop_requested_at) setSent(false)
  }, [job.diagnostic_stop_requested_at])
  if (!isActiveDiagnostic(job)) return null
  const review = diagnosticReview(job)
  const pending = !!job.diagnostic_stop_requested_at || sent
  async function requestStop() {
    if (busy) return
    setBusy(true); setError('')
    try {
      const response = await fetch(`/api/tracking/${encodeURIComponent(token)}/diagnostic-stop`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true, expectedStatusChangedAt: job.status_changed_at || null }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Your request could not be sent.')
      setSent(true); setConfirming(false); onUpdate()
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }
  return (
    <section aria-label="Diagnostic progress" className="mt-4 rounded-xl border border-gray-200 dark:border-gray-700 p-4 space-y-3">
      {review && (
        <>
          <h3 className="font-bold text-gray-900 dark:text-white">Advanced diagnostics</h3>
          <div className="rounded-lg bg-primary/5 p-3">
            <p className="text-xs font-semibold text-gray-600 dark:text-gray-300">Current diagnostic stage</p>
            <p className="font-bold text-gray-900 dark:text-white">{isDiagnosticStage(job.advanced_diagnostic_stage) ? DIAGNOSTIC_STAGES[job.advanced_diagnostic_stage] : 'Investigating the fault'}</p>
          </div>
          <p className="text-sm text-gray-700 dark:text-gray-200">Complex motherboard faults require staged testing and investigation. We’ll publish meaningful progress updates here as we work through the fault. A successful repair cannot always be guaranteed.</p>
          <p className="text-sm text-gray-700 dark:text-gray-200"><strong>{review.extended ? 'Agreed extended review:' : 'Expected diagnostic review:'}</strong> {review.extended ? formatDiagnosticDate(review.latest) : `${formatDiagnosticDate(review.earliest)} – ${formatDiagnosticDate(review.latest)}`}. This is when we aim to decide whether the repair is viable, not a guaranteed completion date.</p>
          {review.state === 'decision_due' && <p className="text-sm text-amber-800 dark:text-amber-200">The review window is due. We’ll confirm whether further investigation is worthwhile or advise on collection.</p>}
        </>
      )}
      {pending ? (
        <div role="status" className="rounded-lg bg-amber-50 dark:bg-amber-900/20 p-3 text-sm text-amber-900 dark:text-amber-100">
          <p className="font-bold">Request to discontinue received</p>
          <p className="mt-1">We’ll review your request and confirm the next steps. Please wait for confirmation before collecting your device.</p>
        </div>
      ) : confirming ? (
        <div className="rounded-lg bg-gray-50 dark:bg-gray-900 p-3 space-y-3">
          <p className="text-sm text-gray-700 dark:text-gray-200">Request that we stop further diagnostic work. Any previously agreed diagnostic charges may still apply, and the device may need reassembly. We’ll confirm the arrangements; this does not cancel the job or mean it is ready to collect.</p>
          <button type="button" disabled={busy} onClick={requestStop} className="w-full rounded-lg bg-primary py-3 px-3 text-white font-bold disabled:opacity-50">{busy ? 'Sending…' : 'Confirm request to discontinue'}</button>
          <button type="button" disabled={busy} onClick={() => setConfirming(false)} className="w-full py-2 font-semibold text-gray-700 dark:text-gray-200">Keep diagnostics going</button>
        </div>
      ) : (
        <button type="button" onClick={() => setConfirming(true)} className="w-full border border-gray-300 dark:border-gray-600 rounded-lg px-4 py-3 text-sm text-gray-700 dark:text-gray-200 font-semibold">Request to discontinue diagnostics</button>
      )}
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
    </section>
  )
}
