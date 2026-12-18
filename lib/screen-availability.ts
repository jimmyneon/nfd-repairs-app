import { canonicalModel, itemGrade, matchJobPart } from './stock-jobs'

type Row = Parameters<typeof matchJobPart>[0][number]
export function screenMatch(rows: Row[], model: string, grade: 'lcd' | 'oled') {
  const part = { make: 'iPhone' as const, model: canonicalModel(model), category: 'screen' as const }
  const item = matchJobPart(rows, part, grade)
  // Never imply compatibility for an unspecified frame colour or an ungraded row.
  if (!item || itemGrade(item) !== grade || /\b(white|black)\b/i.test(item.name)) return null
  return item
}

/** Standard aftermarket batteries are the only batteries tracked for web quotes.
 * Genuine Apple stock must never be inferred from a generic shelf SKU. */
export function batteryMatch(rows: Row[], model: string) {
  const part = { make: 'iPhone' as const, model: canonicalModel(model), category: 'battery' as const }
  const aftermarket = rows.filter(row => !/\b(genuine|original|oem)\b/i.test(`${row.name} ${row.device_model || ''}`))
  return matchJobPart(aftermarket, part)
}

export function availability(item: Row | null, held: Record<string, number>) {
  if (!item || !Number.isInteger(item.quantity) || item.quantity < 0) return 'check'
  if (item.quantity > (held[item.id] || 0)) return 'available'
  // A held screen may become available again. Do not request another deposit.
  return item.quantity === 0 && !held[item.id] && !item.on_order ? 'order' : 'check'
}

export async function screenHolds(db: any): Promise<Record<string, number>> {
  const { data, error } = await db.rpc('screen_holds')
  if (error || !Array.isArray(data)) throw new Error('Cannot verify screen holds')
  const held: Record<string, number> = {}
  for (const row of data) held[row.item_id] = row.held
  return held
}

export function londonDay() {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London' }).format(new Date())
}
