import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { requireStaffUser } from '@/lib/api-auth'
import { logStockScan, STOCK_CATEGORIES } from '@/lib/stock'

export const dynamic = 'force-dynamic'

/**
 * PATCH /api/stock/[id]
 *
 * Update an item's details, adjust its quantity, or add/remove barcodes.
 *   { name?, category?, device_make?, device_model?, quantity?, notes?,
 *     reorder_level?, add_barcode?, remove_barcode? }
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse

  const body = await request.json().catch(() => null)
  if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })

  try {
    const supabase = createServiceClient()
    const update: Record<string, any> = { updated_at: new Date().toISOString() }

    // Adding an alias must never silently steal a barcode from another part.
    // An attach-only request does not change the quantity observation version.
    if (body.add_barcode) {
      const barcode = String(body.add_barcode).trim()
      if (!barcode) return NextResponse.json({ error: 'Barcode cannot be blank' }, { status: 400 })
      const { error: bcErr } = await supabase.from('stock_barcodes')
        .upsert({ barcode, item_id: params.id }, { onConflict: 'barcode', ignoreDuplicates: true })
      if (bcErr) return NextResponse.json({ error: 'Barcode could not be saved: ' + bcErr.message }, { status: 409 })
      const { data: owner, error: ownerError } = await supabase.from('stock_barcodes').select('item_id').eq('barcode', barcode).single()
      if (ownerError || owner?.item_id !== params.id) {
        return NextResponse.json({ error: 'Barcode already belongs to another item' }, { status: 409 })
      }
      if (Object.keys(body).every(k => k === 'add_barcode')) {
        const { data: item, error: itemError } = await supabase.from('stock_items').select('*').eq('id', params.id).single()
        const { data: barcodes, error: barcodesError } = await supabase.from('stock_barcodes').select('barcode').eq('item_id', params.id)
        if (itemError || barcodesError || !item) throw new Error('Could not reload item')
        return NextResponse.json({ item: { ...item, barcodes: (barcodes || []).map((b: any) => b.barcode) } })
      }
    }

    if (body.name !== undefined) {
      const name = String(body.name || '').trim()
      if (!name) return NextResponse.json({ error: 'Name cannot be blank' }, { status: 400 })
      update.name = name
    }
    if (body.category !== undefined && STOCK_CATEGORIES.includes(body.category)) {
      update.category = body.category
    }
    if (body.device_make !== undefined) update.device_make = String(body.device_make || '').trim() || null
    if (body.device_model !== undefined) update.device_model = String(body.device_model || '').trim() || null
    if (body.notes !== undefined) update.notes = String(body.notes || '').trim() || null
    if (body.reorder_level !== undefined) {
      const level = Math.max(0, Math.round(Number(body.reorder_level)))
      if (!Number.isFinite(level)) {
        return NextResponse.json({ error: 'Invalid reorder level' }, { status: 400 })
      }
      update.reorder_level = level
    }
    if (body.on_order !== undefined) update.on_order = Boolean(body.on_order)
    if (body.order_on_demand !== undefined) update.order_on_demand = Boolean(body.order_on_demand)
    if (body.order_needed !== undefined) update.order_needed = Boolean(body.order_needed)

    let delta: number | null = null
    if (body.quantity !== undefined) {
      const next = Math.max(0, Math.round(Number(body.quantity)))
      if (!Number.isFinite(next)) {
        return NextResponse.json({ error: 'Invalid quantity' }, { status: 400 })
      }
      const { data: current } = await supabase
        .from('stock_items')
        .select('quantity')
        .eq('id', params.id)
        .single()
      delta = next - (current?.quantity || 0)
      update.quantity = next
    }

    let { data: item, error } = await supabase
      .from('stock_items')
      .update(update)
      .eq('id', params.id)
      .select()
      .single()

    // Older databases missing these columns still save the rest.
    if (error && /reorder_level|on_order|order_needed/i.test(error.message)) {
      delete update.reorder_level
      delete update.on_order
      delete update.order_on_demand
      delete update.order_needed
      const retry = await supabase.from('stock_items').update(update).eq('id', params.id).select().single()
      item = retry.data
      error = retry.error
    }

    if (error || !item) {
      return NextResponse.json({ error: error?.message || 'Item not found' }, { status: 404 })
    }

    if (delta && delta !== 0) {
      await logStockScan(supabase, { itemId: params.id, delta, action: 'adjust' })
    }

    if (body.remove_barcode) {
      await supabase
        .from('stock_barcodes')
        .delete()
        .eq('barcode', String(body.remove_barcode).trim())
        .eq('item_id', params.id)
    }

    const { data: barcodes } = await supabase
      .from('stock_barcodes')
      .select('barcode')
      .eq('item_id', params.id)

    return NextResponse.json({ item: { ...item, barcodes: (barcodes || []).map((b: any) => b.barcode) } })
  } catch (error: any) {
    console.error('[stock] update failed:', error)
    return NextResponse.json({ error: 'Could not update item' }, { status: 500 })
  }
}

/**
 * DELETE /api/stock/[id] — remove the item; its barcodes cascade.
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse

  try {
    const supabase = createServiceClient()
    const { error } = await supabase
      .from('stock_items')
      .delete()
      .eq('id', params.id)

    if (error) {
      return NextResponse.json({ error: 'Could not delete item' }, { status: 500 })
    }
    return NextResponse.json({ deleted: true })
  } catch (error: any) {
    console.error('[stock] delete failed:', error)
    return NextResponse.json({ error: 'Could not delete item' }, { status: 500 })
  }
}
