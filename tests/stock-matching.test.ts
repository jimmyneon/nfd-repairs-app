import { describe, it, expect } from 'vitest'
import { matchStockItems, type StockItem } from '@/lib/stock'

function item(partial: Partial<StockItem> & { name: string }): StockItem {
  return {
    id: partial.id ?? Math.random().toString(36).slice(2),
    category: 'screen',
    device_make: 'iPhone',
    device_model: null,
    quantity: 1,
    notes: null,
    barcodes: [],
    ...partial,
  }
}

const items: StockItem[] = [
  item({ name: 'iPhone 11 Screen', device_model: '11', quantity: 4 }),
  item({ name: 'iPhone 11 Battery', category: 'battery', device_model: '11', quantity: 2 }),
  item({ name: 'iPhone 12 Screen', device_model: '12', quantity: 0 }),
  item({ name: 'iPhone 12 Pro Max Screen', device_model: '12 Pro Max', quantity: 3 }),
  item({ name: 'iPad 9 Screen', device_make: 'iPad', device_model: '9', quantity: 1 }),
]

describe('matchStockItems', () => {
  it('requires every query token to match — no partial guesses', () => {
    const hits = matchStockItems(items, 'iphone 11 screen')
    expect(hits.map(i => i.name)).toEqual(['iPhone 11 Screen'])
  })

  it('finds batteries by category token', () => {
    const hits = matchStockItems(items, 'iphone 11 battery')
    expect(hits.map(i => i.name)).toEqual(['iPhone 11 Battery'])
  })

  it('returns no match for a part that is not stocked — never a near miss', () => {
    expect(matchStockItems(items, 'samsung s21 screen')).toEqual([])
    expect(matchStockItems(items, 'iphone 13 screen')).toEqual([])
  })

  it('never matches a different variant — iPhone 12 must not hit the 12 Pro Max', () => {
    const hits = matchStockItems(items, 'iphone 12 screen')
    expect(hits.map(i => i.name)).toEqual(['iPhone 12 Screen'])
    // Listed but at zero → Alex says "looks like we've run out", not in stock
    expect(hits[0].quantity).toBe(0)
  })

  it('matches the variant when the caller names it', () => {
    const hits = matchStockItems(items, 'iphone 12 pro max screen')
    expect(hits.map(i => i.name)).toEqual(['iPhone 12 Pro Max Screen'])
  })

  it('ignores filler words callers add', () => {
    const hits = matchStockItems(items, 'do you have an iphone 11 screen replacement in stock')
    expect(hits.map(i => i.name)).toEqual(['iPhone 11 Screen'])
  })

  it('handles plurals', () => {
    expect(matchStockItems(items, 'iphone 11 batteries').map(i => i.name)).toEqual(['iPhone 11 Battery'])
  })

  it('matches on barcodes-adjacent fields: make + model together', () => {
    const hits = matchStockItems(items, 'ipad 9 screen')
    expect(hits.map(i => i.name)).toEqual(['iPad 9 Screen'])
  })

  it('ignores junk queries', () => {
    expect(matchStockItems(items, '')).toEqual([])
    expect(matchStockItems(items, 'a')).toEqual([])
  })
})
