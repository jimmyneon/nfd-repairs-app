'use client'
import { useCallback, useEffect, useState } from 'react'
import type { WorkEntry } from '@/lib/job-work-log'
import WorkEntryView from './WorkEntryView'
export default function CustomerWorkUpdates({
  token,
  visitStartedAt,
}: {
  token: string
  visitStartedAt?: string | null
}) {
  const [entries, setEntries] = useState<WorkEntry[]>([]),
    [error, setError] = useState('')
  const load = useCallback(async () => {
    const res = await fetch(
      `/api/tracking/${encodeURIComponent(token)}/work-log`,
      { cache: 'no-store' },
    )
    if (!res.ok)
      throw new Error(
        'Workshop updates could not be loaded. Please try again or text us.',
      )
    return (await res.json()).entries || []
  }, [token])
  useEffect(() => {
    let active = true
    const refresh = () =>
      load()
        .then((data) => {
          if (active) {
            setEntries(data)
            setError('')
          }
        })
        .catch((e) => {
          if (active) setError(e.message)
        })
    refresh()
    const timer = setInterval(refresh, 30000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [load])
  if (!entries.length && !error) return null
  const current = visitStartedAt
    ? entries.filter(
        (entry) =>
          Date.parse(entry.published_at || '') >= Date.parse(visitStartedAt),
      )
    : entries
  const earlier = visitStartedAt
    ? entries.filter((entry) => !current.includes(entry))
    : []
  return (
    <section
      aria-label="Workshop updates"
      className="rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-5 space-y-4"
    >
      <h2 className="font-bold text-lg text-gray-900 dark:text-white">
        From the workshop
      </h2>
      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
      {current[0] && <WorkEntryView entry={current[0]} />}
      {current.length > 1 && (
        <details className="border-t border-gray-200 dark:border-gray-700 pt-3">
          <summary className="cursor-pointer py-2 font-semibold text-sm text-primary">
            Earlier updates ({current.length - 1})
          </summary>
          <div className="pt-3 space-y-5">
            {current.slice(1).map((entry) => (
              <WorkEntryView key={entry.id} entry={entry} />
            ))}
          </div>
        </details>
      )}
      {earlier.length > 0 && (
        <details className="border-t border-gray-200 dark:border-gray-700 pt-3">
          <summary className="cursor-pointer py-2 font-semibold text-sm text-primary">
            Updates from previous visits ({earlier.length})
          </summary>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">
            These updates are historical. Follow the current visit status above
            for collection.
          </p>
          <div className="pt-3 space-y-5">
            {earlier.map((entry) => (
              <WorkEntryView key={entry.id} entry={entry} />
            ))}
          </div>
        </details>
      )}
    </section>
  )
}
