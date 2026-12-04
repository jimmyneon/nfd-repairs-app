import type { SupabaseClient } from '@supabase/supabase-js'

export type StockItem = {
  id: string
  name: string
  category: string
  device_make: string | null
  device_model: string | null
  quantity: number
  /** Order more when the count falls to this or lower. Column may not exist
   *  yet on older databases — treat missing/undefined as 1. */
  reorder_level?: number | null
  /** Replenishment ordered from the supplier — cleared on scan-in. */
  on_order?: boolean | null
  /** Never kept on the shelf — only ordered when a job needs it. Keeps the
   *  item off the order list until order_needed is set by a matching job. */
  order_on_demand?: boolean | null
  /** A live job needs this part — set by job matching, cleared on scan-in. */
  order_needed?: boolean | null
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
// Filler words callers add that never appear in item names.
const QUERY_STOPWORDS = new Set([
  'the', 'for', 'and', 'an', 'my', 'new', 'part', 'parts', 'replacement',
  'replace', 'repair', 'fix', 'do', 'you', 'have', 'got', 'any', 'in', 'stock',
])

// Model tokens that mark a different variant of a phone — "iPhone 12" must
// never match a "12 Pro Max" item, or Alex says in stock for the wrong part.
const VARIANT_MARKERS = new Set(['pro', 'max', 'mini', 'plus', 'ultra', 'se', 'lite', 'fe'])

function tokenize(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
}

/**
 * Match items for a free-text query like "iphone 11 screen".
 * Every meaningful query token must appear in the item (name + make/model +
 * category), and the item must not carry a variant marker (pro/max/mini…)
 * the query didn't say — so a match is always the exact part asked about,
 * never a near miss.
 */
export function matchStockItems(items: StockItem[], q: string): StockItem[] {
  const tokens = tokenize(q).filter(t => (t.length > 1 || /\d/.test(t)) && !QUERY_STOPWORDS.has(t))
  if (tokens.length === 0) return []
  const said = new Set(tokens)

  const matches = items.filter(item => {
    const words = new Set(tokenize(`${item.name} ${item.device_make || ''} ${item.device_model || ''} ${item.category}`))
    // Batteries/screens are often written singular or plural
    const has = (t: string) =>
      words.has(t) || words.has(t.replace(/ies$/, 'y')) || words.has(t.replace(/s$/, '')) || words.has(`${t}s`)
    if (!tokens.every(has)) return false
    for (const w of words) {
      if (VARIANT_MARKERS.has(w) && !said.has(w)) return false
    }
    return true
  })

  // In-stock first, then shortest (most specific) name
  return matches.sort((a, b) =>
    (b.quantity > 0 ? 1 : 0) - (a.quantity > 0 ? 1 : 0) || a.name.length - b.name.length
  )
}

/** Record a stock movement in the audit log. Best-effort — never throws. */
export async function logStockScan(
  supabase: SupabaseClient,
  entry: { barcode?: string | null; itemId?: string | null; delta: number; action: 'in' | 'out' | 'adjust' | 'create' | 'check' }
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
  const update: Record<string, any> = { quantity, updated_at: new Date().toISOString() }
  // Stock arriving clears the "on order" and "job needs it" flags — the
  // delivery is here and the demand is satisfied.
  if (delta > 0) {
    update.on_order = false
    update.order_needed = false
  }
  let { error: updateErr } = await supabase
    .from('stock_items')
    .update(update)
    .eq('id', itemId)

  // Older databases without these columns still record the quantity.
  if (updateErr && (update.on_order !== undefined || update.order_needed !== undefined) && /on_order|order_needed/i.test(updateErr.message)) {
    delete update.on_order
    delete update.order_needed
    const retry = await supabase.from('stock_items').update(update).eq('id', itemId)
    updateErr = retry.error
  }

  if (updateErr) return { error: updateErr.message }

  await logStockScan(supabase, { barcode, itemId, delta: quantity - (item.quantity || 0), action })
  return { quantity }
}
