'use client'

import { useEffect, useState } from 'react'
import { Loader2, PoundSterling, RefreshCw } from 'lucide-react'
import { PriceOption, PriceSuggestions, RepairPriceQuery } from '@/lib/price-suggestions'

interface Props extends RepairPriceQuery { onAccept: (price: string) => void }
const money = (value: number) => new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP', maximumFractionDigits: 2 }).format(value)

export default function RepairPriceSuggestions({ deviceType, make, model, issue, onAccept }: Props) {
  const [result, setResult] = useState<{ key: string; data: PriceSuggestions } | null>(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const complete = !!(deviceType && make.trim() && model.trim() && !/^(iphone|ipad)$/i.test(model.trim()) && issue.trim())
  const key = JSON.stringify([deviceType, make.trim(), model.trim(), issue.trim()])
  useEffect(() => {
    setError('')
    if (!complete) return
    let active = true
    const controller = new AbortController()
    const timeout = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ deviceType, make: make.trim(), model: model.trim(), issue: issue.trim() })
        const response = await fetch(`/api/jobs/price-suggestions?${params}`, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error('Price lookup failed')
        const data: PriceSuggestions = await response.json()
        if (active) setResult({ key, data })
      } catch {
        if (active) setError('Could not check prices. You can still enter your own price.')
      }
    }, 450)
    return () => { active = false; clearTimeout(timeout); controller.abort() }
  }, [key, complete, retry, deviceType, make, model, issue])

  useEffect(() => {
    if (!complete || typeof window === 'undefined') return
    const refresh = () => { setResult(null); setRetry(n => n + 1) }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [key, complete])

  if (!complete) return <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">Add the make, model and repair to see price suggestions.</p>
  const data = result?.key === key ? result.data : null
  const option = (item: PriceOption, historical = false) => (
    <button key={item.id} type="button" disabled={item.price === null} onClick={() => { if (item.price !== null) onAccept(String(item.price)) }}
      aria-label={item.price === null ? `${item.label}: quote required` : `Use ${historical ? 'previous' : 'website'} price ${money(item.price)} for ${item.label}`}
      className="w-full flex items-center justify-between gap-3 rounded-xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 px-3 py-2 text-left enabled:hover:border-primary enabled:active:scale-[0.99] disabled:opacity-60">
      <span className="min-w-0 font-semibold text-sm text-gray-900 dark:text-white">{item.label}</span>
      <span className="shrink-0 font-bold text-sm text-primary">{item.price === null ? 'Quote required' : money(item.price)}</span>
    </button>
  )
  return <section className="mt-3 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-900/20 p-3 space-y-3" aria-label="Price suggestions" aria-live="polite">
    <div className="flex items-center justify-between gap-2">
      <h3 className="font-semibold text-sm flex items-center gap-2 text-gray-900 dark:text-white"><PoundSterling className="h-4 w-4" />Price suggestions</h3>
      <button type="button" aria-label="Refresh prices" title="Refresh prices" onClick={() => { setResult(null); setRetry(n => n + 1) }} className="p-2 rounded-lg text-primary hover:bg-blue-100 dark:hover:bg-blue-900"><RefreshCw className="h-4 w-4" /></button>
    </div>
    {error ? <p className="text-sm text-gray-600 dark:text-gray-400">{error} <button type="button" onClick={() => { setResult(null); setRetry(n => n + 1) }} className="text-primary underline">Try again</button></p>
      : !data ? <p className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400"><Loader2 className="h-4 w-4 animate-spin" />Checking website and previous prices…</p>
      : <>
        <div className="space-y-2"><h4 className="text-xs font-bold text-gray-700 dark:text-gray-300">Website prices</h4>{data.website.map(item => option(item))}{!data.website.length && <p className="text-xs text-gray-500 dark:text-gray-400">{data.websiteUnavailable ? 'Website prices are temporarily unavailable.' : 'No published price for this model and repair.'}</p>}</div>
        <div className="space-y-2"><h4 className="text-xs font-bold text-gray-700 dark:text-gray-300">Previous charges</h4>{data.history.map(item => option(item, true))}{!data.history.length && <p className="text-xs text-gray-500 dark:text-gray-400">{data.historyUnavailable ? 'Previous prices are temporarily unavailable.' : 'No matching completed repairs found.'}</p>}</div>
        {(data.websiteUnavailable || data.historyUnavailable) && <button type="button" onClick={() => { setResult(null); setRetry(n => n + 1) }} className="text-xs text-primary underline">Check prices again</button>}
      </>}
  </section>
}
