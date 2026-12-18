import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Jobs → stock. Allocate a clearly identified shelf part when the device
 * arrives; completion reconciles it without deducting it twice. Job records are free text ("iPhone X's max", "Lcd", "Screen and
 * battery", "iPhone 16 pro gold"), so matching is deliberately strict:
 * exactly one stock item with the same make, canonical model and part type,
 * or nothing happens and the job notes that stock wasn't touched.
 */

export type JobPart = { make: 'iPhone' | 'iPad'; model: string; category: 'screen' | 'battery' }

const COLOURS = /\b(gold|black|white|silver|blue|purple|red|green|pink|yellow|graphite|starlight|midnight|titanium|natural|desert|space\s*gr[ae]y|rose|coral|sierra|alpine|deep|product|teal|ultramarine|lavender|sage|mist)\b/g

/** "iPhone X's Max 256GB gold" → "xsmax"; "SE 3" → "se2022"; "14 pro max" → "14promax". */
export function canonicalModel(text: string): string {
  let t = ` ${text.toLowerCase()} `
    .replace(/\b(apple|iphone|ipad)\b/g, ' ')
    .replace(/\(\s*(\d{4})\s*\)/g, ' $1 ')
    .replace(/\b\d+\s*(gb|tb)\b/g, ' ')
    .replace(COLOURS, ' ')
    .replace(/\bx\s*'?\s*s\b/g, ' xs ')
    .replace(/[^a-z0-9 ]/g, ' ')
  t = t
    .replace(/\bse\s*(3|3rd(\s*gen(?:eration)?)?|2022)\b/g, ' se2022 ')
    .replace(/\bse\s*(2|2nd(\s*gen(?:eration)?)?|2020)\b/g, ' se2020 ')
    .replace(/\bse\s*(1|1st(\s*gen(?:eration)?)?|2016)\b/g, ' se ')
  return t.replace(/\s+/g, '')
}

const NOT_A_PART_SWAP = [
  /black\s*screen/g, /blank\s*screen/g, /no\s*display/g, /screen\s*flicker\w*/g,
  /(un)?responsive\s*screen/g, /screen\s*not\s*\w+/g, /screen\s*protector/g, /protector/g,
  /back\s*glass/g, /backglass/g, /rear\s*glass/g, /camera\s*(glass|lens)/g,
  /battery\s*(health\s*)?check/g, /health\s*check/g, /battery\s*drain\w*/g,
]

/** Which stocked parts a job's repair text implies. */
export function partsForJob(job: {
  device_make?: string | null
  device_model?: string | null
  issue?: string | null
  additional_issues?: any
}): JobPart[] {
  const deviceText = `${job.device_make || ''} ${job.device_model || ''}`.toLowerCase()
  const make = /\bipad\b/.test(deviceText) ? 'iPad' : /\biphone\b/.test(deviceText) ? 'iPhone' : null
  if (!make) return []
  const model = canonicalModel(job.device_model || '')
  if (!model) return []

  const extras = Array.isArray(job.additional_issues)
    ? job.additional_issues
        .filter((a: any) => a?.option_type !== 'accessory')
        .map((a: any) => `${a?.display_name || ''} ${a?.repair || ''}`)
    : []
  let text = ` ${[job.issue || '', ...extras].join(' ').toLowerCase()} `
  for (const re of NOT_A_PART_SWAP) text = text.replace(re, ' ')

  const parts: JobPart[] = []
  if (/\b(screen|lcd|oled|display|digiti[sz]er)\b/.test(text)) parts.push({ make, model, category: 'screen' })
  if (/\bbattery\b/.test(text)) parts.push({ make, model, category: 'battery' })
  return parts
}

// Part-type and grade words ("16 Lcd", "Soft OLED") describe the part, not
// the phone — strip them so "iPhone 16 Lcd Screen" serves iPhone 16 jobs.
// Two grades stocked for one model → two matches → stock is left alone.
const PART_WORDS = /\b(battery|screen|lcd|oled|display|incell|in-cell|soft|hard|premium|original|genuine|oem|aftermarket)\b/gi

/** Canonical model of a stock item — from its model field, else its name. */
export function itemModelKey(item: { name: string; device_model: string | null }): string {
  return canonicalModel((item.device_model || item.name).replace(PART_WORDS, ' '))
}

/** All canonical models a stock item covers — shared parts named
 *  "12/12 Pro" or "8/SE2020/SE2022" genuinely fit each listed model,
 *  so a job for either should match the same shelf item. */
export function itemModelKeys(item: { name: string; device_model: string | null }): Set<string> {
  const raw = (item.device_model || item.name).replace(PART_WORDS, ' ')
  const keys = new Set<string>()
  for (const piece of raw.split('/')) {
    const key = canonicalModel(piece)
    if (key) keys.add(key)
  }
  if (keys.size === 0) keys.add(itemModelKey(item))
  return keys
}

/** Which screen grade a stock item is, from its name/model. */
export function itemGrade(item: { name: string; device_model: string | null }): 'lcd' | 'oled' | 'unknown' {
  const text = ` ${item.name} ${item.device_model || ''} `.toLowerCase()
  if (/\boled\b/.test(text)) return 'oled'
  if (/\b(lcd|incell|in[-\s]?cell|tft)\b/.test(text)) return 'lcd'
  return 'unknown'
}

/** Screen grade a job calls for — from its repair text or the linked quote's
 *  chosen part option ("Budget LCD" / "Premium OLED"). */
export function jobScreenGrade(job: { issue?: string | null; additional_issues?: any }, partOption?: string | null): 'lcd' | 'oled' | null {
  const extras = Array.isArray(job.additional_issues)
    ? job.additional_issues.map((a: any) => `${a?.display_name || ''} ${a?.repair || ''}`).join(' ')
    : ''
  const text = ` ${job.issue || ''} ${extras} `.toLowerCase()
  const option = ` ${partOption || ''} `.toLowerCase()
  // The customer's chosen option outranks whatever the issue text says.
  if (/\boled\b/.test(option)) return 'oled'
  if (/\blcd\b/.test(option)) return 'lcd'
  if (/\boled\b/.test(text)) return 'oled'
  if (/\blcd\b/.test(text)) return 'lcd'
  return null
}

type StockRow = {
  id: string
  name: string
  category: string
  device_make: string | null
  device_model: string | null
  quantity: number
  reorder_level?: number | null
  order_on_demand?: boolean | null
  order_needed?: boolean | null
  on_order?: boolean | null
}

/**
 * Pick the single stock item a job part maps to. When the same model has two
 * screen grades on the shelf, the job's grade (from its linked quote option
 * or repair text) decides — no grade and no single match → leave stock alone.
 */
/** All stock items a job part could map to — before grade disambiguation. */
export function jobPartCandidates(items: StockRow[], part: JobPart): StockRow[] {
  return items.filter(i =>
    i.category === part.category &&
    (i.device_make || '').toLowerCase() === part.make.toLowerCase() &&
    itemModelKeys(i).has(part.model)
  )
}

export function matchJobPart(items: StockRow[], part: JobPart, grade?: 'lcd' | 'oled' | null): StockRow | null {
  const hits = jobPartCandidates(items, part)
  if (hits.length === 1) {
    // A single ungraded item always fits; a graded one only when it agrees.
    if (grade && itemGrade(hits[0]) !== 'unknown' && itemGrade(hits[0]) !== grade) return null
    return hits[0]
  }
  if (grade) {
    const graded = hits.filter(i => itemGrade(i) === grade)
    if (graded.length === 1) return graded[0]
  }
  return null
}

/** A job needs this order-on-demand part — put it on the order list. */
export async function flagOrderDemand(
  supabase: SupabaseClient<any, any, any>,
  item: StockRow
) {
  if (!item.order_on_demand || item.order_needed) return
  if (item.quantity > (item.reorder_level ?? 0)) return
  await supabase.from('stock_items').update({ order_needed: true }).eq('id', item.id)
}

/** At intake, allocate only an explicit repair selection, not a reported fault. */
export function allocationPartsForJob(job: Parameters<typeof partsForJob>[0]): JobPart[] {
  const labels = [job.issue || '', ...(Array.isArray(job.additional_issues)
    ? job.additional_issues.filter((a: any) => a?.option_type !== 'accessory')
      .map((a: any) => a?.repair || a?.display_name || '')
    : [])]
  return partsForJob(job).filter(part => labels.some(label => {
    const text = String(label).toLowerCase().trim()
    const partWords = part.category === 'battery' ? 'battery' : '(screen|lcd|oled|display|digiti[sz]er)'
    const singleOrCombined = new RegExp('^(?:(?:lcd|oled|premium|budget|standard)\\s+)?' + partWords +
      '(?:\\s*(?:replacement|swap|repair))?(?:\\s*(?:and|&|\\+)\\s*(?:screen|lcd|oled|battery)(?:\\s*replacement)?)?$')
    const explicit = new RegExp('\\b' + partWords + '\\s+(replacement|swap)\\b|\\b(?:replace|fit)\\s+(?:a\\s+|new\\s+)?' + partWords + '\\b')
    return singleOrCombined.test(text) || explicit.test(text) ||
      (/^(screen|lcd|oled|battery)\s*(and|&|\+)\s*(screen|lcd|oled|battery)(\s+replacement)?$/.test(text))
  }))
}

type StockMove = { applied?: boolean; already?: boolean; skipped?: boolean; quantity?: number; error?: string }
async function moveJobStock(
  supabase: SupabaseClient<any, any, any>, jobId: string, itemId: string,
  action: 'allocate' | 'use' | 'return', manual = false
): Promise<StockMove> {
  const { data, error } = await supabase.rpc('move_job_stock', {
    p_job_id: jobId, p_item_id: itemId, p_action: action, p_manual: manual,
  })
  if (error) throw new Error('Could not update stock: ' + error.message)
  return data as StockMove
}

/**
 * Allocate an exact stocked part as soon as an in-shop repair is confirmed.
 * At completion, use the same event ledger (atomic DB movement); an unrepaired
 * outcome returns any part previously allocated. Remote bookings keep their
 * screen-hold behaviour and do not consume physical inventory.
 */
export async function applyJobStock(
  supabase: SupabaseClient<any, any, any>,
  jobId: string,
  outcome?: string | null,
  manualItemId?: string | null,
  phase: 'allocation' | 'completion' = 'completion'
) {
  const { data: job, error: jobError } = await supabase
    .from('jobs')
    .select('id, device_make, device_model, issue, additional_issues, quote_request_id, held_screen_id, type, status, device_in_shop, requires_parts_order, is_warranty, repair_outcome')
    .eq('id', jobId)
    .maybeSingle()
  if (jobError) throw new Error(jobError.message)
  const applied: string[] = []
  if (!job) return { applied }
  if (phase === 'allocation' && (job.type !== 'repair' || !job.device_in_shop ||
    !['RECEIVED','IN_REPAIR'].includes(job.status) || job.requires_parts_order || job.is_warranty)) return { applied }

  const { data: events, error: eventsError } = await supabase
    .from('job_events').select('metadata').eq('job_id', jobId).eq('type', 'SYSTEM')
  if (eventsError) throw new Error(eventsError.message)
  const stockEvents = (events || []).map((e: any) => e.metadata).filter((m: any) => m?.stock_action)
  const net = new Map<string, number>()
  for (const m of stockEvents) {
    if (m.stock_action === 'use') net.set(m.item_id, (net.get(m.item_id) ?? 0) + 1)
    if (m.stock_action === 'return') net.set(m.item_id, (net.get(m.item_id) ?? 0) - 1)
  }
  const logEvent = (message: string, metadata: Record<string, any>) =>
    supabase.from('job_events').insert({ job_id: jobId, type: 'SYSTEM', message, metadata })

  if (outcome === 'unrepaired' || job.repair_outcome === 'unrepaired') {
    for (const [itemId, taken] of net) {
      if (taken <= 0) continue
      const res = await moveJobStock(supabase, jobId, itemId, 'return')
      if (res.applied) applied.push('returned part')
    }
    return { applied }
  }

  if (manualItemId) {
    const res = await moveJobStock(supabase, jobId, manualItemId, 'use', true)
    if (res.applied) {
      const { data: item } = await supabase.from('stock_items').select('name').eq('id', manualItemId).maybeSingle()
      applied.push('used ' + (item?.name || 'part'))
    }
    return { applied, already: res.already, error: res.error }
  }
  const parts = phase === 'allocation' ? allocationPartsForJob(job) : partsForJob(job)
  if (parts.length === 0) return { applied }
  const { data: items, error: itemsError } = await supabase.from('stock_items')
    .select('id, name, category, device_make, device_model, quantity, reorder_level, order_on_demand, order_needed')
  if (itemsError) throw new Error(itemsError.message)

  let partOption: string | null = null
  if (job.quote_request_id) {
    const { data: enquiry, error } = await supabase.from('enquiries')
      .select('part_option, screen_option').eq('id', job.quote_request_id).maybeSingle()
    if (error) throw new Error(error.message)
    partOption = enquiry?.part_option || enquiry?.screen_option || null
  }
  // A genuine/OEM repair must not silently consume an aftermarket shelf part.
  if (/\b(genuine|original|oem)\b/i.test(`${partOption || ''} ${job.issue || ''}`)) return { applied }

  const screenGrade = jobScreenGrade(job, partOption)
  for (const part of parts) {
    const candidates = jobPartCandidates((items || []) as StockRow[], part)
    const item = part.category === 'screen' && job.held_screen_id
      ? matchJobPart(candidates.filter(i => i.id === job.held_screen_id), part, screenGrade)
      : matchJobPart((items || []) as StockRow[], part, part.category === 'screen' ? screenGrade : null)
    if (!item) {
      if (!stockEvents.some((m: any) => m.stock_action === 'nomatch' && m.category === part.category)) {
        await logEvent(
          `Stock not updated — no single stock item matches this ${part.category} (${job.device_model}). Choose the actual part manually.`,
          { stock_action: 'nomatch', category: part.category, model: part.model }
        )
      }
      continue
    }
    if (item.order_on_demand) await flagOrderDemand(supabase, item)
    const res = await moveJobStock(supabase, jobId, item.id, phase === 'allocation' ? 'allocate' : 'use')
    if (res.applied) applied.push(`${phase === 'allocation' ? 'allocated' : 'used'} ${item.name}`)
    if (res.error && res.error.includes('reserved')) {
      await logEvent(`Stock not allocated: ${item.name} — ${res.error}`, { stock_action: 'unavailable', item_id: item.id })
    }
  }
  return { applied }
}
