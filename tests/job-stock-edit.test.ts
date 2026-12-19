import { describe, expect, it } from 'vitest'
import { planJobStockEdit } from '@/lib/job-stock-edit'

const items = [
  { id: '11', name: 'iPhone 11 LCD Screen', category: 'screen', device_make: 'iPhone', device_model: '11', quantity: 1 },
  { id: 'xr', name: 'iPhone XR LCD Screen', category: 'screen', device_make: 'iPhone', device_model: 'XR', quantity: 1 },
  { id: 'xr-bat', name: 'iPhone XR Battery', category: 'battery', device_make: 'iPhone', device_model: 'XR', quantity: 3 },
]
const old = { device_type: 'phone', device_make: 'Apple', device_model: 'iPhone 11', issue: 'Screen Replacement', type: 'repair', status: 'COLLECTED' }
const next = { ...old, device_model: 'iPhone XR' }
const events = [{ id: 1, metadata: { item_id: '11', stock_action: 'use' } }]
describe('stock on edit', () => {
  it('corrects a completed quick-log model', () => {
    expect(planJobStockEdit(old, next, items, events)).toMatchObject({ returns: ['11'], uses: ['xr'], phase: 'use' })
  })
  it('does not move stock on an unrelated edit or repeated save', () => {
    expect(planJobStockEdit(old, old, items, events)).toMatchObject({ returns: [], uses: [] })
    expect(planJobStockEdit(next, next, items, events)).toMatchObject({ returns: [], uses: [] })
  })
  it('corrects repair type', () => {
    expect(planJobStockEdit(next, { ...next, issue: 'Battery Replacement' }, items,
      [{ id: 2, metadata: { item_id: 'xr', stock_action: 'use' } }]))
      .toMatchObject({ returns: ['xr'], uses: ['xr-bat'] })
  })
  it('corrects allocated stock for a device in shop', () => {
    const received = { ...old, status: 'RECEIVED', device_in_shop: true }
    expect(planJobStockEdit(received, { ...received, device_model: 'iPhone XR' }, items, events))
      .toMatchObject({ returns: ['11'], uses: ['xr'], phase: 'allocate' })
  })
  it('does not deduct remote bookings', () => {
    const remote = { ...old, status: 'AWAITING_DEVICE', device_in_shop: false, held_screen_id: '11' }
    expect(planJobStockEdit(remote, { ...remote, device_model: 'iPhone XR' }, items, []))
      .toMatchObject({ returns: [], uses: [], clearHold: true })
  })
  it('preserves manual stock with a review warning', () => {
    const plan = planJobStockEdit(old, next, items, [{ id: 1, metadata: { item_id: '11', stock_action: 'use', manual: true } }])
    expect(plan).toMatchObject({ returns: [], uses: [] })
    expect(plan.warnings.length).toBeGreaterThan(0)
  })
  it('does not guess when parts are ambiguous', () => {
    const plan = planJobStockEdit(old, next, [...items, { ...items[1], id: 'xr2' }], events)
    expect(plan).toMatchObject({ returns: ['11'], uses: [] })
    expect(plan.warnings.length).toBeGreaterThan(0)
  })
  it('preserves an already corrected part', () => {
    const plan = planJobStockEdit(old, next, items, [...events,
      { id: 2, metadata: { item_id: '11', stock_action: 'return' } },
      { id: 3, metadata: { item_id: 'xr', stock_action: 'use' } }])
    expect(plan).toMatchObject({ returns: [], uses: [] })
  })
  it('keeps both repairs when one is unchanged', () => {
    const prior = { ...next, issue: 'Battery Replacement' }
    expect(planJobStockEdit(prior, { ...prior, issue: 'Screen and battery' }, items,
      [{ id: 4, metadata: { item_id: 'xr-bat', stock_action: 'use' } }]))
      .toMatchObject({ returns: [], uses: ['xr'] })
  })
})
