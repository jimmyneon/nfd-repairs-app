'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { CheckCircle, ChevronDown, Loader2, ShoppingBag, Zap } from 'lucide-react'
import { QUICK_REPAIR_DEVICES } from '@/lib/quick-repair-log'
import { getIssuesForDeviceType } from '@/lib/device-issues'
import RepairPriceSuggestions from '@/components/RepairPriceSuggestions'

// Popular devices shown before typing — the live catalogue (website quote
// JSON) fills in the rest. Works fully offline via this fallback.
const POPULAR_DEVICES: Record<string, { make: string; model: string }[]> = {
  phone: [
    { make: 'Apple', model: 'iPhone 16' }, { make: 'Apple', model: 'iPhone 15' },
    { make: 'Apple', model: 'iPhone 14' }, { make: 'Apple', model: 'iPhone 13' },
    { make: 'Apple', model: 'iPhone 12' }, { make: 'Apple', model: 'iPhone 11' },
    { make: 'Apple', model: 'iPhone SE (2022)' }, { make: 'Samsung', model: 'Galaxy S24' },
    { make: 'Samsung', model: 'Galaxy S23' }, { make: 'Samsung', model: 'Galaxy A54' },
  ],
  tablet: [
    { make: 'Apple', model: 'iPad 10th gen' }, { make: 'Apple', model: 'iPad 9th gen' },
    { make: 'Apple', model: 'iPad Air' }, { make: 'Apple', model: 'iPad Pro 11' },
    { make: 'Apple', model: 'iPad Mini' }, { make: 'Samsung', model: 'Galaxy Tab' },
  ],
  laptop: [
    { make: 'Apple', model: 'MacBook Air' }, { make: 'Apple', model: 'MacBook Pro' },
    { make: 'HP', model: 'Laptop' }, { make: 'Dell', model: 'Laptop' }, { make: 'Lenovo', model: 'Laptop' },
  ],
  desktop: [{ make: 'Custom', model: 'Desktop PC' }],
  console: [
    { make: 'Sony', model: 'PlayStation 5' }, { make: 'Sony', model: 'PlayStation 4' },
    { make: 'Microsoft', model: 'Xbox Series X' }, { make: 'Microsoft', model: 'Xbox Series S' },
    { make: 'Microsoft', model: 'Xbox One' }, { make: 'Nintendo', model: 'Switch' },
    { make: 'Nintendo', model: 'Switch OLED' },
  ],
  watch: [
    { make: 'Apple', model: 'Apple Watch Series 9' }, { make: 'Apple', model: 'Apple Watch SE' },
    { make: 'Samsung', model: 'Galaxy Watch' },
  ],
  other: [],
}

// Website catalogue category for each quick-log device type.
const CATALOGUE_CATEGORY: Record<string, string> = {
  phone: 'Phones', tablet: 'Tablets', laptop: 'Computers', desktop: 'Computers',
  console: 'Gaming & Controllers', watch: 'Wearables', other: 'Other devices',
}

/** Guess the make from a typed model so price history can match. */
function inferMake(model: string): string {
  const m = model.toLowerCase()
  if (/\b(iphone|ipad|macbook|imac|apple)\b/.test(m)) return 'Apple'
  if (/\b(galaxy|samsung)\b/.test(m)) return 'Samsung'
  if (/\b(playstation|ps[3456]|sony)\b/.test(m)) return 'Sony'
  if (/\bxbox\b/.test(m)) return 'Microsoft'
  if (/\b(nintendo|switch)\b/.test(m)) return 'Nintendo'
  if (/\b(pixel)\b/.test(m)) return 'Google'
  if (/\boneplus\b/.test(m)) return 'OnePlus'
  if (/\b(huawei|honor)\b/.test(m)) return 'Huawei'
  if (/\b(motorola|moto)\b/.test(m)) return 'Motorola'
  if (/\b(xiaomi|redmi)\b/.test(m)) return 'Xiaomi'
  return ''
}

type DeviceOption = { make: string; model: string }

