import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { requireStaffUser } from '@/lib/api-auth'
import { adjustStockQuantity, logStockScan } from '@/lib/stock'

export const dynamic = 'force-dynamic'

/**
 * POST /api/stock/scan
 *
 * Called every time staff scan a barcode on the stock page.
 *
 *   { barcode, action: 'in'|'out' }
 *
 * Known barcode → quantity += 1 (or −1 for 'out'), movement is logged, and
 * the item is returned so the UI can toast "iPhone 11 Screen → 4".
 * Unknown barcode → { known: false } and the page prompts for a name —
 * creating via POST /api/stock registers the barcode against the new item.
 */
export async function POST(request: NextRequest) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse

  const body = await request.json().catch(() => null)
  const barcode = String(body?.barcode || '').trim()
  const action = body?.action === 'out' ? 'out' : 'in'
  if (!barcode) {
    return NextResponse.json({ error: 'Barcode is required' }, { status: 400 })
  }

  try {
    const supabase = createServiceClient()

    const { data: match } = await supabase
      .from('stock_barcodes')
      .select('barcode, item_id')
      .eq('barcode', barcode)
      .maybeSingle()

    if (!match) {
      // Log the unknown scan anyway — shows up in the audit trail if the
      // same mystery code keeps appearing.
      await logStockScan(supabase, { barcode, delta: 0, action: 'in' })
      return NextResponse.json({ known: false, barcode })
    }

    const delta = action === 'out' ? -1 : 1
    const result = await adjustStockQuantity(supabase, match.item_id, delta, action, barcode)
    if ('error' in result) {
      return NextResponse.json({ error: result.error }, { status: 404 })
    }

    const { data: item } = await supabase
      .from('stock_items')
      .select('*')
      .eq('id', match.item_id)
      .single()

    const { data: barcodes } = await supabase
      .from('stock_barcodes')
      .select('barcode')
      .eq('item_id', match.item_id)

    return NextResponse.json({
      known: true,
      action,
      item: { ...item, barcodes: (barcodes || []).map((b: any) => b.barcode) },
    })
  } catch (error: any) {
    console.error('[stock] scan failed:', error)
    return NextResponse.json({ error: 'Scan failed' }, { status: 500 })
  }
}
