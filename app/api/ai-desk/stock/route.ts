import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { requireStaffOrCron, corsHeaders } from '@/lib/api-auth'
import { fetchStockItems } from '@/lib/stock'

export const dynamic = 'force-dynamic'

export async function OPTIONS(request: NextRequest) {
  return new NextResponse(null, { status: 200, headers: corsHeaders(request) })
}

/**
 * GET /api/ai-desk/stock?q=<text>&barcode=<code>
 *
 * Stock lookup for the AI assistant. Given a free-text query like
 * "iphone 11 screen" it returns matching items with an explicit in_stock
 * flag so the caller can answer confidently — quantity 0 means NOT in
 * stock, never guess.
 *
 * Every query token must match the item (AND match), so a query that only
 * partially fits returns no match rather than a wrong "we have it".
 *
 * Response: { matches: [{ id, name, category, device_make, device_model,
 *                         quantity, in_stock }] }
 */
export async function GET(request: NextRequest) {
  const authResponse = await requireStaffOrCron(request)
  if (authResponse) return authResponse

  const headers = corsHeaders(request)

  try {
    const supabase = createServiceClient()

    const barcode = request.nextUrl.searchParams.get('barcode')?.trim()
    if (barcode) {
      const { data: match } = await supabase
        .from('stock_barcodes')
        .select('item_id')
        .eq('barcode', barcode)
        .maybeSingle()

      if (!match) {
        return NextResponse.json({ matches: [] }, { headers })
      }
      const { data: item } = await supabase
        .from('stock_items')
        .select('id, name, category, device_make, device_model, quantity')
        .eq('id', match.item_id)
        .single()
      return NextResponse.json({
        matches: item ? [{ ...item, in_stock: item.quantity > 0 }] : [],
      }, { headers })
    }

    const q = request.nextUrl.searchParams.get('q')?.trim()
    if (!q) {
      return NextResponse.json({ error: 'Provide q or barcode' }, { status: 400, headers })
    }

    const matches = await fetchStockItems(supabase, { q })
    return NextResponse.json(
      {
        query: q,
        matches: matches.slice(0, 10).map(i => ({
          id: i.id,
          name: i.name,
          category: i.category,
          device_make: i.device_make,
          device_model: i.device_model,
          quantity: i.quantity,
          in_stock: i.quantity > 0,
        })),
      },
      { headers }
    )
  } catch (error: any) {
    console.error('[ai-desk/stock] lookup failed:', error)
    return NextResponse.json({ error: 'Stock lookup failed' }, { status: 500, headers })
  }
}