export default function QuickRepairLogPage() {
  const [kind, setKind] = useState<'repair' | 'sale'>('repair')
  const [device, setDevice] = useState('')
  const [model, setModel] = useState('')
  const [make, setMake] = useState('')
  const [issue, setIssue] = useState('')
  const [notes, setNotes] = useState('')
  const [amount, setAmount] = useState('')
  const [status, setStatus] = useState('COMPLETED')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState<{ id: string; job_ref: string } | null>(null)
  const requestId = useRef<string | null>(null)

  // Device picker — popular list + the website catalogue merged in.
  const [pickerOpen, setPickerOpen] = useState(false)
  const [issueOpen, setIssueOpen] = useState(false)
  const [catalogue, setCatalogue] = useState<Record<string, DeviceOption[]>>({})

  useEffect(() => {
    fetch('/api/public/device-catalogue')
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (!data?.categories) return
        const next: Record<string, DeviceOption[]> = {}
        for (const [type, cat] of Object.entries(CATALOGUE_CATEGORY)) {
          const brands = data.categories[cat] || {}
          next[type] = Object.entries(brands).flatMap(([brand, models]: [string, any]) =>
            (models as string[]).map(m => ({ make: brand, model: m }))
          )
        }
        setCatalogue(next)
      })
      .catch(() => { /* popular list still works */ })
  }, [])

  const deviceOptions = (() => {
    const popular = POPULAR_DEVICES[device] || []
    const seen = new Set(popular.map(o => o.model.toLowerCase()))
    const extra = (catalogue[device] || [])
      .filter(o => !seen.has(o.model.toLowerCase()))
      .sort((a, b) => a.model.localeCompare(b.model, undefined, { numeric: true }))
    const all = [...popular, ...extra]
    const q = model.trim().toLowerCase()
    if (!q) return all.slice(0, 12)
    const tokens = q.split(/\s+/).filter(Boolean)
    return all.filter(o => tokens.every(t => `${o.make} ${o.model}`.toLowerCase().includes(t))).slice(0, 12)
  })()

  const pickDevice = (option: DeviceOption) => {
    setMake(option.make)
    setModel(option.model)
    setPickerOpen(false)
  }

  const effectiveMake = make || inferMake(model) || 'Unspecified'
  // Repair dropdown — full per-type list filtered by whatever is typed.
  const issueOptions = (() => {
    if (!device) return []
    const all = getIssuesForDeviceType(device)
    const q = issue.trim().toLowerCase()
    if (!q) return all.slice(0, 12)
    const tokens = q.split(/\s+/).filter(Boolean)
    return all.filter(s => tokens.every(t => s.toLowerCase().includes(t))).slice(0, 12)
  })()

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (saving) return
    setError('')
    setSaving(true)
    try {
      requestId.current ||= crypto.randomUUID()
      const response = await fetch('/api/jobs/quick-log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: requestId.current,
          kind,
          device_type: device,
          device_make: effectiveMake,
          device_model: model,
          issue: kind === 'sale' ? 'Device sale' : issue,
          notes,
          amount,
          status,
        }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not save this repair.')
      setSaved(result)
    } catch (err) {
      setError((err as Error).message || 'Could not save this repair. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  function logAnother() {
    setSaved(null)
    setDevice('')
    setModel('')
    setMake('')
    setIssue('')
    setNotes('')
    setAmount('')
    setStatus('COMPLETED')
    setError('')
    requestId.current = null
  }

  const inputClass = 'w-full rounded-xl border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-4 py-3 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary'

  return (
    <main className="min-h-screen bg-gray-50 dark:bg-gray-900 p-4">
      <div className="mx-auto max-w-lg space-y-5">
        <Link href="/app/jobs" className="inline-block py-2 text-sm font-semibold text-primary">← Repair jobs</Link>
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900 dark:text-white"><Zap className="h-6 w-6 text-primary" />Quick repair log</h1>
          <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">Record a walk-in repair without customer details.</p>
        </div>
        {saved ? (
          <section className="rounded-2xl bg-white dark:bg-gray-800 p-6 shadow-sm space-y-4" aria-live="polite">
            <CheckCircle className="h-10 w-10 text-green-600" />
            <h2 className="text-xl font-bold text-gray-900 dark:text-white">{kind === 'sale' ? 'Sale' : 'Repair'} saved · {saved.job_ref}</h2>
            <p className="text-sm text-gray-600 dark:text-gray-300">{kind === 'sale' ? 'Added to your sales records.' : status === 'COMPLETED' ? 'Added to job history and completed-job analytics.' : 'Added to your active jobs. You can add customer details later.'}</p>
            <button onClick={logAnother} className="w-full rounded-xl bg-primary px-4 py-3 font-bold text-white">Log another repair</button>
            <Link href={`/app/jobs/${saved.id}`} className="block text-center py-2 font-semibold text-primary">View repair</Link>
          </section>
        ) : (
          <form onSubmit={save} className="rounded-2xl bg-white dark:bg-gray-800 p-5 shadow-sm space-y-5">
            <fieldset disabled={saving} className="space-y-5 disabled:opacity-60">
              <div className="grid grid-cols-2 gap-2" role="group" aria-label="Entry type">
                <button type="button" aria-pressed={kind === 'repair'} onClick={() => setKind('repair')} className={`flex items-center justify-center gap-2 rounded-xl border-2 px-2 py-3 text-sm font-semibold ${kind === 'repair' ? 'border-primary bg-primary text-white' : 'border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-200'}`}><Zap className="h-4 w-4" />Repair</button>
                <button type="button" aria-pressed={kind === 'sale'} onClick={() => setKind('sale')} className={`flex items-center justify-center gap-2 rounded-xl border-2 px-2 py-3 text-sm font-semibold ${kind === 'sale' ? 'border-primary bg-primary text-white' : 'border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-200'}`}><ShoppingBag className="h-4 w-4" />Device sale</button>
              </div>
              <div>
                <label className="block text-sm font-semibold mb-2 text-gray-900 dark:text-white">Device type</label>
                <div className="grid grid-cols-3 gap-2" role="group" aria-label="Device type">
                  {QUICK_REPAIR_DEVICES.map(option => (
                    <button key={option.value} type="button" aria-pressed={device === option.value} onClick={() => { setDevice(option.value); setModel(''); setMake(''); setPickerOpen(true) }} className={`rounded-xl border-2 px-2 py-3 text-sm font-semibold ${device === option.value ? 'border-primary bg-primary text-white' : 'border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-200'}`}>{option.label}</button>
                  ))}
                </div>
              </div>
              <div className="relative">
                <label htmlFor="quick-model" className="block text-sm font-semibold mb-2 text-gray-900 dark:text-white">Model <span className="font-normal text-gray-500">(pick or type)</span></label>
                <div className="relative">
                  <input
                    id="quick-model"
                    value={model}
                    onChange={event => { setModel(event.target.value); setMake(''); setPickerOpen(true) }}
                    onFocus={() => setPickerOpen(true)}
                    maxLength={120}
                    placeholder={device === 'console' ? 'e.g. PlayStation 5' : 'e.g. iPhone 12'}
                    autoComplete="off"
                    className={inputClass}
                  />
                  <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
                </div>
                {pickerOpen && deviceOptions.length > 0 && (
                  <div className="absolute z-20 mt-1 w-full max-h-60 overflow-y-auto rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 shadow-lg divide-y divide-gray-100 dark:divide-gray-700">
                    {deviceOptions.map(option => (
                      <button
                        key={`${option.make}-${option.model}`}
                        type="button"
                        onClick={() => pickDevice(option)}
                        className="w-full text-left px-4 py-2.5 hover:bg-gray-50 dark:hover:bg-gray-700"
                      >
                        <p className="font-semibold text-sm text-gray-900 dark:text-white">{option.model}</p>
                        <p className="text-xs text-gray-500 dark:text-gray-400">{option.make}</p>
                      </button>
                    ))}
                  </div>
                )}
                {pickerOpen && (
                  <button type="button" onClick={() => setPickerOpen(false)} className="mt-1 text-xs font-semibold text-gray-400">Close suggestions</button>
                )}
              </div>
              {kind === 'sale' ? (
                <div>
                  <label htmlFor="quick-notes" className="block text-sm font-semibold mb-2 text-gray-900 dark:text-white">Details <span className="font-normal text-gray-500">(optional — storage, condition, colour)</span></label>
                  <input id="quick-notes" value={notes} onChange={event => setNotes(event.target.value)} maxLength={500} placeholder="e.g. 128GB, good condition" className={inputClass} />
                </div>
              ) : (
                <div className="relative">
                  <label htmlFor="quick-issue" className="block text-sm font-semibold mb-2 text-gray-900 dark:text-white">Repair carried out / needed</label>
                  <div className="relative">
                    <input
                      id="quick-issue"
                      required
                      value={issue}
                      onChange={event => { setIssue(event.target.value); setIssueOpen(true) }}
                      onFocus={() => setIssueOpen(true)}
                      maxLength={500}
                      placeholder="e.g. Battery replacement"
                      autoComplete="off"
                      className={inputClass}
                    />
                    <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
                  </div>
                  {issueOpen && issueOptions.length > 0 && (
                    <div className="absolute z-20 mt-1 w-full max-h-60 overflow-y-auto rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 shadow-lg divide-y divide-gray-100 dark:divide-gray-700">
                      {issueOptions.map(s => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => { setIssue(s); setIssueOpen(false) }}
                          className="w-full text-left px-4 py-2.5 text-sm font-semibold text-gray-900 dark:text-white hover:bg-gray-50 dark:hover:bg-gray-700"
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                  )}
                  {issueOpen && (
                    <button type="button" onClick={() => setIssueOpen(false)} className="mt-1 text-xs font-semibold text-gray-400">Close suggestions</button>
                  )}
                </div>
              )}
              <div>
                <label htmlFor="quick-amount" className="block text-sm font-semibold mb-2 text-gray-900 dark:text-white">{kind === 'sale' ? 'Sale price (£)' : <>Amount charged (£) <span className="font-normal text-gray-500">(optional)</span></>}</label>
                <input id="quick-amount" type="number" inputMode="decimal" min="0" max="99999999.99" step="0.01" required={kind === 'sale'} value={amount} onChange={event => setAmount(event.target.value)} placeholder={kind === 'sale' ? 'e.g. 250' : 'e.g. 55'} className={inputClass} />
                <RepairPriceSuggestions
                  deviceType={device || 'other'}
                  make={effectiveMake === 'Unspecified' ? '' : effectiveMake}
                  model={model}
                  issue={kind === 'sale' ? 'Device sale' : issue}
                  onAccept={price => setAmount(price)}
                />
              </div>
              {kind === 'repair' && (
                <div>
                  <label htmlFor="quick-status" className="block text-sm font-semibold mb-2 text-gray-900 dark:text-white">Repair status</label>
                  <select id="quick-status" value={status} onChange={event => setStatus(event.target.value)} className={inputClass}>
                    <option value="COMPLETED">Finished and returned to customer</option>
                    <option value="RECEIVED">Still in progress / device in shop</option>
                  </select>
                </div>
              )}
            </fieldset>
            {error && <p role="alert" className="rounded-xl bg-red-50 dark:bg-red-900/20 p-3 text-sm text-red-700 dark:text-red-300">{error}</p>}
            <button type="submit" disabled={saving || !device || (kind === 'sale' ? !amount : !issue.trim())} className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-4 font-bold text-white disabled:opacity-50">
              {saving && <Loader2 className="h-5 w-5 animate-spin" />}{saving ? 'Saving…' : kind === 'sale' ? 'Save sale' : 'Save repair'}
            </button>
          </form>
        )}
      </div>
    </main>
  )
}
