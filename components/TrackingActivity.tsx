'use client'

import { useCallback, useEffect, useState } from 'react'
import { Eye, RefreshCw, Wrench } from 'lucide-react'
import type { TrackingActivityData } from '@/lib/tracking-activity'

const formatTime = (timestamp: string) => new Date(timestamp).toLocaleString('en-GB', {
  timeZone: 'Europe/London', day: 'numeric', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
})

export default function TrackingActivity({ jobId }: { jobId: string }) {
  const [data, setData] = useState<TrackingActivityData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState<'all' | 'visit' | 'update'>('all')
  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true)
    try {
      const response = await fetch(`/api/jobs/${jobId}/tracking-activity`, { cache: 'no-store', signal })
      if (!response.ok) throw new Error('Could not load tracking activity')
      const result = await response.json()
      if (signal?.aborted) return
      setData(result)
      setError('')
    } catch {
      if (!signal?.aborted) setError('Could not load tracking activity. Tap Refresh to try again.')
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [jobId])

  useEffect(() => {
    const controller = new AbortController()
    setData(null)
    setError('')
    setFilter('all')
    void load(controller.signal)
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') void load(controller.signal)
    }, 30000)
    return () => { controller.abort(); clearInterval(interval) }
  }, [load])

  const entries = data?.entries.filter(entry => filter === 'all' || entry.kind === filter) || []
  return (
    <section className="border-t border-gray-200 dark:border-gray-700 pt-4 mb-3" aria-label="Tracking activity">
      <div className="flex items-center justify-between gap-2 mb-3">
        <h4 className="font-semibold text-gray-900 dark:text-white">Tracking activity</h4>
        <button type="button" onClick={() => void load()} disabled={loading}
          className="flex items-center gap-1 text-sm text-primary disabled:opacity-50 px-2 py-2">
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>
      {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400 mb-3">{error}</p>}
      {loading && !data && <p role="status" className="text-sm text-gray-500">Loading activity…</p>}
      {data && <>
        <div className="grid grid-cols-2 gap-2 text-sm mb-3">
          <div className="rounded bg-gray-50 dark:bg-gray-700 p-3"><strong>{data.totalVisits}</strong> total visits</div>
          <div className="rounded bg-gray-50 dark:bg-gray-700 p-3"><strong>{data.visitsLast24h}</strong> in the last 24 hours</div>
        </div>
        <div className="text-sm space-y-1 text-gray-600 dark:text-gray-300 mb-3">
          <p>Last visit: {data.lastVisitAt ? formatTime(data.lastVisitAt) : 'No visits recorded'}</p>
          <p>Last status update: {formatTime(data.lastUpdateAt)}</p>
          <p className={data.viewsSinceUpdate ? 'text-green-700 dark:text-green-400' : ''}>
            {data.viewsSinceUpdate ? `Link viewed ${data.viewsSinceUpdate} time${data.viewsSinceUpdate === 1 ? '' : 's'} since that update` : 'No visit recorded since that update'}
          </p>
        </div>
        <div className="flex gap-2 mb-3" aria-label="Filter activity">
          {(['all', 'visit', 'update'] as const).map(value => <button key={value} type="button"
            aria-pressed={filter === value} onClick={() => setFilter(value)}
            className={`rounded px-3 py-2 text-sm ${filter === value ? 'bg-primary text-white' : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200'}`}>
            {value === 'all' ? 'All activity' : value === 'visit' ? 'Visits' : 'Status updates'}
          </button>)}
        </div>
        {!entries.length && <p className="text-sm text-gray-500 py-3">No {filter === 'visit' ? 'visits' : 'activity'} recorded yet.</p>}
        <ol className="space-y-3 max-h-72 overflow-y-auto" aria-label="Activity log">
          {entries.map(entry => <li key={entry.id} className="flex gap-2 text-sm">
            {entry.kind === 'visit' ? <Eye className="h-4 w-4 mt-1 shrink-0 text-blue-500" /> : <Wrench className="h-4 w-4 mt-1 shrink-0 text-primary" />}
            <div className="min-w-0">
              <p className="font-medium text-gray-900 dark:text-white">{entry.title}</p>
              {entry.detail && <p className="text-gray-600 dark:text-gray-300 break-words">{entry.detail}</p>}
              <time dateTime={entry.timestamp} className="text-xs text-gray-500 dark:text-gray-400">{formatTime(entry.timestamp)}</time>
            </div>
          </li>)}
        </ol>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-3">Latest 100 visits and 50 status changes. Device details are approximate; a link view does not confirm who opened it. Older visits may include automatic refreshes.</p>
      </>}
    </section>
  )
}
