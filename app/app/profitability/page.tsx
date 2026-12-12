'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import {
  CalendarDays,
  ChevronRight,
  Home,
  Lightbulb,
  Loader2,
  PoundSterling,
  Save,
  Settings2,
  TrendingDown,
  TrendingUp,
  WalletCards,
  Wrench,
} from 'lucide-react'
import {
  PROFITABILITY_TRACKING_START,
  ProfitabilityEntry,
  ProfitabilitySettings,
  dailyOverhead,
  dateOffsetKey,
  entryCashAdvanceRepayment,
  entryCashAfterAdvance,
  entryNetProfit,
  entrySumUpFee,
  missingProfitabilityFields,
  monthlyOverhead,
} from '@/lib/profitability'

type ApiData = {
  success: boolean
  today: string
  entries: ProfitabilityEntry[]
  settings: ProfitabilitySettings
  storage: 'supabase_table' | 'admin_settings_fallback'
  suggestion?: {
    date: string
    revenue: number
    job_count: number
    job_refs: string[]
    jobs?: Array<{
      job_ref: string
      device: string | null
      repair: string | null
      price: number
    }>
  }
  overhead: {
    monthly: number
    daily: number
    trading_days_per_week: number
    trading_weekdays: number[]
  }
  reminder: {
    show: boolean
    missing_dates: string[]
    previous_missing: number
    today_missing: boolean
  }
}

type Period = {
  key: 'this_week' | 'last_week' | 'two_weeks' | 'four_weeks' | 'three_months' | 'rolling_seven' | 'rolling_thirty'
  label: string
  short: string
  days: number
}

const PERIODS: Period[] = [
  { key: 'this_week', label: 'This week', short: 'TW', days: 7 },
  { key: 'last_week', label: 'Last week', short: 'LW', days: 7 },
  { key: 'two_weeks', label: 'Last 2 weeks', short: '2W', days: 14 },
  { key: 'four_weeks', label: '4 weeks', short: '4W', days: 28 },
  { key: 'three_months', label: '3 months', short: '3M', days: 90 },
  { key: 'rolling_seven', label: 'Rolling 7 days', short: 'R7', days: 7 },
  { key: 'rolling_thirty', label: 'Rolling 30 days', short: 'R30', days: 30 },
]

function money(value: number, decimals = 0) {
  return new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency: 'GBP',
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(Number.isFinite(value) ? value : 0)
}

