/** A count is an observation, not a stock movement. Keep the version observed
 * at the first physical count until the item is deliberately recounted. */
export type CountableStock = {
  id: string
  quantity: number
  updated_at?: string | null
}

export type StockCount = {
  counted: number
  expected: number | null
  version: string | null
}

export type CheckLine = {
  item_id: string
  counted: number
  expected: number
  version: string
}

export type CheckScope = 'screen' | 'battery' | 'other' | 'all'
export const CHECK_SCOPES: CheckScope[] = ['screen', 'battery', 'other', 'all']
export function isCheckScope(value: unknown): value is CheckScope {
  return typeof value === 'string' && CHECK_SCOPES.includes(value as CheckScope)
}
export function inCheckScope(item: { category: string }, scope: CheckScope) {
  return scope === 'all' || item.category === scope
}
export type CheckSubmission = {
  check_id: string
  full: boolean
  category?: Exclude<CheckScope, 'all'>
  counts: CheckLine[]
}

export function observeCount(item: CountableStock, counted: number, previous?: StockCount): StockCount {
  return {
    counted: Math.max(0, Math.min(2147483647, Math.round(counted))),
    expected: previous ? previous.expected : item.quantity,
    version: previous ? previous.version : item.updated_at ?? null,
  }
}

export function needsRecount(item: CountableStock, count: StockCount): boolean {
  return count.expected !== item.quantity || !count.version || count.version !== item.updated_at
}

/** Construct the exact review payload. Unchecked entries are excluded unless
 * the user explicitly confirmed them as zero; do not guess missing counts. */
export function prepareCheck(items: CountableStock[], observations: Map<string, StockCount>, zeroUnchecked: boolean) {
  const counts: CheckLine[] = []
  const conflicts: string[] = []
  const known = new Set(items.map(i => i.id))
  for (const id of observations.keys()) if (!known.has(id)) conflicts.push(id)
  for (const item of items) {
    const count = observations.get(item.id) ?? (zeroUnchecked ? observeCount(item, 0) : undefined)
    if (!count) continue
    if (needsRecount(item, count)) { conflicts.push(item.id); continue }
    counts.push({ item_id: item.id, counted: count.counted, expected: count.expected!, version: count.version! })
  }
  return { counts, conflicts, full: counts.length === items.length && items.length > 0 && conflicts.length === 0,
    corrected: counts.filter(c => c.counted !== c.expected).length }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const validQty = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647

export function isCheckSubmission(value: unknown): value is CheckSubmission {
  if (!value || typeof value !== 'object') return false
  const v = value as CheckSubmission
  if (typeof v.check_id !== 'string' || !UUID.test(v.check_id) || typeof v.full !== 'boolean' ||
    !Array.isArray(v.counts) || v.counts.length === 0 || v.counts.length > 5000) return false
  if (v.category !== undefined && (!isCheckScope(v.category) || (v.category as string) === 'all')) return false
  const seen = new Set<string>()
  for (const line of v.counts) {
    if (!line || typeof line.item_id !== 'string' || !UUID.test(line.item_id) ||
      seen.has(line.item_id.toLowerCase()) || !validQty(line.counted) || !validQty(line.expected) ||
      typeof line.version !== 'string' || !Number.isFinite(Date.parse(line.version))) return false
    seen.add(line.item_id.toLowerCase())
  }
  return true
}

/** A category stocktake only compares items in its own scope. Unscanned
 * entries are provisional zero until staff deliberately confirms a full count.
 * Use their initial versions, not a refreshed quantity, to guard concurrent jobs. */
export function prepareScopedCheck(
  items: (CountableStock & { category: string })[],
  observations: Map<string, StockCount>,
  scope: CheckScope,
  complete: boolean,
  baseline: Map<string, StockCount>,
) {
  const scoped = items.filter(item => inCheckScope(item, scope))
  const draft = new Map(observations)
  if (complete) for (const item of scoped) {
    if (!draft.has(item.id)) draft.set(item.id, baseline.get(item.id) ?? { counted: 0, expected: null, version: null })
  }
  return prepareCheck(scoped, draft, false)
}
