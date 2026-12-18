import { describe, it, expect } from 'vitest'
import { canonicalModel, allocationPartsForJob, partsForJob, matchJobPart, itemModelKey, itemGrade, jobScreenGrade } from '@/lib/stock-jobs'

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
  it('picks the grade the job asked for when both are stocked', () => {
    const both = [
      item('iPhone 16 LCD Screen', 'screen', '16'),
      item('iPhone 16 OLED Screen', 'screen', '16'),
    ]
    const [part] = partsForJob({ device_model: 'iPhone 16', issue: 'Screen Replacement' })
    expect(matchJobPart(both, part, 'lcd')?.name).toBe('iPhone 16 LCD Screen')
    expect(matchJobPart(both, part, 'oled')?.name).toBe('iPhone 16 OLED Screen')
    expect(matchJobPart(both, part, null)).toBeNull()
  })
  it('a single graded item is not taken for the other grade', () => {
    const only = [item('iPhone 16 OLED Screen', 'screen', '16')]
    const [part] = partsForJob({ device_model: 'iPhone 16', issue: 'Screen Replacement' })
    expect(matchJobPart(only, part, 'lcd')).toBeNull()
    expect(matchJobPart(only, part, 'oled')?.name).toBe('iPhone 16 OLED Screen')
    expect(matchJobPart(only, part, null)?.name).toBe('iPhone 16 OLED Screen')
  })
  it('reads the grade from the quote option or the repair text', () => {
    expect(jobScreenGrade({ issue: 'Screen replacement' }, 'Budget LCD')).toBe('lcd')
    expect(jobScreenGrade({ issue: 'Screen replacement' }, 'Premium OLED')).toBe('oled')
    expect(jobScreenGrade({ issue: 'Lcd' }, null)).toBe('lcd')
    expect(jobScreenGrade({ issue: 'Screen replacement' }, null)).toBeNull()
    expect(itemGrade({ name: 'iPhone 16 OLED Screen', device_model: '16' })).toBe('oled')
    expect(itemGrade({ name: 'iPhone 16 Lcd Screen', device_model: '16 Lcd' })).toBe('lcd')
    expect(itemGrade({ name: 'iPhone 16 Screen', device_model: '16' })).toBe('unknown')
  })
  it('never takes a different variant', () => {
    expect(match('iPhone 14 pro', 'Battery')).toBeNull()
    expect(match('iPhone 11 Pro Max', 'Battery')).toBeNull()
  })
  it('shared parts match each model they cover', () => {
    const shared = [item('iPhone 8/SE2020/SE2022 LCD Screen', 'screen', '8/SE2020/SE2022')]
    expect(matchJobPart(shared, partsForJob({ device_model: 'iPhone 8', issue: 'Screen' })[0])?.name).toBe('iPhone 8/SE2020/SE2022 LCD Screen')
    expect(matchJobPart(shared, partsForJob({ device_model: 'iPhone SE 2020', issue: 'Screen' })[0])?.name).toBe('iPhone 8/SE2020/SE2022 LCD Screen')
    expect(matchJobPart(shared, partsForJob({ device_model: 'iPhone SE 2022', issue: 'Screen' })[0])?.name).toBe('iPhone 8/SE2020/SE2022 LCD Screen')
    expect(matchJobPart(shared, partsForJob({ device_model: 'iPhone 7', issue: 'Screen' })[0])).toBeNull()
    // same for the existing shared items
    const duo = [item('iPhone 12/12 Pro LCD Screen', 'screen', '12/12 Pro')]
    expect(matchJobPart(duo, partsForJob({ device_model: 'iPhone 12', issue: 'Screen' })[0])?.name).toBe('iPhone 12/12 Pro LCD Screen')
    expect(matchJobPart(duo, partsForJob({ device_model: 'iPhone 12 Pro', issue: 'Screen' })[0])?.name).toBe('iPhone 12/12 Pro LCD Screen')
    // but a shared item must never match a model it doesn't list
    const se = [item('iPhone 8/SE2020/SE2022 LCD Screen', 'screen', '8/SE2020/SE2022')]
    expect(matchJobPart(se, partsForJob({ device_model: 'iPhone SE', issue: 'Screen' })[0])).toBeNull()
  })
})

describe('allocationPartsForJob', () => {
  it('allocates confirmed iPhone 11 battery replacements at intake', () => {
    expect(allocationPartsForJob({device_make:'Apple',device_model:'iPhone 11',issue:'Battery Replacement'})).toEqual([
      {make:'iPhone',model:'11',category:'battery'}
    ])
  })
  it('does not allocate stock for a fault or ambiguous diagnosis', () => {
    expect(allocationPartsForJob({device_model:'iPhone 11',issue:'Battery not holding charge'})).toEqual([])
    expect(allocationPartsForJob({device_model:'iPhone 11',issue:'Screen flickering'})).toEqual([])
  })
  it('allocates both parts for an explicitly combined repair', () => {
    expect(allocationPartsForJob({device_model:'iPhone 11',issue:'Screen and battery'}).map(p=>p.category)).toEqual(['screen','battery'])
  })
})
