'use client'

import { useCallback, useEffect, useState } from 'react'
import { DiagnosticReport, reportSections } from '@/lib/diagnostic-reports'

export default function CustomerDiagnosticReports({
  endpoint,
  embedded = false,
  onAvailableChange,
  onPublishedChange,
  refreshKey = 0,
  visitStartedAt,
}: {
  endpoint: string
  embedded?: boolean
  onAvailableChange?: (available: boolean) => void
  onPublishedChange?: (report: DiagnosticReport | null) => void
  refreshKey?: number
  visitStartedAt?: string | null
}) {
  const [reports, setReports] = useState<DiagnosticReport[]>([])
  const [error, setError] = useState('')
  const [downloading, setDownloading] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const load = useCallback(async () => {
    try {
      const res = await fetch(endpoint, { cache: 'no-store' })
      if (!res.ok)
        throw new Error(
          res.status === 401
            ? 'Your access has expired. Please contact us for a fresh link.'
            : 'Reports could not be loaded. Please try again.',
        )
      setReports((await res.json()).reports || [])
      setError('')
    } catch (e) {
      setError((e as Error).message)
    }
  }, [endpoint])
  useEffect(() => {
    load()
    const timer = setInterval(load, 30000)
    return () => clearInterval(timer)
  }, [load, refreshKey])

  useEffect(() => {
    onAvailableChange?.(reports.length > 0 || !!error)
    onPublishedChange?.(reports[0] || null)
  }, [reports, error, onAvailableChange, onPublishedChange])

  async function download(report: DiagnosticReport) {
    setDownloading(true)
    try {
      const res = await fetch(
        `${endpoint}?report=${encodeURIComponent(report.id || '')}&download=1`,
        { cache: 'no-store' },
      )
      if (
        !res.ok ||
        !res.headers.get('Content-Type')?.includes('application/pdf')
      )
        throw new Error(
          'Download failed. Please try again, or contact us for a copy.',
        )
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = url
      a.download = 'NFD-diagnostic-report.pdf'
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
      setError('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setDownloading(false)
    }
  }

  if (!reports.length && !error) return null
  return (
    <section
      aria-label="Diagnostic Report"
      className={
        embedded
          ? 'space-y-5'
          : 'rounded-2xl bg-white dark:bg-gray-800 border border-primary/30 p-5 md:p-6 shadow-sm space-y-5'
      }
    >
      {!embedded && (
        <h2 className="text-xl font-bold text-primary">Diagnostic Report</h2>
      )}
      {error && (
        <div role="alert" className="text-sm text-red-700 dark:text-red-300">
          {error}{' '}
          <button onClick={load} className="underline font-semibold">
            Retry
          </button>
        </div>
      )}
      {reports.map((report) => {
        const open = embedded || openId === report.id
        return (
          <article key={report.id} className="space-y-4 break-words">
            {visitStartedAt &&
              Date.parse(report.published_at || '') <
                Date.parse(visitStartedAt) && (
                <p className="rounded-lg bg-amber-50 dark:bg-amber-900/20 p-3 text-sm text-amber-900 dark:text-amber-200">
                  Report from an earlier visit. It does not describe the
                  progress of the current check.
                </p>
              )}
            <h3 className="font-bold text-lg text-gray-900 dark:text-white">
              {report.title}
            </h3>
            <p className="text-sm text-gray-600 dark:text-gray-300">
              {report.device}
              {report.job_ref && ` · ${report.job_ref}`}
              <br />
              Published:{' '}
              {report.published_at
                ? new Date(report.published_at).toLocaleDateString('en-GB', {
                    timeZone: 'Europe/London',
                  })
                : 'Date not recorded'}
            </p>
            <div className="flex flex-wrap gap-3">
              {!embedded && (
                <button
                  onClick={() => setOpenId(open ? null : report.id || null)}
                  className="w-full sm:w-auto rounded-xl px-5 py-3 border-2 border-primary text-primary font-bold"
                >
                  {open ? 'Hide report' : 'View report'}
                </button>
              )}
              <button
                disabled={downloading}
                onClick={() => download(report)}
                className="w-full sm:w-auto rounded-xl px-5 py-3 bg-primary text-white font-bold disabled:opacity-50"
              >
                {downloading ? 'Preparing PDF…' : 'Download PDF'}
              </button>
            </div>
            {open && (
              <div className="space-y-4">
                {reportSections(report).map(([label, text]) => (
                  <div key={label}>
                    <h4 className="font-semibold text-gray-900 dark:text-white">
                      {label}
                    </h4>
                    <p className="whitespace-pre-wrap text-sm leading-relaxed text-gray-700 dark:text-gray-200 mt-1">
                      {text}
                    </p>
                  </div>
                ))}
              </div>
            )}
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Your published report stays available here after collection.
            </p>
          </article>
        )
      })}
    </section>
  )
}
