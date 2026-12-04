import type { SupabaseClient } from '@supabase/supabase-js'

export type StockItem = {
  id: string
  name: string
  category: string
  device_make: string | null
  device_model: string | null
  quantity: number
  notes: string | null
  barcodes: string[]
  created_at?: string
  updated_at?: string
}

export const STOCK_CATEGORIES = ['screen', 'battery', 'other'] as const
export type StockCategory = (typeof STOCK_CATEGORIES)[number]

/**
 * Fetch stock items with their barcodes attached.
 * `q` matches against name/device/category via token AND-matching; the stock
 * page filters client-side too, but the AI endpoint relies on this for
 * "is an iPhone 11 screen in stock?" lookups.
 */
export async function fetchStockItems(
  supabase: SupabaseClient,
  opts: { q?: string; category?: string } = {}
): Promise<StockItem[]> {
  const { data: items, error } = await supabase
    .from('stock_items')
    .select('*')
    .order('name')

  if (error) throw error

  const { data: barcodes, error: bcErr } = await supabase
    .from('stock_barcodes')
    .select('barcode, item_id')

  if (bcErr) throw bcErr

  const byItem = new Map<string, string[]>()
  for (const b of barcodes || []) {
    const list = byItem.get(b.item_id) || []
    list.push(b.barcode)
    byItem.set(b.item_id, list)
  }

  let result = (items || []).map((item: any) => ({
    ...item,
    barcodes: byItem.get(item.id) || [],
  })) as StockItem[]

  if (opts.category) {
    result = result.filter(i => i.category === opts.category)
  }
  if (opts.q) {
    result = matchStockItems(result, opts.q)
  }
  return result
}

/**
 * Rank items for a free-text query like "iphone 11 screen".
 * Every query token must appear in the item's haystack
 * (name + device make/model + category) — no partial guesses, so Alex never
 * sees a match that only half-fits.
 */
export function matchStockItems(items: StockItem[], q: string): StockItem[] {
  const tokens = q.toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length > 1)
  if (tokens.length === 0) return []

  const scored = items.map(item => {
    const haystack = `${item.name} ${item.device_make || ''} ${item.device_model || ''} ${item.category}`.toLowerCase()
    const hits = tokens.filter(t => haystack.includes(t))
    return { item, hits: hits.length }
  }).filter(s => s.hits === tokens.length)

  // Prefer in-stock matches, then most specific name
  return scored
    .sort((a, b) => (b.item.quantity > 0 ? 1 : 0) - (a.item.quantity > 0 ? 1 : 0) || a.item.name.length - b.item.name.length)
    .map(s => s.item)
}

/** Record a stock movement in the audit log. Best-effort — never throws. */
export async function logStockScan(
  supabase: SupabaseClient,
  entry: { barcode?: string | null; itemId?: string | null; delta: number; action: 'in' | 'out' | 'adjust' | 'create' }
) {
  try {
    await supabase.from('stock_scans').insert({
      barcode: entry.barcode ?? null,
      item_id: entry.itemId ?? null,
      delta: entry.delta,
      action: entry.action,
    })
  } catch (e) {
    console.error('[stock] scan log failed:', e)
  }
}

/** Change an item's quantity (never below 0) and log the movement. */
export async function adjustStockQuantity(
  supabase: SupabaseClient,
  itemId: string,
  delta: number,
  action: 'in' | 'out' | 'adjust',
  barcode?: string | null
): Promise<{ quantity: number } | { error: string }> {
  const { data: item, error } = await supabase
    .from('stock_items')
    .select('id, quantity')
    .eq('id', itemId)
    .single()

  if (error || !item) return { error: 'Item not found' }

  const quantity = Math.max(0, (item.quantity || 0) + delta)
  const { error: updateErr } = await supabase
    .from('stock_items')
    .update({ quantity, updated_at: new Date().toISOString() })
    .eq('id', itemId)

  if (updateErr) return { error: updateErr.message }

  await logStockScan(supabase, { barcode, itemId, delta: quantity - (item.quantity || 0), action })
  return { quantity }
}
