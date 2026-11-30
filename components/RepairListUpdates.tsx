'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Bell, ChevronDown, Loader2, X } from 'lucide-react'
import { alertDismissalId, RepairListAlert } from '@/lib/repair-list-alerts'

const colours = {
  green: 'border-green-200 dark:border-green-800 bg-green-50 dark:bg-green-900/20',
  purple: 'border-purple-200 dark:border-purple-800 bg-purple-50 dark:bg-purple-900/20',
  amber: 'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20',
  blue: 'border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-900/20',
}

export default function RepairListUpdates({ alerts }: { alerts: RepairListAlert[] }) {
  const [dismissed, setDismissed] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState(false)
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
  const urgent = visible.filter(alert => alert.urgent)
  const regular = visible.filter(alert => !alert.urgent)
  const hidden = alerts.filter(alert => dismissed.has(alertDismissalId(alert)))
  const row = (alert: RepairListAlert, restore = false) => <div key={alert.id} className={`flex items-center gap-2 rounded-xl border p-3 ${colours[alert.tone]}`}>
    <Link href={alert.href} className="min-w-0 flex-1 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary">
      <p className="text-sm font-bold text-gray-900 dark:text-white">{alert.title}</p>
      <p className="text-xs text-gray-600 dark:text-gray-300 mt-1">{alert.detail}</p>
      <span className="text-xs font-semibold text-primary mt-1 inline-block">Open</span>
    </Link>
    <button type="button" disabled={busy} onClick={() => change([alertDismissalId(alert)], restore)} aria-label={`${restore ? 'Restore' : 'Dismiss'} ${alert.title}`} className="shrink-0 min-h-[44px] rounded-lg px-3 text-xs font-bold text-gray-700 dark:text-gray-200 hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50">
      {restore ? 'Restore' : <span className="flex items-center gap-1"><X className="h-4 w-4" />Dismiss</span>}
    </button>
  </div>

  if (!alerts.length && !error) return null
  return <section aria-label="Repair list updates" className="space-y-2">
    {!loading && urgent.map(alert => row(alert))}
    <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl shadow-sm overflow-hidden">
      <button type="button" onClick={() => setExpanded(value => !value)} aria-expanded={expanded} className="w-full flex items-center gap-2 p-4 text-left font-bold text-gray-900 dark:text-white">
        {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Bell className="h-5 w-5 text-primary" />}
        <span className="flex-1">{loading ? 'Loading updates…' : `Updates · ${regular.length} new`}</span>
        <ChevronDown className={`h-5 w-5 ${expanded ? 'rotate-180' : ''}`} />
      </button>
      {!loading && expanded && <div className="px-3 pb-3 space-y-3">
        <p className="text-xs text-gray-500 dark:text-gray-400">Dismissing an update keeps the repair or enquiry unchanged. New customer activity will appear again.</p>
        {regular.length > 0 ? <>
          <button type="button" disabled={busy} onClick={() => change(regular.map(alertDismissalId))} className="text-xs font-bold text-primary min-h-[44px] disabled:opacity-50">Dismiss all {regular.length} current updates</button>
          {(showAll ? regular : regular.slice(0, 4)).map(alert => row(alert))}
          {regular.length > 4 && <button type="button" onClick={() => setShowAll(value => !value)} className="text-sm font-semibold text-primary min-h-[44px]">{showAll ? 'Show fewer' : `Show all ${regular.length} updates`}</button>}
        </> : <p className="text-sm text-gray-500 dark:text-gray-400">No new updates.</p>}
      </div>}
      {!loading && hidden.length > 0 && <div className="px-4 pb-3">
        <button type="button" onClick={() => setShowDismissed(value => !value)} className="text-xs font-semibold text-gray-500 dark:text-gray-400 min-h-[44px]">{showDismissed ? 'Hide dismissed' : `Show dismissed (${hidden.length})`}</button>
        {showDismissed && <div className="space-y-2">{hidden.map(alert => row(alert, true))}</div>}
      </div>}
      {undoIds.length > 0 && <p className="px-4 pb-3 text-xs text-gray-600 dark:text-gray-300" role="status">Updates dismissed. <button type="button" disabled={busy} onClick={() => change(undoIds, true)} className="font-bold text-primary min-h-[44px]">Undo</button></p>}
      {error && <p className="px-4 pb-3 text-sm text-red-600 dark:text-red-400" role="alert">{error} <button type="button" disabled={busy} onClick={load} className="font-bold underline min-h-[44px]">Reload updates</button></p>}
    </div>
  </section>
}
