import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { requireStaffUser } from '@/lib/api-auth'
import { logStockScan } from '@/lib/stock'

export const dynamic = 'force-dynamic'

/**
 * POST /api/stock/[id]/merge  { into }
 *
 * Fold a duplicate item into the right one — typically created when a
 * misread barcode didn't match. Moves all barcodes and the quantity onto
 * `into`, then deletes this item.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse

  const body = await request.json().catch(() => null)
  const into = String(body?.into || '').trim()
  if (!into || into === params.id) {
    return NextResponse.json({ error: 'Pick a different item to merge into' }, { status: 400 })
  }

  try {
    const supabase = createServiceClient()
    const [{ data: source }, { data: target }] = await Promise.all([
      supabase.from('stock_items').select('*').eq('id', params.id).maybeSingle(),
      supabase.from('stock_items').select('*').eq('id', into).maybeSingle(),
    ])
    if (!source || !target) {
      return NextResponse.json({ error: 'Item not found' }, { status: 404 })
    }

    const { error: bcErr } = await supabase
      .from('stock_barcodes')
      .update({ item_id: into })
      .eq('item_id', params.id)
    if (bcErr) throw bcErr

    const quantity = (target.quantity || 0) + (source.quantity || 0)
    const { error: qtyErr } = await supabase
      .from('stock_items')
      .update({ quantity, updated_at: new Date().toISOString() })
      .eq('id', into)
    if (qtyErr) throw qtyErr

    if (source.quantity) {
      await logStockScan(supabase, { itemId: into, delta: source.quantity, action: 'adjust' })
    }
    await supabase.from('stock_items').delete().eq('id', params.id)

    return NextResponse.json({ merged: true, into, quantity })
  } catch (error: any) {
    console.error('[stock] merge failed:', error)
    return NextResponse.json({ error: 'Could not merge items' }, { status: 500 })
  }
}
