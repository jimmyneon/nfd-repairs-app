import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { requireStaffUser } from '@/lib/api-auth'
import { logStockScan } from '@/lib/stock'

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
  const delta = body?.delta === undefined ? (action === 'out' ? -1 : 1) : Number(body.delta)
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta)>50) {
    return NextResponse.json({ error: 'Invalid stock movement' }, { status: 400 })
  }
  if (body?.operation_id !== undefined && (typeof body.operation_id !== 'string' || !/^[\w-]{1,100}$/.test(body.operation_id))) {
    return NextResponse.json({ error: 'Invalid scan operation ID' }, { status: 400 })
  }
  const operationId = body?.operation_id ?? crypto.randomUUID()
  let itemId = String(body?.item_id || '').trim() || null

  if (itemId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(itemId)) {
    return NextResponse.json({ error: 'Invalid stock item ID' }, { status: 400 })
  }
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

    const { data: result, error } = await supabase.rpc('apply_stock_scan', {
      p_operation_id: operationId, p_item_id: itemId, p_delta: delta, p_barcode: barcode,
    })
    if (error) throw error
    if (result?.error) return NextResponse.json({ error: result.error }, { status: 409 })
    const { data: item, error: itemError } = await supabase.from('stock_items').select('*').eq('id', itemId).single()
    if (itemError) throw itemError
    return NextResponse.json({ known: true, item_id: itemId, quantity: item.quantity, item })
  } catch (error: any) {
    console.error('[stock] scan failed:', error)
    return NextResponse.json({ error: 'Scan failed' }, { status: 500 })
  }
}
