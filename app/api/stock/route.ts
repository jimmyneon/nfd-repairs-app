import { screenHolds, londonDay } from '@/lib/screen-availability'
import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { requireStaffUser } from '@/lib/api-auth'
import { fetchStockItems, logStockScan, STOCK_CATEGORIES } from '@/lib/stock'

export const dynamic = 'force-dynamic'

/**
 * GET /api/stock?q=&category=
 * List stock items with their barcodes. Staff only.
 */
export async function GET(request: NextRequest) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse

  try {
    const supabase = createServiceClient()
    const items = await fetchStockItems(supabase, {
      q: request.nextUrl.searchParams.get('q') || undefined,
      category: request.nextUrl.searchParams.get('category') || undefined,
    })
    const { data: lastCheck } = await supabase
      .from('stock_scans')
      .select('created_at')
      .eq('action', 'check')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    const categoryChecks = await Promise.all(STOCK_CATEGORIES.map(async category => {
      const { data } = await supabase.from('stock_scans').select('created_at').eq('action','check_category')
        .eq('check_category',category).order('created_at',{ascending:false}).limit(1).maybeSingle()
      const previous = lastCheck?.created_at
      const checked = data?.created_at
      return [category, checked && (!previous || checked > previous) ? checked : previous ?? null] as const
    }))
    const lastCategoryChecks = Object.fromEntries(categoryChecks)
    const { data: scans } = await supabase
      .from('stock_scans')
      .select('created_at, delta, action, barcode, check_category, stock_items(name)')
      .order('created_at', { ascending: false })
      .limit(12)
    const recent = (scans || []).map((s: any) => ({
      at: s.created_at,
      delta: s.delta,
      action: s.action,
      category: s.check_category ?? null,
      scanned: Boolean(s.barcode),
      item: s.stock_items?.name || null,
    }))
    const [held, setting] = await Promise.all([
      screenHolds(supabase).catch(() => null),
      supabase.from('admin_settings').select('value').eq('key', 'same_day_screens').maybeSingle(),
    ])
    return NextResponse.json({ items, held, sameDay: setting.data?.value === londonDay(), last_check_at: lastCheck?.created_at ?? null, last_category_checks: lastCategoryChecks, recent })
  } catch (error: any) {
    console.error('[stock] list failed:', error)
    return NextResponse.json({ error: 'Could not load stock' }, { status: 500 })
  }
}

/**
 * POST /api/stock
 * Create a stock item. Barcodes may be one string or an array — items often
 * carry several scannable codes. Initial quantity defaults to 1 (the unit
 * that was just scanned in) unless specified.
 *
 * Body: { name, category?, device_make?, device_model?, quantity?,
 *         barcode?|barcodes?, notes? }
 */
