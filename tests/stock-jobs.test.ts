import { describe, it, expect } from 'vitest'
import { canonicalModel, partsForJob, matchJobPart, itemModelKey } from '@/lib/stock-jobs'

const item = (name: string, category: string, device_model: string | null, make = 'iPhone') =>
  ({ id: name, name, category, device_make: make, device_model, quantity: 2 })

const stock = [
  item('iPhone 11 Battery', 'battery', '11'),
  item('iPhone 11 Pro Battery', 'battery', '11 Pro'),
  item('iPhone 14 Pro Max Battery', 'battery', '14 Pro Max'),
  item('iPhone Xs Max Battery', 'battery', 'Xs Max'),
  item('iPhone Se2022 Battery', 'battery', 'Se2022'),
  item('iPhone Se2020 Battery', 'battery', 'Se2020'),
  item('iPhone 16 Lcd Screen', 'screen', '16 Lcd'),
  item('iPhone 16 Screen', 'screen', '16'),
  item('iPhone 13 Pro Screen', 'screen', '13 Pro'),
]

describe('canonicalModel', () => {
  it('normalises messy job model text', () => {
    expect(canonicalModel("iPhone X's max")).toBe('xsmax')
    expect(canonicalModel('iPhone 16 pro gold')).toBe('16pro')
    expect(canonicalModel('iPhone se3')).toBe('se2022')
    expect(canonicalModel('iPhone SE (2020)')).toBe('se2020')
    expect(canonicalModel('iPhone 14 Pro Max 256GB')).toBe('14promax')
    expect(itemModelKey({ name: 'iPhone Se2022 Battery', device_model: 'Se2022' })).toBe('se2022')
  })
})

describe('partsForJob', () => {
  it('reads screen and battery jobs, including combined and shorthand', () => {
    expect(partsForJob({ device_model: 'iPhone 11', issue: 'Lcd' }).map(p => p.category)).toEqual(['screen'])
    expect(partsForJob({ device_model: 'iPhone 14 pro', issue: 'Screen and battery' }).map(p => p.category)).toEqual(['screen', 'battery'])
    expect(partsForJob({ device_model: 'iPhone 12', issue: 'Battery Replacement' }).map(p => p.category)).toEqual(['battery'])
  })

  it('ignores faults and non-part work', () => {
    expect(partsForJob({ device_model: 'iPhone 11', issue: 'Black Screen' })).toEqual([])
    expect(partsForJob({ device_model: 'iPhone 16 pro', issue: 'Back Glass Replacement' })).toEqual([])
    expect(partsForJob({ device_model: 'iPhone 13 Pro', issue: 'Screen replacement', additional_issues: [{ display_name: 'Free battery health check' }] }).map(p => p.category)).toEqual(['screen'])
    expect(partsForJob({ device_model: 'iPhone 11', issue: 'Not Charging' })).toEqual([])
    expect(partsForJob({ device_model: 'MacBook Air', issue: 'Screen Replacement' })).toEqual([])
  })
})

describe('matchJobPart', () => {
  const match = (model: string, issue: string) => {
    const [part] = partsForJob({ device_model: model, issue })
    return part ? matchJobPart(stock, part)?.name ?? null : null
  }
  it('matches exactly one item', () => {
    expect(match('iPhone 11', 'Battery')).toBe('iPhone 11 Battery')
    expect(match("iPhone X's max", 'Battery')).toBe('iPhone Xs Max Battery')
    expect(match('iPhone se3', 'Battery')).toBe('iPhone Se2022 Battery')
    expect(match('iPhone 13 Pro', 'Screen replacement')).toBe('iPhone 13 Pro Screen')
  })
  it('treats grade words as the same phone, and leaves two grades alone', () => {
    const only = [item('iPhone 16 Lcd Screen', 'screen', '16 Lcd')]
    const [part] = partsForJob({ device_model: 'iPhone 16', issue: 'Screen Replacement' })
    expect(matchJobPart(only, part)?.name).toBe('iPhone 16 Lcd Screen')
    // stock has both "16 Lcd" and "16" screens → ambiguous → untouched
    expect(match('iPhone 16', 'Screen Replacement')).toBeNull()
  })
  it('never takes a different variant', () => {
    expect(match('iPhone 14 pro', 'Battery')).toBeNull()
    expect(match('iPhone 11 Pro Max', 'Battery')).toBeNull()
  })
})
