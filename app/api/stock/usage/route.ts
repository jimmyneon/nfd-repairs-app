import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { requireStaffUser } from '@/lib/api-auth'
import { jobPartCandidates, jobScreenGrade, itemGrade, partsForJob } from '@/lib/stock-jobs'

export const dynamic = 'force-dynamic'

const WINDOW_DAYS = 56 // 8 weeks of history

/**
 * GET /api/stock/usage
 *
 * How often each stock item is actually used, from two sources:
 *   - stock_scans 'out' movements (barcode scans + job deductions)
 *   - completed jobs over the last 8 weeks, matched part-for-part
 * The larger of the two is the demand rate — the scans feed already
 * includes job deductions, so summing would double-count.
 *
 * Suggested minimum ≈ 2 days of demand (next-day supplier delivery):
 * parts used every other day or more keep a small buffer; the rest stay
 * at "order when it runs out".
 *
 * Response: { usage: { [itemId]: { per_week, suggested } } }
 */
export async function GET(request: NextRequest) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse

  try {
    const supabase = createServiceClient()
    const since = new Date(Date.now() - WINDOW_DAYS * 864e5).toISOString()

    const { data: items, error } = await supabase
      .from('stock_items')
      .select('id, name, category, device_make, device_model, quantity, reorder_level')

    if (error) {
      return NextResponse.json({ error: 'Could not load stock' }, { status: 500 })
    }
    const rows = items || []

    const perItem = new Map<string, number>()

    // Direct scans-out over the window (includes job-driven deductions).
    const { data: scans } = await supabase
      .from('stock_scans')
      .select('item_id, delta')
      .eq('action', 'out')
      .gte('created_at', since)

    const scanRate = new Map<string, number>()
    for (const s of scans || []) {
      if (!s.item_id) continue
      scanRate.set(s.item_id, (scanRate.get(s.item_id) ?? 0) + Math.max(0, -(s.delta || 0)))
    }

    // Completed repairs over the window → parts each job needed. A model
    // with both screen grades stocked splits the count across them.
    const { data: jobs } = await supabase
      .from('jobs')
      .select('device_make, device_model, issue, additional_issues, repair_outcome, status')
      .in('status', ['READY_TO_COLLECT', 'COLLECTED'])
      .gte('updated_at', since)
      .or('repair_outcome.is.null,repair_outcome.neq.unrepaired')

    const jobCounts = new Map<string, number>()
    for (const job of jobs || []) {
      for (const part of partsForJob(job)) {
        let candidates = jobPartCandidates(rows as any[], part)
        if (part.category === 'screen') {
          const grade = jobScreenGrade(job, null)
          if (grade) {
            const graded = candidates.filter(i => itemGrade(i) === grade)
            if (graded.length > 0) candidates = graded
          }
        }
        if (candidates.length === 0) continue
        const share = 1 / candidates.length
        for (const c of candidates) {
          jobCounts.set(c.id, (jobCounts.get(c.id) ?? 0) + share)
        }
      }
    }

    const weeks = WINDOW_DAYS / 7
    const usage: Record<string, { per_week: number; suggested: number }> = {}
    for (const item of rows) {
      const perWeek = Math.max(
        (scanRate.get(item.id) ?? 0) / weeks,
        (jobCounts.get(item.id) ?? 0) / weeks
      )
      if (perWeek <= 0) continue
      usage[item.id] = {
        per_week: Math.round(perWeek * 10) / 10,
        // ~2 days of demand, rounded — buffers only for parts that move.
        suggested: Math.round(perWeek * 2 / 7),
      }
    }

    return NextResponse.json({ usage, window_days: WINDOW_DAYS })
  } catch (error: any) {
    console.error('[stock] usage failed:', error)
    return NextResponse.json({ error: 'Could not calculate usage' }, { status: 500 })
  }
}
