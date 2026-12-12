import { NextRequest, NextResponse } from 'next/server'
import { requireStaffUser } from '@/lib/api-auth'
import { createServiceClient } from '@/lib/resilience'
import {
  PROFITABILITY_TRACKING_START,
  ProfitabilitySettings,
  dailyOverhead,
  dateOffsetKey,
  isTradingDate,
  londonDateKey,
  missingProfitabilityFields,
  roundMoney,
  toMoneyNumber,
} from '@/lib/profitability'
import {
  loadProfitabilityStorage,
  loadProfitabilityTradingWeekdays,
  saveProfitabilityEntry,
  saveProfitabilitySettings,
} from '@/lib/profitability-storage'

export const dynamic = 'force-dynamic'

function cleanMoney(value: unknown): number | null {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1000000) return null
  return Math.round(parsed * 100) / 100
}

function cleanJobCount(value: unknown): number | null {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 10000) return null
  return parsed
}

function cleanPercent(value: unknown): number | null {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) return null
  return Math.round(parsed * 100) / 100
}

function getLondonHour(): number {
  return Number(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    hour: '2-digit',
    hour12: false,
  }).format(new Date()))
}

function missingTradingDates(
  entries: Array<{ entry_date: string }>,
  today: string,
  tradingWeekdays: Set<number>
) {
  const present = new Set(entries.map(entry => entry.entry_date))
  const result: string[] = []

  for (let offset = 0; offset >= -20 && result.length < 8; offset--) {
    const key = dateOffsetKey(today, offset)
    if (key < PROFITABILITY_TRACKING_START) break
    if (!isTradingDate(key, tradingWeekdays)) continue
    if (!present.has(key)) result.push(key)
  }

  return result
}

function errorMessage(error: any): string {
  return String(error?.message || error?.details || error?.hint || error?.code || error || 'Unknown error')
}

// Suggest a day's revenue/job count from jobs that reached a final status
// that day (same effective-date logic as the job analytics route).
async function suggestFromJobs(supabase: any, dateKey: string) {
  // Every effective-date component is <= updated_at, so jobs untouched
  // before the day started can never land on this date.
  const scanFrom = new Date(`${dateOffsetKey(dateKey, -1)}T00:00:00.000Z`)

  const rows: any[] = []
  let from = 0
  while (true) {
    const { data, error } = await supabase
      .from('jobs')
      .select('job_ref,status,type,price_total,device_make,device_model,issue,collected_at,closed_at,status_changed_at,updated_at')
      .in('status', ['COLLECTED', 'COMPLETED'])
      .gte('updated_at', scanFrom.toISOString())
      .order('created_at', { ascending: true })
      .range(from, from + 999)
    if (error) throw error
    const batch = data || []
    rows.push(...batch)
    if (batch.length < 1000) break
    from += 1000
  }

  const matched = rows.filter(job =>
    (job.type || 'repair') === 'repair' &&
    londonDateKey(new Date(job.closed_at || job.collected_at || job.status_changed_at || job.updated_at)) === dateKey
  )

  return {
    date: dateKey,
    revenue: roundMoney(matched.reduce((sum, job) => sum + toMoneyNumber(job.price_total), 0)),
    job_count: matched.length,
    job_refs: matched.map(job => String(job.job_ref)),
    jobs: matched.map(job => ({
      job_ref: String(job.job_ref),
      device: [job.device_make, job.device_model].filter(Boolean).join(' ').trim() || null,
      repair: job.issue || null,
      price: roundMoney(toMoneyNumber(job.price_total)),
    })),
  }
}