function prettyDate(value: string) {
  return new Date(`${value}T12:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'Europe/London',
  })
}

function toInput(value: number | undefined) {
  return value === undefined ? '' : String(value)
}

// Till-friendly money entry: accepts "12.50" but also "80+40+25" or
// "80, 40, 25" and returns the summed total — no calculator needed.
// Returns null when any piece isn't a valid non-negative number.
function parseMoneyInput(raw: string): number | null {
  const pieces = String(raw).split(/[+,]/).map(piece => piece.trim()).filter(Boolean)
  if (pieces.length === 0) return 0
  let total = 0
  for (const piece of pieces) {
    const value = Number(piece)
    if (!Number.isFinite(value) || value < 0) return null
    total += value
  }
  return Math.round(total * 100) / 100
}

function collapseMoneyInput(raw: string, setter: (value: string) => void) {
  if (!/[+,]/.test(raw)) return
  const total = parseMoneyInput(raw)
  if (total !== null) setter(String(total))
}

function appendPlus(raw: string) {
  const trimmed = raw.trim().replace(/[+\s,]+$/, '')
  return trimmed ? `${trimmed} + ` : raw
}

// Money entry field with a £ prefix and an in-field "+" button, since
// mobile decimal keypads have no + or , key for multi-amount entry.
// Enter also appends "+" instead of submitting the form.
function MoneyInput({
  value,
  onChange,
  onBlur,
  autoFocus,
  placeholder,
  className,
}: {
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  autoFocus?: boolean
  placeholder?: string
  className: string
}) {
  const addAmount = () => onChange(appendPlus(value))
  return (
    <div className="relative">
      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400">£</span>
      <input
        inputMode="decimal"
        type="text"
        autoFocus={autoFocus}
        placeholder={placeholder}
        value={value}
        onChange={event => onChange(event.target.value)}
        onBlur={onBlur}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault()
            addAmount()
          }
        }}
        className={`${className} pl-7 pr-11`}
      />
      <button
        type="button"
        aria-label="Add another amount"
        title="Add another amount"
        onPointerDown={event => event.preventDefault()}
        onClick={addAmount}
        className="absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-2xl font-black leading-none text-primary hover:bg-primary/10"
      >
        +
      </button>
    </div>
  )
}

function pctChange(current: number, previous: number) {
  if (previous === 0) return current === 0 ? 0 : null
  return Math.round(((current - previous) / previous) * 100)
}

function summarise(entries: ProfitabilityEntry[]) {
  const revenue = entries.reduce((sum, entry) => sum + entry.revenue, 0)
  const parts = entries.reduce((sum, entry) => sum + entry.parts_cost, 0)
  const petty = entries.reduce((sum, entry) => sum + entry.petty_cash_cost, 0)
  const overhead = entries.reduce((sum, entry) => sum + entry.daily_overhead, 0)
  const jobs = entries.reduce((sum, entry) => sum + entry.job_count, 0)
  const sumupTakings = entries.reduce((sum, entry) => sum + entry.sumup_takings, 0)
  const sumupFees = entries.reduce((sum, entry) => sum + entrySumUpFee(entry), 0)
  const cashAdvance = entries.reduce((sum, entry) => sum + entryCashAdvanceRepayment(entry), 0)
  const gross = revenue - parts
  const net = entries.reduce((sum, entry) => sum + entryNetProfit(entry), 0)
  const cashAfterAdvance = entries.reduce((sum, entry) => sum + entryCashAfterAdvance(entry), 0)
  const activeDays = entries.length

  return {
    revenue,
    gross,
    parts,
    petty,
    overhead,
    jobs,
    sumupTakings,
    sumupFees,
    cashAdvance,
    cashAfterAdvance,
    net,
    activeDays,
    avgRevenue: activeDays ? revenue / activeDays : 0,
    avgNet: activeDays ? net / activeDays : 0,
    avgJobs: activeDays ? jobs / activeDays : 0,
    avgJobValue: jobs ? revenue / jobs : 0,
    partsPct: revenue ? (parts / revenue) * 100 : 0,
  }
}

function Stat({
  label,
  value,
  note,
  icon,
}: {
  label: string
  value: string
  note?: string
  icon: React.ReactNode
}) {
  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
      <div className="mb-2 flex items-center gap-2 text-gray-500 dark:text-gray-400">
        {icon}
        <span className="text-xs font-semibold uppercase tracking-wide">{label}</span>
      </div>
      <p className="text-2xl font-black tabular-nums text-gray-900 dark:text-white">{value}</p>
      {note && <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{note}</p>}
    </div>
  )
}

export default function ProfitabilityPage() {
  const [data, setData] = useState<ApiData | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [savingCosts, setSavingCosts] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [periodIndex, setPeriodIndex] = useState(0)
  const [insightIndex, setInsightIndex] = useState(0)
  const [showCosts, setShowCosts] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const [showProfitPreview, setShowProfitPreview] = useState(false)

  const [entryDate, setEntryDate] = useState('')
  const [suggestion, setSuggestion] = useState<ApiData['suggestion'] | null>(null)
  const [showCollectedDetail, setShowCollectedDetail] = useState(false)
  const [excludedJobs, setExcludedJobs] = useState<Set<string>>(new Set())
  const [extraAmounts, setExtraAmounts] = useState<string[]>([])
  const [revenue, setRevenue] = useState('')
  const [partsCost, setPartsCost] = useState('')
  const [pettyCashCost, setPettyCashCost] = useState('')
  const [jobCount, setJobCount] = useState('')
  const [sumupTakings, setSumupTakings] = useState('')

  const [rent, setRent] = useState('')
  const [internet, setInternet] = useState('')
  const [water, setWater] = useState('')
  const [electricity, setElectricity] = useState('')
  const [sumupFeePercent, setSumupFeePercent] = useState('0.99')
  const [cashAdvancePercent, setCashAdvancePercent] = useState('15')

  const load = async () => {
    setLoading(true)
    try {
      const response = await fetch('/api/profitability?days=400', { cache: 'no-store' })
      const json = await response.json()
      if (!response.ok) throw new Error(json.details || json.error || 'Failed to load profitability')
      setData(json)
      if (json.suggestion) setSuggestion(json.suggestion)
      if (!entryDate) setEntryDate(json.today)
      setRent(toInput(json.settings.rent_monthly))
      setInternet(toInput(json.settings.internet_monthly))
      setWater(toInput(json.settings.water_monthly))
      setElectricity(toInput(json.settings.electricity_monthly))
      setSumupFeePercent(toInput(json.settings.sumup_fee_percent))
      setCashAdvancePercent(toInput(json.settings.cash_advance_percent))
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Failed to load profitability')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [])

  useEffect(() => {
    if (!data || !entryDate) return
    const existing = data.entries.find(entry => entry.entry_date === entryDate)
    setRevenue(existing ? toInput(existing.revenue) : '')
    setPartsCost(existing ? toInput(existing.parts_cost) : '')
    setPettyCashCost(existing ? toInput(existing.petty_cash_cost) : '')
    setJobCount(existing ? toInput(existing.job_count) : '')
    setSumupTakings(existing ? toInput(existing.sumup_takings) : '')
    setMessage(null)
    setShowCollectedDetail(false)
    setExcludedJobs(new Set())
    setExtraAmounts([])

    if (existing) {
      setSuggestion(null)
      return
    }
    if (data.suggestion?.date === entryDate) {
      setSuggestion(data.suggestion)
      return
    }
    let cancelled = false
    fetch(`/api/profitability?suggest=${entryDate}`, { cache: 'no-store' })
      .then(res => (res.ok ? res.json() : null))
      .then(json => { if (!cancelled) setSuggestion(json?.suggestion || null) })
      .catch(() => { if (!cancelled) setSuggestion(null) })
    return () => { cancelled = true }
  }, [entryDate, data])

  const period = PERIODS[periodIndex]

  const existingEntry = useMemo(
    () => data?.entries.find(entry => entry.entry_date === entryDate) || null,
    [data, entryDate]
  )

  const enteredDates = useMemo(
    () => new Set(data?.entries.map(entry => entry.entry_date) || []),
    [data]
  )

  const historyDates = useMemo(() => {
    if (!data) return []

    const tradingWeekdays = new Set(data.overhead.trading_weekdays)
    const dates: string[] = []

    for (let offset = 0; offset >= -399; offset--) {
      const date = dateOffsetKey(data.today, offset)
      if (date < PROFITABILITY_TRACKING_START) break
      const weekday = new Date(`${date}T12:00:00.000Z`).getUTCDay()
      if (tradingWeekdays.has(weekday)) dates.push(date)
    }

    return dates
  }, [data])

  const { currentEntries, previousEntries, current, previous } = useMemo(() => {
    if (!data) {
      const empty = summarise([])
      return { currentEntries: [], previousEntries: [], current: empty, previous: empty }
    }

    // Calendar weeks run Monday–Sunday; include today's saved entry when present.
    const weekday = new Date(`${data.today}T12:00:00Z`).getUTCDay()
    const mondayOffset = (weekday + 6) % 7
    const thisMonday = dateOffsetKey(data.today, -mondayOffset)
    const currentTo = period.key === 'last_week' ? dateOffsetKey(thisMonday, -1) :
      period.key === 'this_week' ? data.today :
      period.key === 'two_weeks' || period.key === 'four_weeks' ? data.today : dateOffsetKey(data.today, -1)
    const currentFrom = period.key === 'last_week' ? dateOffsetKey(thisMonday, -7) :
      period.key === 'this_week' ? thisMonday : dateOffsetKey(currentTo, -(period.days - 1))
    const previousTo = dateOffsetKey(currentFrom, -1)
    const previousFrom = dateOffsetKey(previousTo, -(period.days - 1))

    const currentRows = data.entries.filter(entry => entry.entry_date >= currentFrom && entry.entry_date <= currentTo)
    const previousRows = data.entries.filter(entry => entry.entry_date >= previousFrom && entry.entry_date <= previousTo)

    return {
      currentEntries: currentRows,
      previousEntries: previousRows,
      current: summarise(currentRows),
      previous: summarise(previousRows),
    }
  }, [data, period.days, period.key])

  const insights = useMemo(() => {
    if (!data) return ['Add your first day to start building useful trends.']
    if (currentEntries.length === 0) return ['Add a daily entry and I’ll start comparing revenue, profit, jobs and costs automatically.']

    const result: string[] = []
    const revenueChange = pctChange(current.avgRevenue, previous.avgRevenue)
    const profitChange = pctChange(current.avgNet, previous.avgNet)
    const jobsChange = pctChange(current.avgJobs, previous.avgJobs)

    if (revenueChange !== null && previous.activeDays > 0) {
      result.push(
        revenueChange === 0
          ? `Average daily revenue is flat versus the previous ${period.label}.`
          : `Average daily revenue is ${Math.abs(revenueChange)}% ${revenueChange > 0 ? 'higher' : 'lower'} than the previous ${period.label}.`
      )
    }

    if (profitChange !== null && previous.activeDays > 0) {
      result.push(
        profitChange === 0
          ? `Average daily profit is unchanged versus the previous ${period.label}.`
          : `Average daily profit is ${Math.abs(profitChange)}% ${profitChange > 0 ? 'higher' : 'lower'} than the previous ${period.label}.`
      )
    }

    if (jobsChange !== null && previous.activeDays > 0) {
      result.push(
        `Jobs per entered day are ${Math.abs(jobsChange)}% ${jobsChange >= 0 ? 'higher' : 'lower'} than the previous ${period.label}; average job value is ${money(current.avgJobValue)}.`
      )
    } else {
      result.push(`Average job value is ${money(current.avgJobValue)} across ${current.jobs} job${current.jobs === 1 ? '' : 's'} in this view.`)
    }

    result.push(`Parts are using ${current.partsPct.toFixed(1)}% of revenue in this ${period.label} view.`)

    const weekday = new Map<number, { total: number; count: number }>()
    for (const entry of currentEntries) {
      const day = new Date(`${entry.entry_date}T12:00:00Z`).getUTCDay()
      const row = weekday.get(day) || { total: 0, count: 0 }
      row.total += entryNetProfit(entry)
      row.count += 1
      weekday.set(day, row)
    }
    if (weekday.size > 1) {
      const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
      const best = [...weekday.entries()]
        .map(([day, row]) => ({ day, avg: row.total / row.count, count: row.count }))
        .sort((a, b) => b.avg - a.avg)[0]
      result.push(`${names[best.day]} is currently the strongest weekday in this view at about ${money(best.avg)} average net profit from ${best.count} entr${best.count === 1 ? 'y' : 'ies'}.`)
    }

    if (data.reminder.missing_dates.length > 0) {
      result.push(`There ${data.reminder.missing_dates.length === 1 ? 'is' : 'are'} ${data.reminder.missing_dates.length} missing trading-day entr${data.reminder.missing_dates.length === 1 ? 'y' : 'ies'} since tracking started.`)
    }

    return result
  }, [data, currentEntries, current, previous, period.label])

  useEffect(() => {
    if (insightIndex >= insights.length) setInsightIndex(0)
  }, [insights.length, insightIndex])

  const saveEntry = async (event: React.FormEvent) => {
    event.preventDefault()
    setMessage(null)

    const missing = missingProfitabilityFields({
      revenue,
      parts_cost: partsCost,
      petty_cash_cost: pettyCashCost,
      job_count: jobCount,
    })

    if (missing.length > 0) {
      setMessage('Fill in all four daily figures — enter 0 where none applies.')
      return
    }

    const parsedRevenue = parseMoneyInput(revenue)
    const parsedPartsCost = parseMoneyInput(partsCost)
    const parsedPettyCashCost = parseMoneyInput(pettyCashCost)
    const parsedSumupTakings = parseMoneyInput(sumupTakings || '0')
    if (parsedRevenue === null || parsedPartsCost === null || parsedPettyCashCost === null || parsedSumupTakings === null) {
      setMessage('One of the money fields has an invalid amount — use numbers like 80 or 80+40.')
      return
    }

    const wasEditing = Boolean(existingEntry)
    setSaving(true)
    try {
      const response = await fetch('/api/profitability', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entry_date: entryDate,
          revenue: parsedRevenue,
          parts_cost: parsedPartsCost,
          petty_cash_cost: parsedPettyCashCost,
          job_count: Number(jobCount),
          sumup_takings: parsedSumupTakings,
        }),
      })
      const json = await response.json()
      if (!response.ok) throw new Error(json.error || 'Failed to save')
      setMessage(wasEditing ? 'Updated' : 'Saved')
      await load()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Failed to save')
    } finally {
      setSaving(false)
    }
  }

  const saveCosts = async (event: React.FormEvent) => {
    event.preventDefault()
    setSavingCosts(true)
    setMessage(null)
    try {
      const response = await fetch('/api/profitability', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_settings',
          rent_monthly: Number(rent || 0),
          internet_monthly: Number(internet || 0),
          water_monthly: Number(water || 0),
          electricity_monthly: Number(electricity || 0),
          sumup_fee_percent: Number(sumupFeePercent || 0),
          cash_advance_percent: Number(cashAdvancePercent || 0),
        }),
      })
      const json = await response.json()
      if (!response.ok) throw new Error(json.error || 'Failed to save costs')
      setMessage('Monthly costs updated')
      await load()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Failed to save costs')
    } finally {
      setSavingCosts(false)
    }
  }

  const consolidation = useMemo(() => {
    const jobs = (suggestion?.jobs || []).filter(job => !excludedJobs.has(job.job_ref))
    const jobsTotal = jobs.reduce((sum, job) => sum + job.price, 0)
    let extrasTotal = 0
    let extrasValid = true
    for (const amount of extraAmounts) {
      const parsed = parseMoneyInput(amount)
      if (parsed === null) { extrasValid = false; continue }
      extrasTotal += parsed
    }
    return {
      jobs,
      jobsTotal: Math.round(jobsTotal * 100) / 100,
      extrasTotal: Math.round(extrasTotal * 100) / 100,
      extrasValid,
      total: Math.round((jobsTotal + extrasTotal) * 100) / 100,
    }
  }, [suggestion, excludedJobs, extraAmounts])

  const formPreview = useMemo(() => {
    if (!data) return { gross: 0, overhead: 0, sumupFee: 0, cashAdvance: 0, net: 0, cashAfterAdvance: 0, averageJob: 0 }
    const rev = Number(revenue || 0)
    const parts = Number(partsCost || 0)
    const petty = Number(pettyCashCost || 0)
    const jobs = Number(jobCount || 0)
    const cardTakings = Number(sumupTakings || 0)
    const overhead = dailyOverhead(
      data.settings,
      entryDate || data.today,
      new Set(data.overhead.trading_weekdays)
    )
    const sumupFee = cardTakings * Number(data.settings.sumup_fee_percent || 0) / 100
    const cashAdvance = cardTakings * Number(data.settings.cash_advance_percent || 0) / 100
    const net = rev - parts - petty - overhead - sumupFee
    return {
      gross: rev - parts - petty,
      overhead,
      sumupFee,
      cashAdvance,
      net,
      cashAfterAdvance: net - cashAdvance,
      averageJob: jobs > 0 ? rev / jobs : 0,
    }
  }, [data, entryDate, revenue, partsCost, pettyCashCost, jobCount, sumupTakings])

  if (loading && !data) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center">
        <Loader2 className="h-7 w-7 animate-spin text-primary" />
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <header className="sticky top-0 z-10 border-b border-gray-200 bg-white/95 backdrop-blur dark:border-gray-700 dark:bg-gray-800/95">
        <div className="mx-auto max-w-3xl px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Link href="/app/jobs" className="flex h-10 w-10 items-center justify-center rounded-xl hover:bg-gray-100 dark:hover:bg-gray-700" title="Repair Jobs">
                <Home className="h-5 w-5 text-primary" />
              </Link>
              <div>
                <h1 className="flex items-center gap-2 text-lg font-black text-gray-900 dark:text-white">
                  <PoundSterling className="h-5 w-5 text-primary" />
                  Profitability
                </h1>
                <p className="text-xs text-gray-500 dark:text-gray-400">Fast daily numbers, useful trends</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowCosts(value => !value)}
              className={`flex h-10 items-center gap-2 rounded-xl px-3 text-sm font-semibold ${showCosts ? 'bg-primary text-white' : 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200'}`}
            >
              <Settings2 className="h-4 w-4" />
              Costs
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-4 p-4 pb-20">
        {message && (
          <div className={`rounded-xl border px-4 py-3 text-sm font-medium ${message === 'Saved' || message === 'Updated' || message.includes('updated') ? 'border-green-200 bg-green-50 text-green-800 dark:border-green-800 dark:bg-green-900/20 dark:text-green-300' : 'border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300'}`}>
            {message}
          </div>
        )}

        {data?.storage === 'admin_settings_fallback' && (
          <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs leading-relaxed text-blue-800 dark:border-blue-800 dark:bg-blue-900/20 dark:text-blue-200">
            <strong>Temporary storage active:</strong> entries are being saved safely in Supabase now, but the dedicated profitability SQL migration has not been applied yet. Once it is run, existing entries are copied across automatically.
          </div>
        )}

        {data?.reminder.missing_dates.length ? (
          <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-4 dark:border-amber-700 dark:bg-amber-900/20">
            <div className="flex items-start gap-3">
              <CalendarDays className="mt-0.5 h-5 w-5 flex-shrink-0 text-amber-700 dark:text-amber-400" />
              <div className="min-w-0 flex-1">
                <p className="font-bold text-amber-900 dark:text-amber-200">
                  {data.reminder.missing_dates.length === 1 ? '1 trading day needs entering' : `${data.reminder.missing_dates.length} trading days need entering`}
                </p>
                <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
                  {data.reminder.missing_dates.map(date => (
                    <button
                      type="button"
                      key={date}
                      onClick={() => setEntryDate(date)}
                      className="flex-shrink-0 rounded-lg bg-white px-3 py-2 text-xs font-bold text-amber-900 shadow-sm dark:bg-gray-800 dark:text-amber-200"
                    >
                      {prettyDate(date)}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {showCosts && data && (
          <form onSubmit={saveCosts} className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
            <div className="mb-4">
              <h2 className="font-bold text-gray-900 dark:text-white">Recurring monthly costs</h2>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                Edit these whenever the regular shop bills change. Fixed overhead is spread across the actual dates marked open in Admin Settings for each calendar month. Currently {data.overhead.trading_days_per_week} trading days per week.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {[
                ['Rent', rent, setRent],
                ['Internet', internet, setInternet],
                ['Water', water, setWater],
                ['Electricity', electricity, setElectricity],
              ].map(([label, value, setter]) => (
                <label key={label as string} className="block">
                  <span className="mb-1 block text-xs font-semibold text-gray-600 dark:text-gray-300">{label as string}</span>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400">£</span>
                    <input
                      inputMode="decimal"
                      type="number"
                      min="0"
                      step="0.01"
                      value={value as string}
                      onChange={event => (setter as React.Dispatch<React.SetStateAction<string>>)(event.target.value)}
                      className="h-12 w-full rounded-xl border border-gray-300 bg-white pl-7 pr-3 text-base text-gray-900 outline-none focus:ring-2 focus:ring-primary dark:border-gray-600 dark:bg-gray-700 dark:text-white"
                    />
                  </div>
                </label>
              ))}
            </div>
            <div className="mt-4 rounded-xl border border-gray-100 p-3 dark:border-gray-700">
              <p className="mb-2 text-xs font-bold text-gray-700 dark:text-gray-200">SumUp deductions</p>
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-500 dark:text-gray-400">Card fee %</span>
                  <input
                    inputMode="decimal"
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    value={sumupFeePercent}
                    onChange={event => setSumupFeePercent(event.target.value)}
                    className="h-11 w-full rounded-xl border border-gray-300 bg-white px-3 text-sm font-semibold text-gray-900 dark:border-gray-600 dark:bg-gray-700 dark:text-white"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-500 dark:text-gray-400">Cash advance %</span>
                  <input
                    inputMode="decimal"
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    value={cashAdvancePercent}
                    onChange={event => setCashAdvancePercent(event.target.value)}
                    className="h-11 w-full rounded-xl border border-gray-300 bg-white px-3 text-sm font-semibold text-gray-900 dark:border-gray-600 dark:bg-gray-700 dark:text-white"
                  />
                </label>
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-gray-400">
                The card fee reduces operating profit. The cash-advance repayment is shown separately as a cashflow deduction.
              </p>
            </div>

            <div className="mt-4 flex items-center justify-between rounded-xl bg-gray-50 p-3 dark:bg-gray-700/50">
              <div>
                <p className="text-xs text-gray-500 dark:text-gray-400">Monthly fixed overhead</p>
                <p className="text-lg font-black text-gray-900 dark:text-white">
                  {money(monthlyOverhead({
                    rent_monthly: Number(rent || 0),
                    internet_monthly: Number(internet || 0),
                    water_monthly: Number(water || 0),
                    electricity_monthly: Number(electricity || 0),
                    sumup_fee_percent: Number(sumupFeePercent || 0),
                    cash_advance_percent: Number(cashAdvancePercent || 0),
                  }), 2)}
                </p>
              </div>
              <button
                type="submit"
                disabled={savingCosts}
                className="inline-flex h-11 items-center gap-2 rounded-xl bg-primary px-4 font-bold text-white disabled:opacity-50"
              >
                {savingCosts ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                Save costs
              </button>
            </div>
          </form>
        )}

        {data && (
          <>
            <form onSubmit={saveEntry} className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
              <div className="mb-4 flex items-start justify-between gap-3">
                <div>
                  <h2 className="font-black text-gray-900 dark:text-white">
                    {existingEntry ? 'Edit day' : 'Daily entry'}
                  </h2>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {existingEntry ? 'This date already has figures saved.' : 'Four core numbers. SumUp is optional and calculated automatically.'}
                  </p>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <input
                    type="date"
                    value={entryDate}
                    min={PROFITABILITY_TRACKING_START}
                    max={data.today}
                    onChange={event => setEntryDate(event.target.value)}
                    className="h-11 rounded-xl border border-gray-300 bg-white px-3 text-sm font-semibold text-gray-900 dark:border-gray-600 dark:bg-gray-700 dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowHistory(value => !value)}
                    className="px-1 text-[11px] font-semibold text-gray-400 hover:text-primary dark:text-gray-500"
                  >
                    {showHistory ? 'Hide previous days' : 'Previous days'}
                  </button>
                </div>
              </div>

              {showHistory && (
                <div className="mb-4 rounded-xl border border-gray-200 bg-gray-50 p-3 dark:border-gray-700 dark:bg-gray-900/30">
                  <div className="mb-2 flex items-center justify-between gap-3">
                    <p className="text-xs font-bold text-gray-700 dark:text-gray-200">Entry history</p>
                    <p className="text-[10px] text-gray-400">Tap a day to open it</p>
                  </div>
                  <div className="max-h-56 space-y-1 overflow-y-auto pr-1">
                    {historyDates.map(date => {
                      const entered = enteredDates.has(date)
                      const selected = entryDate === date
                      return (
                        <button
                          type="button"
                          key={date}
                          onClick={() => {
                            setEntryDate(date)
                            setShowHistory(false)
                          }}
                          className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs transition ${selected
                            ? 'bg-primary text-white'
                            : entered
                              ? 'bg-white text-gray-800 hover:bg-gray-100 dark:bg-gray-800 dark:text-gray-100 dark:hover:bg-gray-700'
                              : 'text-amber-800 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-900/20'
                          }`}
                        >
                          <span className="font-semibold">{prettyDate(date)}</span>
                          <span className={`text-[10px] font-bold uppercase tracking-wide ${selected ? 'text-white/80' : entered ? 'text-green-600 dark:text-green-400' : 'text-amber-500'}`}>
                            {entered ? 'Entered' : 'Missing'}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {suggestion && suggestion.date === entryDate && suggestion.job_count > 0 && (
                <div className="mb-4 rounded-xl border border-green-200 bg-green-50 dark:border-green-800 dark:bg-green-900/20">
                  <div className="flex items-center gap-2 px-4 py-3">
                    <button
                      type="button"
                      onClick={() => {
                        setRevenue(String(suggestion.revenue))
                        setJobCount(String(suggestion.job_count))
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <span className="block text-sm font-semibold text-green-800 dark:text-green-300">
                        {suggestion.job_count} job{suggestion.job_count === 1 ? '' : 's'} collected · {money(suggestion.revenue, 2)} — tap to fill
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowCollectedDetail(value => !value)}
                      className="flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-bold text-green-700 hover:bg-green-100 dark:text-green-300 dark:hover:bg-green-900/40"
                    >
                      Details
                      <ChevronRight className={`h-3.5 w-3.5 transition-transform ${showCollectedDetail ? 'rotate-90' : ''}`} />
                    </button>
                  </div>

                  {showCollectedDetail && (
                    <div className="border-t border-green-200 px-4 pb-3 pt-2 dark:border-green-800">
                      {(suggestion.jobs || []).length > 0 ? (
                        <div className="space-y-1">
                          {(suggestion.jobs || []).map(job => {
                            const excluded = excludedJobs.has(job.job_ref)
                            return (
                              <button
                                type="button"
                                key={job.job_ref}
                                onClick={() => setExcludedJobs(previous => {
                                  const next = new Set(previous)
                                  if (next.has(job.job_ref)) next.delete(job.job_ref)
                                  else next.add(job.job_ref)
                                  return next
                                })}
                                className={`flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition ${excluded ? 'opacity-40' : 'bg-white/60 dark:bg-gray-800/40'}`}
                              >
                                <span className={`flex h-5 w-5 flex-shrink-0 items-center justify-center rounded border text-[11px] font-black ${excluded ? 'border-gray-300 text-transparent dark:border-gray-600' : 'border-green-600 bg-green-600 text-white'}`}>
                                  ✓
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-xs font-bold text-gray-800 dark:text-gray-100">
                                    {job.job_ref}{job.device ? ` · ${job.device}` : ''}
                                  </span>
                                  {job.repair && (
                                    <span className="block truncate text-[11px] text-gray-500 dark:text-gray-400">{job.repair}</span>
                                  )}
                                </span>
                                <span className="flex-shrink-0 text-sm font-black tabular-nums text-gray-900 dark:text-white">
                                  {money(job.price, 2)}
                                </span>
                              </button>
                            )
                          })}
                        </div>
                      ) : (
                        <p className="py-1 text-[11px] text-gray-500 dark:text-gray-400">{suggestion.job_refs.join(', ')}</p>
                      )}

                      <div className="mt-3">
                        <p className="mb-1 text-[10px] font-bold uppercase tracking-wide text-green-700 dark:text-green-400">Add extra amounts</p>
                        {extraAmounts.map((amount, index) => (
                          <div key={index} className="mb-1.5 flex items-center gap-2">
                            <div className="flex-1">
                              <MoneyInput
                                value={amount}
                                placeholder="e.g. 25 + 12.50"
                                onChange={value => setExtraAmounts(previous => previous.map((a, i) => i === index ? value : a))}
                                onBlur={() => setExtraAmounts(previous => previous.map((a, i) => {
                                  if (i !== index) return a
                                  const total = parseMoneyInput(a)
                                  return /[+,]/.test(a) && total !== null ? String(total) : a
                                }))}
                                className={`h-10 w-full rounded-lg border bg-white text-sm font-semibold text-gray-900 outline-none focus:ring-2 focus:ring-primary dark:bg-gray-800 dark:text-white ${parseMoneyInput(amount) === null ? 'border-red-300 dark:border-red-700' : 'border-gray-300 dark:border-gray-600'}`}
                              />
                            </div>
                            <button
                              type="button"
                              onClick={() => setExtraAmounts(previous => previous.filter((_, i) => i !== index))}
                              className="flex h-8 w-8 items-center justify-center rounded-lg text-sm font-bold text-gray-400 hover:bg-green-100 hover:text-gray-600 dark:hover:bg-green-900/40"
                              title="Remove amount"
                            >
                              ×
                            </button>
                          </div>
                        ))}
                        <button
                          type="button"
                          onClick={() => setExtraAmounts(previous => [...previous, ''])}
                          className="mt-1 rounded-lg px-2 py-1 text-xs font-bold text-green-700 hover:bg-green-100 dark:text-green-300 dark:hover:bg-green-900/40"
                        >
                          + Add another amount
                        </button>
                      </div>

                      <div className="mt-3 flex items-center justify-between gap-3 border-t border-green-200 pt-3 dark:border-green-800">
                        <div className="text-xs text-green-800 dark:text-green-300">
                          <p className="font-semibold">
                            {consolidation.jobs.length} job{consolidation.jobs.length === 1 ? '' : 's'} {money(consolidation.jobsTotal, 2)}
                            {consolidation.extrasTotal > 0 && ` + extras ${money(consolidation.extrasTotal, 2)}`}
                          </p>
                          <p className="text-[10px] text-green-600 dark:text-green-400">Untick a job to leave it out; extras are added on top.</p>
                        </div>
                        <button
                          type="button"
                          disabled={!consolidation.extrasValid}
                          onClick={() => {
                            setRevenue(String(consolidation.total))
                            setJobCount(String(consolidation.jobs.length))
                          }}
                          className="flex h-11 items-center gap-2 rounded-xl bg-green-600 px-4 text-sm font-black text-white transition hover:bg-green-700 disabled:opacity-50"
                        >
                          Use {money(consolidation.total, 2)}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <label>
                  <span className="mb-1 block text-xs font-semibold text-gray-600 dark:text-gray-300">Revenue</span>
                  <MoneyInput
                    autoFocus
                    placeholder="0 or tap + to add amounts"
                    value={revenue}
                    onChange={setRevenue}
                    onBlur={() => collapseMoneyInput(revenue, setRevenue)}
                    className="h-14 w-full rounded-xl border border-gray-300 bg-white text-lg font-bold text-gray-900 outline-none focus:ring-2 focus:ring-primary dark:border-gray-600 dark:bg-gray-700 dark:text-white"
                  />
                </label>
                <label>
                  <span className="mb-1 block text-xs font-semibold text-gray-600 dark:text-gray-300">Parts cost</span>
                  <MoneyInput
                    value={partsCost}
                    onChange={setPartsCost}
                    onBlur={() => collapseMoneyInput(partsCost, setPartsCost)}
                    className="h-14 w-full rounded-xl border border-gray-300 bg-white text-lg font-bold text-gray-900 outline-none focus:ring-2 focus:ring-primary dark:border-gray-600 dark:bg-gray-700 dark:text-white"
                  />
                </label>
                <label>
                  <span className="mb-1 block text-xs font-semibold text-gray-600 dark:text-gray-300">Petty / other</span>
                  <MoneyInput
                    value={pettyCashCost}
                    onChange={setPettyCashCost}
                    onBlur={() => collapseMoneyInput(pettyCashCost, setPettyCashCost)}
                    className="h-14 w-full rounded-xl border border-gray-300 bg-white text-lg font-bold text-gray-900 outline-none focus:ring-2 focus:ring-primary dark:border-gray-600 dark:bg-gray-700 dark:text-white"
                  />
                </label>
                <label>
                  <span className="mb-1 block text-xs font-semibold text-gray-600 dark:text-gray-300">Jobs</span>
                  <input
                    inputMode="numeric"
                    type="number"
                    min="0"
                    step="1"
                    value={jobCount}
                    onChange={event => setJobCount(event.target.value)}
                    className="h-14 w-full rounded-xl border border-gray-300 bg-white px-3 text-lg font-bold text-gray-900 outline-none focus:ring-2 focus:ring-primary dark:border-gray-600 dark:bg-gray-700 dark:text-white"
                  />
                </label>
              </div>

              <label className="mt-3 block">
                <span className="mb-1 flex items-center justify-between text-xs font-semibold text-gray-600 dark:text-gray-300">
                  <span>SumUp card takings</span>
                  <span className="font-normal text-gray-400">optional</span>
                </span>
                <MoneyInput
                  value={sumupTakings}
                  onChange={setSumupTakings}
                  onBlur={() => collapseMoneyInput(sumupTakings, setSumupTakings)}
                  placeholder="0.00"
                  className="h-12 w-full rounded-xl border border-gray-300 bg-white text-base font-semibold text-gray-900 outline-none focus:ring-2 focus:ring-primary dark:border-gray-600 dark:bg-gray-700 dark:text-white"
                />
                <p className="mt-1 text-[11px] text-gray-400">Enter the daily SumUp total; the fees are calculated automatically.</p>
              </label>

              <button
                type="button"
                onClick={() => setShowProfitPreview(value => !value)}
                className="mt-3 flex w-full items-center justify-between rounded-lg px-1 py-1 text-left text-xs font-semibold text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300"
              >
                <span>Profit preview</span>
                <ChevronRight className={`h-3.5 w-3.5 transition-transform ${showProfitPreview ? 'rotate-90' : ''}`} />
              </button>

              {showProfitPreview && (
                <div className="mt-2 space-y-2 rounded-xl bg-gray-50 p-3 dark:bg-gray-700/50">
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">Gross</p>
                      <p className="font-black text-gray-900 dark:text-white">{money(formPreview.gross)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">Overhead</p>
                      <p className="font-black text-gray-900 dark:text-white">{money(formPreview.overhead)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">SumUp fee</p>
                      <p className="font-black text-gray-900 dark:text-white">-{money(formPreview.sumupFee)}</p>
                    </div>
                  </div>
                  <div className="border-t border-gray-200 pt-2 dark:border-gray-600">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-gray-500 dark:text-gray-400">Operating profit</span>
                      <span className={`font-black ${formPreview.net >= 0 ? 'text-green-700 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>{money(formPreview.net)}</span>
                    </div>
                    <div className="mt-1 flex items-center justify-between">
                      <span className="text-xs font-semibold text-gray-500 dark:text-gray-400">{data.settings.cash_advance_percent}% cash advance repayment</span>
                      <span className="font-bold text-amber-700 dark:text-amber-400">-{money(formPreview.cashAdvance)}</span>
                    </div>
                    <div className="mt-2 flex items-center justify-between border-t border-gray-200 pt-2 dark:border-gray-600">
                      <span className="text-xs font-black text-gray-700 dark:text-gray-200">Cash left after SumUp</span>
                      <span className={`text-lg font-black ${formPreview.cashAfterAdvance >= 0 ? 'text-green-700 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>{money(formPreview.cashAfterAdvance)}</span>
                    </div>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={saving || !entryDate}
                className="mt-4 flex h-14 w-full items-center justify-center gap-2 rounded-xl bg-primary text-base font-black text-white transition active:scale-[0.99] disabled:opacity-50"
              >
                {saving ? <Loader2 className="h-5 w-5 animate-spin" /> : <Save className="h-5 w-5" />}
                {existingEntry ? 'Update day' : 'Save day'}
              </button>
            </form>

            <section className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
              <div className="mb-4 flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">Performance view</p>
                  <h2 className="font-black text-gray-900 dark:text-white">{period.label}</h2>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setPeriodIndex(index => (index + 1) % PERIODS.length)
                    setInsightIndex(0)
                  }}
                  className="flex h-11 items-center gap-2 rounded-xl bg-gray-100 px-4 text-sm font-black text-gray-800 dark:bg-gray-700 dark:text-gray-100"
                  title="Tap to change period"
                >
                  {period.short}
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <Stat icon={<PoundSterling className="h-4 w-4" />} label="Revenue" value={money(current.revenue)} note={`${current.activeDays} days entered`} />
                <Stat icon={<WalletCards className="h-4 w-4" />} label="Net profit" value={money(current.net)} note={`${money(current.avgNet)} / entered day`} />
                <Stat icon={<Wrench className="h-4 w-4" />} label="Jobs" value={String(current.jobs)} note={`${current.avgJobs.toFixed(1)} / entered day`} />
                <Stat icon={<TrendingUp className="h-4 w-4" />} label="Avg job" value={money(current.avgJobValue)} note={`Parts ${current.partsPct.toFixed(1)}% of revenue`} />
              </div>

              <div className="mt-4 rounded-xl border border-gray-200 p-3 text-sm dark:border-gray-700">
                <h3 className="mb-2 font-bold text-gray-900 dark:text-white">Where the money goes</h3>
                {([
                  ['Revenue', current.revenue],
                  ['Parts', -current.parts],
                  ['Gross profit', current.gross],
                  ['Petty cash / other costs', -current.petty],
                  ['Allocated overheads', -current.overhead],
                  ['SumUp fees', -current.sumupFees],
                  ['Net profit', current.net],
                  ['Advance repayment (cash flow)', -current.cashAdvance],
                  ['Cash after deductions', current.cashAfterAdvance],
                ] as [string, number][]).map(([label, value]) => (
                  <div key={label} className={`flex justify-between gap-3 py-1 ${['Gross profit', 'Net profit', 'Cash after deductions'].includes(label) ? 'font-black text-gray-900 dark:text-white' : 'text-gray-600 dark:text-gray-300'}`}>
                    <span>{label}</span><span className="tabular-nums">{money(value, 2)}</span>
                  </div>
                ))}
                <p className="mt-2 text-xs text-gray-500">Gross profit is revenue less parts. SumUp fees are already deducted in net profit; advance repayments only reduce available cash. Overheads reflect costs allocated when each day was saved.</p>
              </div>

              {current.sumupTakings > 0 && (
                <div className="mt-3 rounded-xl bg-gray-50 p-3 dark:bg-gray-700/40">
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">SumUp fees</p>
                      <p className="text-sm font-black text-gray-900 dark:text-white">-{money(current.sumupFees)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">Advance repaid</p>
                      <p className="text-sm font-black text-amber-700 dark:text-amber-400">-{money(current.cashAdvance)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">Cash after both</p>
                      <p className="text-sm font-black text-gray-900 dark:text-white">{money(current.cashAfterAdvance)}</p>
                    </div>
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={() => setInsightIndex(index => (index + 1) % insights.length)}
                className="mt-4 w-full rounded-2xl border border-indigo-200 bg-indigo-50 p-4 text-left dark:border-indigo-800 dark:bg-indigo-900/20"
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-indigo-800 dark:text-indigo-300">
                    <Lightbulb className="h-4 w-4" />
                    <span className="text-xs font-black uppercase tracking-wide">Insight {insightIndex + 1} of {insights.length}</span>
                  </div>
                  <span className="text-[10px] font-semibold text-indigo-500">Tap for next</span>
                </div>
                <p className="text-sm font-semibold leading-relaxed text-indigo-950 dark:text-indigo-100">{insights[insightIndex]}</p>
              </button>

              {previousEntries.length > 0 && (
                <div className="mt-4 grid grid-cols-3 gap-2 border-t border-gray-100 pt-4 dark:border-gray-700">
                  {[
                    ['Revenue/day', pctChange(current.avgRevenue, previous.avgRevenue)],
                    ['Profit/day', pctChange(current.avgNet, previous.avgNet)],
                    ['Jobs/day', pctChange(current.avgJobs, previous.avgJobs)],
                  ].map(([label, value]) => (
                    <div key={label as string} className="text-center">
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">{label as string}</p>
                      <div className={`mt-1 flex items-center justify-center gap-1 text-sm font-black ${typeof value === 'number' && value > 0 ? 'text-green-600' : typeof value === 'number' && value < 0 ? 'text-red-600' : 'text-gray-600 dark:text-gray-300'}`}>
                        {typeof value === 'number' && value > 0 ? <TrendingUp className="h-3.5 w-3.5" /> : typeof value === 'number' && value < 0 ? <TrendingDown className="h-3.5 w-3.5" /> : null}
                        {typeof value === 'number' ? `${value > 0 ? '+' : ''}${value}%` : 'new'}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
              <h2 className="mb-3 text-sm font-black text-gray-900 dark:text-white">Recent entries</h2>
              <div className="space-y-2">
                {data.entries.slice(0, 10).map(entry => (
                  <button
                    type="button"
                    key={entry.id}
                    onClick={() => setEntryDate(entry.entry_date)}
                    className="flex w-full items-center justify-between gap-3 rounded-xl bg-gray-50 px-3 py-3 text-left dark:bg-gray-700/50"
                  >
                    <div>
                      <p className="text-sm font-bold text-gray-900 dark:text-white">{prettyDate(entry.entry_date)}</p>
                      <p className="text-xs text-gray-500 dark:text-gray-400">{entry.job_count} jobs · {money(entry.revenue)} revenue</p>
                    </div>
                    <p className={`text-sm font-black ${entryNetProfit(entry) >= 0 ? 'text-green-700 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                      {money(entryNetProfit(entry))}
                    </p>
                  </button>
                ))}
                {data.entries.length === 0 && (
                  <p className="py-6 text-center text-sm text-gray-400">No entries yet</p>
                )}
              </div>
            </section>

            <div className="rounded-xl bg-gray-100 px-4 py-3 text-xs leading-relaxed text-gray-500 dark:bg-gray-800 dark:text-gray-400">
              Net profit here is a practical workshop estimate: revenue minus parts, petty/other daily costs and the allocated share of recurring overheads. It is not your formal accounting profit or tax figure.
            </div>
          </>
        )}
      </main>
    </div>
  )
}
