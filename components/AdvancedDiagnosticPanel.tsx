'use client'

import { useEffect, useRef, useState } from 'react'
import type { Job } from '@/lib/types-v3'
import {
  DIAGNOSTIC_STAGES, diagnosticReview, formatDiagnosticDate, isActiveDiagnostic,
  type DiagnosticStage,
} from '@/lib/advanced-diagnostics'

export default function AdvancedDiagnosticPanel({ job, onUpdate }: { job: Job; onUpdate: () => void }) {
  const [expanded, setExpanded] = useState(false)
  const [stage, setStage] = useState<DiagnosticStage>(job.advanced_diagnostic_stage || 'fault_identification')
  const [note, setNote] = useState('')
  const [extension, setExtension] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const requestId = useRef('')
  useEffect(() => {
    setStage(job.advanced_diagnostic_stage || 'fault_identification')
  }, [job.id, job.advanced_diagnostic_stage])
  const active = isActiveDiagnostic(job)
  const review = diagnosticReview(job)
  const stopPending = !!job.diagnostic_stop_requested_at
  if (!active && !stopPending) return null

  async function save(action: 'publish' | 'resolve_stop') {
    if (busy) return
    setBusy(true); setError(''); setMessage('')
    try {
      if (!requestId.current) requestId.current = crypto.randomUUID()
      const payload = action === 'publish'
        ? { action, stage, note, requestId: requestId.current, expectedStatusChangedAt: job.status_changed_at || null, ...(extension ? { reviewBy: extension } : {}) }
        : { action, expectedRequestAt: job.diagnostic_stop_requested_at }
      const response = await fetch(`/api/jobs/${job.id}/advanced-diagnostics`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Could not save. Please try again.')
      if (action === 'publish') {
        setNote(''); setExtension(''); requestId.current = ''
        setMessage('Published on tracking. No text message sent.')
      } else {
        setMessage('Request marked handled.')
      }
      onUpdate()
    } catch (e) {
      setError((e as Error).message)
      onUpdate()
    } finally { setBusy(false) }
  }

  return (
    <section className="rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4 space-y-3" aria-label="Advanced diagnostics">
      {stopPending && (
        <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-900/20 p-3 text-sm text-amber-900 dark:text-amber-100 space-y-2">
          <p className="font-bold">Customer requested to discontinue diagnostics</p>
          <p>Pause further work. Confirm any agreed diagnostic charges and arrangements for reassembly and collection with the customer before marking this handled.</p>
          <p className="text-xs">Requested {formatDiagnosticDate(new Date(job.diagnostic_stop_requested_at!))}</p>
          <button type="button" disabled={busy} onClick={() => {
            if (window.confirm('Have you confirmed the next steps with the customer? This clears the pending request but does not change the repair status.')) void save('resolve_stop')
          }} className="rounded-lg border border-amber-600 px-4 py-3 font-bold disabled:opacity-50">Mark request handled</button>
        </div>
      )}
      {active && (
        <>
          <div>
            <h3 className="font-bold text-gray-900 dark:text-white">Advanced diagnostics</h3>
            <p className="text-xs text-gray-600 dark:text-gray-300 mt-1">
              {review ? 'Add a short customer-visible progress note after each useful bench session.' : 'For complex fault-finding or motherboard repairs. Publish the first update to enable the extended diagnostic workflow.'}
            </p>
          </div>
          {review && (
            <div className={`rounded-xl p-3 text-sm ${review.state === 'in_progress' ? 'bg-primary/5 text-gray-700 dark:text-gray-200' : 'bg-amber-50 dark:bg-amber-900/20 text-amber-900 dark:text-amber-100'}`}>
              <p className="font-bold">{review.state === 'decision_due' ? 'Decision due — agree an extension or conclude diagnostics' : review.state === 'review_due' ? 'Review repair viability now' : 'Diagnostic review window'}</p>
              <p className="mt-1">{review.extended ? formatDiagnosticDate(review.latest) : `${formatDiagnosticDate(review.earliest)} – ${formatDiagnosticDate(review.latest)}`}</p>
              <p className="text-xs mt-1">{review.extended ? 'Extended review date agreed with the customer.' : '21–28 days from the start of diagnostics; a decision date, not a guaranteed repair date.'}</p>
            </div>
          )}
          {!stopPending && !review && !expanded && (
            <button type="button" onClick={() => setExpanded(true)} className="w-full rounded-lg border border-primary px-4 py-3 text-primary font-bold">Start advanced diagnostics</button>
          )}
          {!stopPending && (review || expanded) && (
            <form onSubmit={e => { e.preventDefault(); void save('publish') }} className="space-y-3">
              <label className="block text-sm font-semibold text-gray-900 dark:text-white">
                Current stage
                <select value={stage} disabled={busy} onChange={e => { setStage(e.target.value as DiagnosticStage); requestId.current = '' }} className="mt-1 w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 p-3">
                  {Object.entries(DIAGNOSTIC_STAGES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className="block text-sm font-semibold text-gray-900 dark:text-white">
                Update for the customer
                <textarea value={note} disabled={busy} onChange={e => { setNote(e.target.value); requestId.current = '' }} maxLength={5000} rows={3}
                  placeholder="What did you find, test or change? What happens next?"
                  className="mt-1 w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 p-3" />
              </label>
              {review && (
                <details className="text-sm">
                  <summary className="cursor-pointer text-primary font-semibold py-2">Extend review date by agreement</summary>
                  <label className="block text-sm font-semibold text-gray-900 dark:text-white">
                    New agreed review date
                    <input type="date" value={extension} disabled={busy} onChange={e => { setExtension(e.target.value); requestId.current = '' }} min={new Date(review.latest.getTime()+86400000).toISOString().slice(0,10)} className="mt-1 w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 p-3" />
                  </label>
                  <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">Only set this after the customer agrees. Explain the extension in your update above.</p>
                </details>
              )}
              <p className="text-xs text-gray-500 dark:text-gray-400">This note is published directly on tracking. Keep technical or confidential notes in the private technician workspace.</p>
              <button type="submit" disabled={busy || !note.trim()} className="w-full rounded-xl bg-primary text-white px-4 py-3 font-bold disabled:opacity-50">
                {busy ? 'Saving…' : review ? 'Publish diagnostic update' : 'Start advanced diagnostics & publish update'}
              </button>
              {!review && <button type="button" disabled={busy} onClick={() => setExpanded(false)} className="w-full py-2 text-sm font-semibold text-gray-600 dark:text-gray-300">Back</button>}
            </form>
          )}
        </>
      )}
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      {message && <p role="status" className="text-sm text-primary">{message}</p>}
    </section>
  )
}
