import { describe, expect, it } from 'vitest'
import { observeCount, needsRecount, prepareCheck, isCheckSubmission } from '@/lib/stock-check'

const first = { id: '00000000-0000-4000-8000-000000000001', quantity: 3, updated_at: '2026-12-28T10:00:00.000Z' }
const second = { id: '00000000-0000-4000-8000-000000000002', quantity: 5, updated_at: first.updated_at }
const checkId = '00000000-0000-4000-8000-000000000003'

describe('stock check review', () => {
  it('tallies physical units separately and does not adjust uncounted lines', () => {
    const counts = new Map([[first.id, observeCount(first, 2)]])
    counts.set(first.id, observeCount(first, 4, counts.get(first.id)))
    expect(prepareCheck([first, second], counts, false)).toMatchObject({
      full: false, corrected: 1, conflicts: [],
      counts: [{ item_id: first.id, expected: 3, counted: 4, version: first.updated_at }],
    })
  })
  it('counts zero explicitly and includes all lines only when confirmed', () => {
    const counts = new Map([[first.id, observeCount(first, 3)], [second.id, observeCount(second, 0)]])
    expect(prepareCheck([first, second], counts, false)).toMatchObject({ full: true, corrected: 1, conflicts: [] })
  })
  it('does not silently apply a stale observation even when quantities happen to match', () => {
    const count = observeCount(first, 2)
    const moved = { ...first, updated_at: '2026-12-28T11:00:00.000Z' }
    expect(needsRecount(moved, count)).toBe(true)
    expect(prepareCheck([moved], new Map([[first.id, count]]), false)).toMatchObject({
      full: false, conflicts: [first.id], counts: [],
    })
    expect(observeCount(moved, 4, count).version).toBe(first.updated_at)
    expect(needsRecount(moved, observeCount(moved, 2))).toBe(false)
  })
  it('preserves old drafts for review and prevents deleted lines being ignored', () => {
    expect(prepareCheck([first], new Map([[first.id, { counted: 99, expected: null, version: null }]]), false).conflicts).toEqual([first.id])
    expect(prepareCheck([first], new Map([[second.id, observeCount(second, 2)]]), false).conflicts).toEqual([second.id])
  })
  it('validates exact counts without a 50-unit cap and rejects duplicate or invalid lines', () => {
    const counts = prepareCheck([first], new Map([[first.id, observeCount(first, 90)]]), false).counts
    const payload = { check_id: checkId, full: true, counts }
    expect(isCheckSubmission(payload)).toBe(true)
    expect(isCheckSubmission({ ...payload, counts: [...counts, ...counts] })).toBe(false)
    expect(isCheckSubmission({ ...payload, counts: [{ ...counts[0], counted: -1 }] })).toBe(false)
    expect(isCheckSubmission({ ...payload, counts: [{ ...counts[0], counted: 1.5 }] })).toBe(false)
    expect(isCheckSubmission({ ...payload, counts: [] })).toBe(false)
    expect(isCheckSubmission({ ...payload, check_id: 'not-a-uuid' })).toBe(false)
  })
})
