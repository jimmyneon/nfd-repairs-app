'use client'
import { useState } from 'react'

type Entry = { id: string; event_type: string; category: string; channel: string; status: string; error_code: string | null; created_at: string; displayed_at: string | null; opened_at: string | null }
const label = (value: string) => value.replaceAll('_', ' ').toLowerCase().replace(/^./, l => l.toUpperCase())
function outcome(entry: Entry) {
  if (entry.opened_at) return 'Opened'
  if (entry.displayed_at) return 'Displayed by browser'
  const labels: Record<string, string> = { accepted: 'Accepted by service', failed: 'Failed', suppressed: 'Turned off', unavailable: 'No delivery', pending: 'Pending' }
  return labels[entry.status] || label(entry.status)
}

export default function StaffPushHistory() {
  const [entries, setEntries] = useState<Entry[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function refresh() {
    setBusy(true); setError('')
    try {
      const res = await fetch('/api/notifications/history', { cache: 'no-store' })
      if (!res.ok) throw new Error('Delivery history unavailable')
      setEntries((await res.json()).entries || [])
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load history') }
    finally { setBusy(false) }
  }
  return <section className="border-t border-gray-200 dark:border-gray-700 pt-4 mt-4 space-y-2">
    <div className="flex items-center justify-between gap-2">
      <h3 className="font-semibold text-gray-900 dark:text-white">Delivery history</h3>
      <button type="button" onClick={refresh} disabled={busy} className="text-sm font-semibold text-primary">{busy ? 'Loading…' : entries === null ? 'Show history' : 'Refresh'}</button>
    </div>
    <p className="text-xs text-gray-500 dark:text-gray-400">Accepted is a service acknowledgement, not proof that you saw it. Displayed and opened are browser receipts.</p>
    {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    {entries?.length === 0 && <p className="text-sm text-gray-500">No delivery events yet.</p>}
    {entries && <ul className="max-h-80 overflow-auto divide-y divide-gray-200 dark:divide-gray-700">
      {entries.map(entry => <li key={entry.id} className="py-2 flex items-start justify-between gap-2">
        <div><p className="font-medium text-sm text-gray-900 dark:text-white">{label(entry.event_type)}</p><p className="text-xs text-gray-500 dark:text-gray-400">{new Date(entry.created_at).toLocaleString('en-GB', { timeZone: 'Europe/London' })} · {entry.channel}</p></div>
        <span className={'text-xs font-semibold text-right ' + (entry.status === 'failed' ? 'text-red-600' : entry.status === 'accepted' || entry.displayed_at ? 'text-green-600' : 'text-gray-500')}>{outcome(entry)}{entry.error_code && entry.status === 'failed' ? ' (' + entry.error_code + ')' : ''}</span>
      </li>)}
    </ul>}
  </section>
}
