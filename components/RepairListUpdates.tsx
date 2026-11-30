'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Bell, Loader2, X } from 'lucide-react'
import SlideUpPanel from '@/components/SlideUpPanel'
import { alertDismissalId, RepairListAlert } from '@/lib/repair-list-alerts'

export default function RepairListUpdates({ alerts }: { alerts: RepairListAlert[] }) {
  const [dismissed, setDismissed] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [showDismissed, setShowDismissed] = useState(false)
  const [undoIds, setUndoIds] = useState<string[]>([])
  const sequence = useRef(0)
  const mutating = useRef(false)

  async function load() {
    if (mutating.current) return
    const current = ++sequence.current
    try {
      const response = await fetch('/api/jobs/alert-dismissals', { cache: 'no-store' })
      if (!response.ok) throw Error('Lookup failed')
      const data = await response.json()
      if (current === sequence.current) { setDismissed(new Set(data.ids)); setError('') }
    } catch {
      if (current === sequence.current) setError('Could not load dismissed updates. Please try again.')
    } finally { if (current === sequence.current) setLoading(false) }
  }

  useEffect(() => {
    load()
    const refresh = () => { load() }
    window.addEventListener('focus', refresh)
    window.addEventListener('pageshow', refresh)
    return () => { sequence.current++; window.removeEventListener('focus', refresh); window.removeEventListener('pageshow', refresh) }
  }, [])

  async function change(ids: string[], restore = false) {
    if (mutating.current || !ids.length) return
    mutating.current = true; sequence.current++; setBusy(true); setError('')
    if (!restore) setUndoIds([])
    try {
      // Each batch is an exact event snapshot; newly arriving updates cannot be cleared.
      for (let offset = 0; offset < ids.length; offset += 100) {
        const batch = ids.slice(offset, offset + 100)
        const response = await fetch('/api/jobs/alert-dismissals', { method: restore ? 'DELETE' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: batch }) })
        if (!response.ok) throw Error('Save failed')
        setDismissed(previous => {
          const next = new Set(previous)
          batch.forEach(id => restore ? next.delete(id) : next.add(id))
          return next
        })
        if (!restore) setUndoIds(previous => [...previous, ...batch])
      }
      if (restore) setUndoIds([])
    } catch { setError(restore ? 'Could not restore all selected updates. Please try again.' : 'Could not dismiss all selected updates. Please try again.') }
    finally { mutating.current = false; setBusy(false); setLoading(false) }
  }

  const visible = alerts.filter(alert => !dismissed.has(alertDismissalId(alert)))
  const regular = visible.filter(alert => !alert.urgent)
  const hidden = alerts.filter(alert => dismissed.has(alertDismissalId(alert)))
  const previousCount = useRef(visible.length)
  useEffect(() => {
    const previous = previousCount.current
    previousCount.current = visible.length
    if (previous > 0 && visible.length === 0 && !showDismissed) setOpen(false)
  }, [visible.length, showDismissed])
  const listed = showDismissed ? hidden : visible
  const customerHere = visible.some(alert => alert.urgent)
  const row = (alert: RepairListAlert) => <div key={alert.id} className="flex items-center gap-2 border-b border-gray-100 dark:border-gray-700 last:border-0 py-2">
    <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${alert.urgent ? 'bg-green-500' : alert.tone === 'purple' ? 'bg-purple-500' : alert.tone === 'amber' ? 'bg-amber-500' : alert.tone === 'green' ? 'bg-green-500' : 'bg-blue-500'}`} />
    <Link href={alert.href} onClick={() => setOpen(false)} className="min-w-0 flex-1 py-1">
      <p className="truncate text-sm font-bold text-gray-900 dark:text-white">{alert.title}</p>
      <p className="line-clamp-2 text-xs text-gray-500 dark:text-gray-400 mt-0.5">{alert.detail}</p>
    </Link>
    <button type="button" disabled={busy} onClick={() => change([alertDismissalId(alert)], showDismissed)} aria-label={`${showDismissed ? 'Restore' : 'Dismiss'} ${alert.title}`} className="shrink-0 min-h-[44px] min-w-[44px] rounded-lg px-2 text-xs font-bold text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50">
      {showDismissed ? 'Restore' : <X className="h-4 w-4 mx-auto" />}
    </button>
  </div>

  if (!alerts.length && !error) return null
  return <>
    <button type="button" onClick={() => { setShowDismissed(false); setShowAll(false); setOpen(true) }}
      aria-label={`Updates · ${loading ? 'loading' : `${visible.length} new`}`} aria-expanded={open} title="Updates"
      className={`relative w-12 h-12 sm:w-14 sm:h-14 shrink-0 flex items-center justify-center rounded-xl transition-all active:scale-90 ${customerHere ? 'bg-green-600 text-white' : visible.length ? 'bg-primary text-white' : 'bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300'}`}>
      {loading ? <Loader2 className="h-6 w-6 animate-spin" /> : <Bell className="h-6 w-6" />}
      {!loading && visible.length > 0 && <span className="absolute -top-1 -right-1 min-w-[20px] h-5 px-1 rounded-full bg-red-500 text-white text-[10px] font-black flex items-center justify-center">{visible.length > 99 ? '99+' : visible.length}</span>}
      {error && <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-red-500" />}
    </button>
    <SlideUpPanel isOpen={open} onClose={() => setOpen(false)} title="Updates" icon={<Bell className="h-5 w-5 text-primary" />} minHeight="auto">
      <div className="space-y-2">
        <div className="flex items-center gap-2 text-xs">
          <button type="button" onClick={() => { setShowDismissed(false); setShowAll(false) }} aria-pressed={!showDismissed} className={`rounded-lg px-3 py-2 font-bold ${!showDismissed ? 'bg-primary text-white' : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'}`}>New ({visible.length})</button>
          <button type="button" onClick={() => { setShowDismissed(true); setShowAll(false) }} aria-pressed={showDismissed} className={`rounded-lg px-3 py-2 font-bold ${showDismissed ? 'bg-primary text-white' : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'}`}>Dismissed ({hidden.length})</button>
          {!showDismissed && regular.length > 0 && <button type="button" disabled={busy || loading} onClick={() => change(regular.map(alertDismissalId))} className="ml-auto min-h-[44px] font-bold text-primary disabled:opacity-50">{customerHere ? 'Dismiss other updates' : 'Dismiss all'}</button>}
        </div>
        {loading ? <p className="text-sm text-gray-500 py-3">Loading updates…</p> : <>
          {(showAll ? listed : listed.slice(0, 8)).map(row)}
          {!listed.length && <p className="text-sm text-gray-500 dark:text-gray-400 py-3">{showDismissed ? 'No dismissed updates.' : 'No new updates.'}</p>}
          {listed.length > 8 && <button type="button" onClick={() => setShowAll(value => !value)} className="text-xs font-bold text-primary min-h-[44px]">{showAll ? 'Show fewer' : `Show all ${listed.length} updates`}</button>}
        </>}
        {undoIds.length > 0 && <button type="button" disabled={busy} onClick={() => change(undoIds, true)} className="text-xs font-bold text-primary min-h-[44px]">Undo last dismissal</button>}
        {error && <p className="text-xs text-red-600 dark:text-red-400" role="alert">{error} <button type="button" disabled={busy} onClick={load} className="font-bold underline min-h-[44px]">Retry</button></p>}
      </div>
    </SlideUpPanel>
  </>
}
