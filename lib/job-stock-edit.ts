import { allocationPartsForJob, partsForJob, jobPartCandidates, matchJobPart, jobScreenGrade } from '@/lib/stock-jobs'

type Job = Parameters<typeof partsForJob>[0] & {
  device_type?: string | null; type?: string | null; status?: string | null;
  device_in_shop?: boolean | null; requires_parts_order?: boolean | null;
  is_warranty?: boolean | null; repair_outcome?: string | null; held_screen_id?: string | null;
}
type Item = Parameters<typeof matchJobPart>[0][number]
type Event = { id: string | number; metadata?: { stock_action?: string; item_id?: string; manual?: boolean } | null }

export function planJobStockEdit(old: Job, next: Job, items: Item[], events: Event[], partOption?: string | null) {
  const plan = { returns: [] as string[], uses: [] as string[], phase: 'use' as 'use' | 'allocate',
    clearHold: false, warnings: [] as string[] }
  // Price or notes alone must never trigger a deduction.
  const same = (a?: string | null, b?: string | null) => (a || '').trim() === (b || '').trim()
  if (same(old.device_type, next.device_type) && same(old.device_make, next.device_make) &&
      same(old.device_model, next.device_model) && same(old.issue, next.issue)) return plan
  const net = new Map<string, { count: number; manual: boolean }>()
  for (const { metadata: m } of events) {
    if (!m?.item_id || !['use', 'return'].includes(m.stock_action || '')) continue
    const prev = net.get(m.item_id) || { count: 0, manual: false }
    const count = prev.count + (m.stock_action === 'use' ? 1 : -1)
    net.set(m.item_id, { count, manual: count > 0 && (prev.manual || m.manual === true) })
  }
  const active = [...net].filter(([, v]) => v.count > 0)
  const allocate = next.type === 'repair' && next.device_in_shop === true &&
    ['RECEIVED', 'IN_REPAIR'].includes(next.status || '') && !next.requires_parts_order && !next.is_warranty
  plan.phase = allocate ? 'allocate' : 'use'
  const finished = ['READY_TO_COLLECT', 'COLLECTED', 'COMPLETED'].includes(next.status || '')
  const shouldReconcile = next.type === 'repair' && next.status !== 'CANCELLED' &&
    next.repair_outcome !== 'unrepaired' && (allocate || finished || active.length > 0)
  const option = old.issue === next.issue ? partOption : null
  // An explicitly changed grade supersedes the old quote's option.
  const grade = jobScreenGrade(next, option)
  const genuine = /\b(genuine|original|oem)\b/i.test(`${option || ''} ${next.issue || ''}`)
  const parts = genuine ? [] : (allocate ? allocationPartsForJob(next) : partsForJob(next))
  const screen = parts.find(p => p.category === 'screen')
  const held = next.held_screen_id && items.find(i => i.id === next.held_screen_id)
  if (next.held_screen_id && (!screen || !held || !matchJobPart([held], screen, grade))) {
    plan.clearHold = true
    plan.warnings.push('Previous screen reservation released; check availability for the corrected device.')
  }
  if (!shouldReconcile) return plan
  if (active.some(([, v]) => v.manual || v.count !== 1)) {
    plan.warnings.push('Stock was manually selected or has multiple movements. Verify the actual parts on the job before adjusting stock.')
    return plan
  }

  const desired = new Set<string>()
  for (const part of parts) {
    const partGrade = part.category === 'screen' ? grade : null
    const candidates = jobPartCandidates(items, part)
    // Keep an existing compatible part (including shared screens) when the edit
    // does not explicitly request a different grade.
    const existing = candidates.find(i => net.get(i.id)?.count === 1 && matchJobPart([i], part, partGrade))
    const reserved = part.category === 'screen' && held && !plan.clearHold
      ? matchJobPart([held], part, partGrade) : null
    const item = existing || reserved || matchJobPart(items, part, partGrade)
    if (!item) {
      plan.warnings.push(`No unique stock item for ${next.device_model} ${part.category}; select the actual part manually.`)
      continue
    }
    desired.add(item.id)
    if (!net.get(item.id)?.count) plan.uses.push(item.id)
  }
  for (const [id] of active) if (!desired.has(id)) plan.returns.push(id)
  return plan
}
