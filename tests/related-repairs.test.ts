import { describe, expect, it } from 'vitest'
import { repairCategory, relatedRepairs } from '@/lib/related-repairs'

describe('related repair recommendations', () => {
  it('excludes the current device category', () => {
    for (const category of ['phone', 'tablet', 'computer', 'console'] as const) {
      const services = relatedRepairs(category)
      expect(services).toHaveLength(3)
      expect(services.map(service => service.id)).not.toContain(category)
    }
  })
  it('prefers the stored category including historical labels', () => {
    expect(repairCategory('Phones', 'Apple', 'iPhone')).toBe('phone')
    expect(repairCategory('Computers', 'Samsung', 'Galaxy Book')).toBe('computer')
    expect(repairCategory('Gaming & Controllers', '', '')).toBe('console')
    expect(repairCategory('Tablets', 'Samsung', 'Galaxy Tab')).toBe('tablet')
    expect(repairCategory('desktop', 'Apple', 'iMac')).toBe('computer')
  })
  it('handles older jobs with only make and model', () => {
    expect(repairCategory(null, 'Samsung', 'Galaxy Tab S8')).toBe('tablet')
    expect(repairCategory(null, 'Apple', 'MacBook Pro')).toBe('computer')
    expect(repairCategory(null, 'Sony', 'PS5')).toBe('console')
    expect(repairCategory(null, 'Apple', 'Watch')).toBe('watch')
    expect(relatedRepairs(repairCategory(null, '', '')).length).toBe(3)
  })
})
