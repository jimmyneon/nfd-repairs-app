'use client'
import { useEffect, useState } from 'react'
import { Download } from 'lucide-react'
import { Invoice } from '@/lib/invoices'
export default function CustomerInvoice({ token }: { token: string }) {
  const [invoice, setInvoice] = useState<Invoice | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const endpoint = `/api/tracking/${encodeURIComponent(token)}/invoice`
  useEffect(() => {
    let live = true
    const load = () =>
      fetch(endpoint, { cache: 'no-store' })
        .then(async (r) => {
          if (!r.ok)
            throw Error(
              'Your invoice could not be loaded. Please refresh or contact us for a copy.',
            )
          return r.json()
        })
        .then((d) => {
          if (live) {
            setInvoice(d.invoice)
            setError('')
          }
        })
        .catch((e) => {
          if (live) setError(e.message)
        })
    load()
    const timer = setInterval(load, 30000)
    return () => {
      clearInterval(timer)
      live = false
    }
  }, [endpoint])
  async function download() {
    setBusy(true)
    try {
      const r = await fetch(`${endpoint}?format=pdf`, { cache: 'no-store' })
      if (!r.ok || !r.headers.get('Content-Type')?.includes('application/pdf'))
        throw Error(
          'Download failed. Please try again or contact us for a copy.',
        )
      const url = URL.createObjectURL(await r.blob()),
        a = document.createElement('a')
      a.href = url
      a.download = `${invoice?.number || 'NFDR-invoice'}.pdf`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
      setError('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  if (!invoice && !error) return null
  return (
    <section className="bg-white dark:bg-gray-800" aria-label="Your invoice">
      {error && (
        <p
          role="alert"
          className="px-5 py-3 text-sm text-red-700 dark:text-red-300"
        >
          {error}
        </p>
      )}
      {invoice && (
        <>
          <button
            onClick={download}
            disabled={busy}
            type="button"
            className="w-full min-h-[56px] flex items-center justify-between gap-3 px-5 py-4 text-left text-sm font-semibold text-gray-900 dark:text-white hover:bg-gray-50 dark:hover:bg-gray-700/50 disabled:opacity-50"
          >
            <span>{busy ? 'Preparing PDF…' : 'Download invoice'}</span>
            <Download aria-hidden="true" className="h-4 w-4 text-gray-400" />
          </button>
        </>
      )}
    </section>
  )
}