export async function POST(request: NextRequest) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse

  const body = await request.json().catch(() => null)
  if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })

  const name = String(body.name || '').trim()
  if (!name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })

  const category = STOCK_CATEGORIES.includes(body.category) ? body.category : 'other'
  const quantity = Math.max(0, Number.isFinite(Number(body.quantity)) ? Math.round(Number(body.quantity)) : 1)
  const barcodeList = Array.isArray(body.barcodes)
    ? body.barcodes
    : body.barcode ? [body.barcode] : []
  const barcodes: string[] = [...new Set<string>(barcodeList.map((b: any) => String(b).trim()).filter(Boolean))]

  // The stock page creates items offline-first with its own UUID and
  // retries until it lands — the same id must never create a duplicate.
  const clientId = typeof body.id === 'string' && /^[0-9a-f-]{36}$/i.test(body.id) ? body.id : undefined
  const reorderLevel = Number.isFinite(Number(body.reorder_level))
    ? Math.max(0, Math.round(Number(body.reorder_level)))
    : null

  try {
    const supabase = createServiceClient()

    if (clientId) {
      const { data: existingItem } = await supabase
        .from('stock_items')
        .select('*')
        .eq('id', clientId)
        .maybeSingle()
      if (existingItem) {
        // A previous create may have committed before its barcode links.
        // Replaying the same UUID must finish those links without moving an
        // alias owned by another item or adjusting quantity a second time.
        if (barcodes.length) {
          const { error: aliasError } = await supabase.from('stock_barcodes').upsert(
            barcodes.map(barcode => ({ barcode, item_id: clientId })),
            { onConflict: 'barcode', ignoreDuplicates: true }
          )
          if (aliasError) throw aliasError
        }
        const { data: bcs, error: bcError } = await supabase.from('stock_barcodes').select('barcode').eq('item_id', clientId)
        if (bcError) throw bcError
        const linked = (bcs || []).map((b: any) => b.barcode)
        const conflicts = barcodes.filter(b => !linked.includes(b))
        return NextResponse.json({ item: { ...existingItem, barcodes: linked }, duplicate: true,
          ...(conflicts.length ? { warning: 'Barcode(s) already on another item: ' + conflicts.join(', ') } : {}) })
      }
    }

    const insert: Record<string, any> = {
      ...(clientId ? { id: clientId } : {}),
      name,
      category,
      device_make: String(body.device_make || '').trim() || null,
      device_model: String(body.device_model || '').trim() || null,
      quantity,
      notes: String(body.notes || '').trim() || null,
    }
    if (reorderLevel !== null) insert.reorder_level = reorderLevel
    if (body.order_on_demand !== undefined) insert.order_on_demand = Boolean(body.order_on_demand)

    let { data: item, error } = await supabase
      .from('stock_items')
      .insert(insert)
      .select()
      .single()

    // Older databases without the reorder_level column still save the item.
    if (error && /reorder_level|order_on_demand/i.test(error.message)) {
      delete insert.reorder_level
      delete insert.order_on_demand
      const retry = await supabase.from('stock_items').insert(insert).select().single()
      item = retry.data
      error = retry.error
    }

    if (error || !item) {
      return NextResponse.json({ error: error?.message || 'Could not create item' }, { status: 500 })
    }

    // Barcode conflicts: a code already claimed by another item should not
    // silently move — report it so staff can fix the record deliberately.
    if (barcodes.length > 0) {
      const { error: aliasError } = await supabase.from('stock_barcodes').upsert(
        barcodes.map(barcode => ({ barcode, item_id: item.id })),
        { onConflict: 'barcode', ignoreDuplicates: true }
      )
      if (aliasError) throw aliasError
      const { data: linked, error: linkedError } = await supabase.from('stock_barcodes')
        .select('barcode').eq('item_id', item.id)
      if (linkedError) throw linkedError
      const fresh = (linked || []).map((b: any) => b.barcode)
      const claimed = barcodes.filter(b => !fresh.includes(b))

      await logStockScan(supabase, { barcode: barcodes[0], itemId: item.id, delta: quantity, action: 'create' })

      return NextResponse.json({
        item: { ...item, barcodes: fresh },
        ...(claimed.length > 0 ? { warning: `Barcode(s) already on another item: ${claimed.join(', ')}` } : {}),
      }, { status: 201 })
    }

    await logStockScan(supabase, { itemId: item.id, delta: quantity, action: 'create' })
    return NextResponse.json({ item: { ...item, barcodes: [] } }, { status: 201 })
  } catch (error: any) {
    console.error('[stock] create failed:', error)
    return NextResponse.json({ error: 'Could not create item' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest) {
  const { response } = await requireStaffUser(request)
  if (response) return response
  const body = await request.json().catch(() => null)
  if (typeof body?.sameDay !== 'boolean') return NextResponse.json({}, { status: 400 })
  const { error } = await createServiceClient().from('admin_settings').upsert({
    key: 'same_day_screens', value: body.sameDay ? londonDay() : 'off', updated_at: new Date().toISOString(),
  }, { onConflict: 'key' })
  return NextResponse.json({ ok: !error }, { status: error ? 500 : 200 })
}
