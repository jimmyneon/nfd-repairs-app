import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { requireStaffUser } from '@/lib/api-auth'
import { isCheckSubmission } from '@/lib/stock-check'

export const dynamic = 'force-dynamic'

/** Reconcile physical counts and stamp the audit log in one transaction.
 * The client retains the same check ID until the server acknowledges it. */
export async function POST(request: NextRequest) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse

  const body = await request.json().catch(() => null)
  if (!isCheckSubmission(body)) {
    return NextResponse.json({ error: 'Invalid stock check' }, { status: 400 })
  }
  try {
    const supabase = createServiceClient()
    const parameters = { p_check_id: body.check_id, p_counts: body.counts, p_full: body.full }
    const { data, error } = body.category
      ? await supabase.rpc('reconcile_stock_category', { ...parameters, p_category: body.category })
      : await supabase.rpc('reconcile_stock_check', parameters)
    if (error) throw error
    if (data?.busy) return NextResponse.json({ error: 'Stock is being updated. Retry in a moment.' }, { status: 503 })
    if (data?.conflict) {
      return NextResponse.json({ error: 'Stock changed during this check. Review and recount the affected items.', conflicts: data.conflicts }, { status: 409 })
    }
    if (!data?.checked_at) throw new Error('Stock check did not return a receipt')
    return NextResponse.json(data)
  } catch (error) {
    console.error('[stock] reconcile failed:', error)
    return NextResponse.json({ error: 'Could not confirm stock check. Your count is retained; retry to confirm.' }, { status: 500 })
  }
}
