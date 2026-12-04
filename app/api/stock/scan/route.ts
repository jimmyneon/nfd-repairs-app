import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { requireStaffUser } from '@/lib/api-auth'
import { adjustStockQuantity, logStockScan } from '@/lib/stock'

export const dynamic = 'force-dynamic'

/**
 * POST /api/stock/scan
 *
 * Background sync target for the stock page's offline-first scan queue —
 * the page has already updated its own count, this just records it.
 *
 *   { item_id?, barcode?, delta?, action?: 'in'|'out' }
 *
 * item_id (or a known barcode) identifies the item; delta defaults to +1 for
 * 'in' / −1 for 'out'. Quantity never goes below 0. Returns the new quantity.
 * An unknown barcode with no item_id returns { known: false }.
 */
export async function POST(request: NextRequest) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse

  const body = await request.json().catch(() => null)
  const barcode = String(body?.barcode || '').trim() || null
  const action = body?.action === 'out' ? 'out' : 'in'
  const rawDelta = Number(body?.delta)
  const delta = Number.isFinite(rawDelta) && rawDelta !== 0
    ? Math.max(-50, Math.min(50, Math.round(rawDelta)))
    : action === 'out' ? -1 : 1
  let itemId = String(body?.item_id || '').trim() || null

  if (!itemId && !barcode) {
    return NextResponse.json({ error: 'item_id or barcode is required' }, { status: 400 })
  }

  try {
    const supabase = createServiceClient()

    if (!itemId) {
      const { data: match } = await supabase
        .from('stock_barcodes')
        .select('item_id')
        .eq('barcode', barcode)
        .maybeSingle()
      if (!match) {
        await logStockScan(supabase, { barcode, delta: 0, action: 'in' })
        return NextResponse.json({ known: false, barcode })
      }
      itemId = match.item_id as string
    }

    const result = await adjustStockQuantity(
      supabase, itemId, delta, delta < 0 ? 'out' : 'in', barcode
    )
    if ('error' in result) {
      return NextResponse.json({ error: result.error }, { status: 404 })
    }
    return NextResponse.json({ known: true, item_id: itemId, quantity: result.quantity })
  } catch (error: any) {
    console.error('[stock] scan failed:', error)
    return NextResponse.json({ error: 'Scan failed' }, { status: 500 })
  }
}
