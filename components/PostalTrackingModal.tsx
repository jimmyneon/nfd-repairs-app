'use client'

import { useEffect, useState } from 'react'
import { postalCustomerTrackingUrl } from '@/lib/postal-repair'

export default function PostalTrackingModal({ jobId, onClose, onEmail }: {
  jobId: string
  onClose: () => void
  onEmail: () => void
}) {
  const [url, setUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setUrl(null); setError(''); setCopied(false)
    async function load() {
      try {
        const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/hdmi-refund`, {
          cache: 'no-store', signal: controller.signal
        })
        if (!response.ok) throw new Error('Postal booking could not be loaded.')
        const data = await response.json()
        const link = postalCustomerTrackingUrl(data.tracking_url)
        if (!link) throw new Error('The PS5 customer tracking link is currently unavailable.')
        if (!controller.signal.aborted) setUrl(link)
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Could not load the tracking link.')
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [jobId, attempt])

  return <div className="fixed inset-0 bg-black bg-opacity-50 z-50 flex items-center justify-center p-4">
    <div role="dialog" aria-modal="true" aria-label="PS5 customer tracking" className="bg-white dark:bg-gray-800 rounded-lg max-w-lg w-full p-6 shadow-xl max-h-[90dvh] overflow-y-auto space-y-3">
      <h3 className="text-lg font-semibold text-gray-900 dark:text-white">PS5 customer tracking</h3>
      <p className="text-sm text-gray-600 dark:text-gray-300">The same repair and courier tracking page your customer sees on ps5hdmirepair.co.uk.</p>
      {loading && <p role="status" className="text-sm text-gray-600 dark:text-gray-300">Loading customer tracking link…</p>}
      {error && <div role="alert" className="rounded-lg bg-red-50 dark:bg-red-900/20 p-3 text-sm text-red-700 dark:text-red-200">{error}
        <button type="button" className="block mt-2 font-bold underline" onClick={() => setAttempt(n => n + 1)}>Try again</button>
      </div>}
      {url && <>
        <div className="bg-gray-50 dark:bg-gray-700 p-3 rounded text-xs break-all select-all text-gray-900 dark:text-white border border-gray-200 dark:border-gray-600">{url}</div>
        <a href={url} target="_blank" rel="noopener noreferrer" className="block text-center w-full bg-primary hover:bg-primary-dark text-white font-semibold py-3 px-4 rounded">Open customer tracking</a>
        <button type="button" onClick={async () => {
          try { await navigator.clipboard.writeText(url); setCopied(true) }
          catch { setError('Could not copy automatically. Select the link above and copy it manually.') }
        }} className="w-full bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-900 dark:text-white font-semibold py-3 px-4 rounded">{copied ? 'Copied!' : 'Copy tracking link'}</button>
        <button type="button" onClick={onEmail} className="w-full bg-green-600 hover:bg-green-700 text-white font-semibold py-3 px-4 rounded">Email customer</button>
      </>}
      <button type="button" onClick={onClose} className="w-full text-gray-600 dark:text-gray-400 text-sm py-2">Close</button>
    </div>
  </div>
}