export async function GET(request: NextRequest) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse

  try {
    const supabase = createServiceClient()
    const rawDays = Number(request.nextUrl.searchParams.get('days') || 120)
    const days = Number.isFinite(rawDays) ? Math.min(Math.max(Math.round(rawDays), 14), 400) : 120
    const today = londonDateKey()

    const suggestDate = request.nextUrl.searchParams.get('suggest')
    if (suggestDate) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(suggestDate) || suggestDate < PROFITABILITY_TRACKING_START || suggestDate > today) {
        return NextResponse.json({ error: 'Invalid suggest date' }, { status: 400 })
      }
      return NextResponse.json({ success: true, suggestion: await suggestFromJobs(supabase, suggestDate) })
    }

    const from = dateOffsetKey(today, -(days - 1))

    const [{ entries, settings, storage }, tradingWeekdays] = await Promise.all([
      loadProfitabilityStorage(supabase, from, today),
      loadProfitabilityTradingWeekdays(supabase),
    ])
    const suggestion = await suggestFromJobs(supabase, today)

    const missingDates = missingTradingDates(entries, today, tradingWeekdays)
    const previousMissing = missingDates.filter(date => date < today)
    const todayMissing = missingDates.includes(today)

    return NextResponse.json({
      success: true,
      today,
      entries,
      settings,
      storage,
      suggestion,
      overhead: {
        monthly: settings.rent_monthly + settings.internet_monthly + settings.water_monthly + settings.electricity_monthly,
        daily: dailyOverhead(settings, today, tradingWeekdays),
        trading_days_per_week: tradingWeekdays.size,
        trading_weekdays: [...tradingWeekdays].sort((a, b) => a - b),
      },
      reminder: {
        show: previousMissing.length > 0 || (todayMissing && getLondonHour() >= 16),
        missing_dates: missingDates,
        previous_missing: previousMissing.length,
        today_missing: todayMissing,
      },
    })
  } catch (error: any) {
    console.error('Profitability GET error:', error)
    return NextResponse.json({
      error: 'Failed to load profitability data',
      details: errorMessage(error),
    }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse

  try {
    const body = await request.json()
    const supabase = createServiceClient()

    if (body.action === 'save_settings') {
      const rent = cleanMoney(body.rent_monthly)
      const internet = cleanMoney(body.internet_monthly)
      const water = cleanMoney(body.water_monthly)
      const electricity = cleanMoney(body.electricity_monthly)
      const sumupFeePercent = cleanPercent(body.sumup_fee_percent)
      const cashAdvancePercent = cleanPercent(body.cash_advance_percent)

      if ([rent, internet, water, electricity].some(value => value === null)) {
        return NextResponse.json({ error: 'Enter valid monthly costs' }, { status: 400 })
      }
      if (sumupFeePercent === null || cashAdvancePercent === null) {
        return NextResponse.json({ error: 'Enter valid SumUp percentages' }, { status: 400 })
      }

      const settings = {
        rent_monthly: rent!,
        internet_monthly: internet!,
        water_monthly: water!,
        electricity_monthly: electricity!,
        sumup_fee_percent: sumupFeePercent,
        cash_advance_percent: cashAdvancePercent,
      }

      const [storage, tradingWeekdays] = await Promise.all([
        saveProfitabilitySettings(supabase, settings),
        loadProfitabilityTradingWeekdays(supabase),
      ])

      return NextResponse.json({
        success: true,
        settings,
        storage,
        overhead: {
          monthly: rent! + internet! + water! + electricity!,
          daily: dailyOverhead(settings as ProfitabilitySettings, londonDateKey(), tradingWeekdays),
          trading_days_per_week: tradingWeekdays.size,
          trading_weekdays: [...tradingWeekdays].sort((a, b) => a - b),
        },
      })
    }

    const entryDate = String(body.entry_date || '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entryDate) || entryDate < PROFITABILITY_TRACKING_START) {
      return NextResponse.json({ error: 'Invalid entry date' }, { status: 400 })
    }

    const missingFields = missingProfitabilityFields(body)
    if (missingFields.length > 0) {
      return NextResponse.json({
        error: 'Fill in all four daily figures — enter 0 where none applies.',
        missing_fields: missingFields,
      }, { status: 400 })
    }

    const revenue = cleanMoney(body.revenue)
    const partsCost = cleanMoney(body.parts_cost)
    const pettyCashCost = cleanMoney(body.petty_cash_cost)
    const jobCount = cleanJobCount(body.job_count)
    const sumupTakings = cleanMoney(body.sumup_takings ?? 0)

    if (revenue === null || partsCost === null || pettyCashCost === null || jobCount === null || sumupTakings === null) {
      return NextResponse.json({ error: 'Enter valid non-negative figures' }, { status: 400 })
    }
    if (sumupTakings > revenue) {
      return NextResponse.json({ error: 'SumUp takings cannot be higher than total revenue' }, { status: 400 })
    }

    const today = londonDateKey()
    const [{ settings }, tradingWeekdays] = await Promise.all([
      loadProfitabilityStorage(supabase, dateOffsetKey(today, -1), today),
      loadProfitabilityTradingWeekdays(supabase),
    ])
    const entry = {
      entry_date: entryDate,
      revenue,
      parts_cost: partsCost,
      petty_cash_cost: pettyCashCost,
      job_count: jobCount,
      daily_overhead: dailyOverhead(settings, entryDate, tradingWeekdays),
      sumup_takings: sumupTakings,
      sumup_fee_percent: settings.sumup_fee_percent,
      cash_advance_percent: settings.cash_advance_percent,
    }

    const storage = await saveProfitabilityEntry(supabase, entry)

    // Keep the action-required reminder active until every outstanding
    // trading day has been completed, rather than clearing it after the
    // first saved day.
    const { entries: latestEntries } = await loadProfitabilityStorage(
      supabase,
      dateOffsetKey(today, -20),
      today
    )
    const stillMissing = missingTradingDates(latestEntries, today, tradingWeekdays)

    if (stillMissing.length === 0) {
      await supabase
        .from('notifications')
        .update({ is_read: true })
        .eq('title', 'Profitability entry due')
        .eq('is_read', false)
    }

    return NextResponse.json({
      success: true,
      storage,
      entry: {
        id: entryDate,
        ...entry,
      },
    })
  } catch (error: any) {
    console.error('Profitability POST error:', error)
    return NextResponse.json({
      error: 'Failed to save profitability data',
      details: errorMessage(error),
    }, { status: 500 })
  }
}
