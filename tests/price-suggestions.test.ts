import { describe, expect, it } from 'vitest'
import { historicalPriceOptions, normalisePriceModel, priceRepairKind, samePriceDevice, websitePriceOptions } from '@/lib/price-suggestions'

const query = { deviceType: 'phone', make: 'Apple', model: 'iPhone 12', issue: 'Screen Replacement' }
const quote = { enabled: true, deviceType: 'Phone', brand: 'Apple', model: 'iPhone 12', repair: 'Screen replacement', partOption: 'Budget LCD', customerPriceGbp: 70, priceType: 'fixed' }
const now = Date.parse('2026-11-30T12:00:00Z')
const job = { device_type: 'phone', device_make: 'Apple', device_model: 'iPhone 12', issue: 'Screen', price_total: 70, created_at: '2026-11-21T12:00:00Z', status: 'COMPLETED', is_warranty: false, additional_issues: [], repair_outcome: 'repaired' }

describe('repair price matching', () => {
  it('keeps screen grades separate and quote-only options non-selectable', () => {
    const result = websitePriceOptions(query, [quote, { ...quote, partOption: 'Premium OLED', customerPriceGbp: 105 }, { ...quote, partOption: 'Genuine Apple', customerPriceGbp: null, priceType: 'quote' }])
    expect(result.map(x => x.price)).toEqual([70, 105, null])
    expect(result[1].label).toContain('Premium OLED')
  })
  it.each(['iPhone 12 Pro', 'iPhone 12 mini', 'iPhone 12 Pro Max', 'iPhone 13', 'iPhone '])('does not mix %s into iPhone 12', model => {
    expect(websitePriceOptions(query, [{ ...quote, model }])).toEqual([])
  })
  it('recognises PS5 aliases and the website Sony brand without confusing Slim', () => {
    const q = { deviceType: 'console', make: 'Sony PlayStation', model: 'PS5', issue: 'HDMI Port Repair' }
    expect(samePriceDevice(q, 'Sony', 'PlayStation 5', 'Console')).toBe(true)
    expect(samePriceDevice(q, 'Sony', 'PlayStation 5 Slim', 'Console')).toBe(false)
  })
  it('recognises an iPad generation without fuzzy matching a different model', () => {
    expect(normalisePriceModel('iPad 9th generation', 'Apple')).toBe('ipad 9')
    expect(samePriceDevice({ ...query, deviceType: 'tablet', model: 'iPad 9' }, 'Apple', 'iPad 9th generation', 'Tablet')).toBe(true)
  })
  it('matches Samsung models with brand prefixes but keeps the device category', () => {
    const q = { ...query, make: 'Samsung', model: 'Samsung Galaxy A15' }
    expect(samePriceDevice(q, 'Samsung Galaxy', 'A15', 'Phone')).toBe(true)
    expect(samePriceDevice(q, 'Samsung Galaxy Tab', 'A15', 'Tablet')).toBe(false)
  })
  it('keeps Plus models separate from the base model when staff type a +', () => {
    const q = { ...query, make: 'Samsung', model: 'Galaxy S24+' }
    expect(samePriceDevice(q, 'Samsung Galaxy', 'S24 Plus', 'Phone')).toBe(true)
    expect(samePriceDevice(q, 'Samsung Galaxy', 'S24', 'Phone')).toBe(false)
  })
  it.each([
    ['Motorola', 'Moto G22', 'Motorola Moto', 'G22', 'phone'],
    ['Sony', 'Xperia 10 VI', 'Sony Xperia', 'Xperia 10 VI', 'phone'],
    ['Nokia', 'Nokia G22', 'Nokia / HMD', 'Nokia G22', 'phone'],
    ['Xiaomi', 'Redmi Note 13', 'Xiaomi / Redmi', 'Redmi Note 13', 'phone'],
    ['Nintendo Switch', 'Switch OLED', 'Nintendo', 'Switch OLED', 'console'],
    ['Amazon', 'Fire HD 10', 'Amazon Fire', 'Fire HD 10', 'tablet'],
    ['Lenovo', 'Tab M10', 'Lenovo Tab', 'M10', 'tablet'],
  ])('recognises the website brand spelling for %s %s', (make, model, websiteMake, websiteModel, deviceType) => {
    expect(samePriceDevice({ ...query, make, model, deviceType }, websiteMake, websiteModel, deviceType)).toBe(true)
  })
  it('keeps charging-port cleaning and replacement separate', () => {
    expect(priceRepairKind('Charging Port Service')).not.toBe(priceRepairKind('Charging port replacement'))
    expect(priceRepairKind('Port service')).toBe(priceRepairKind('Charging Port Service'))
  })
  it('does not substitute a rear housing price for back glass or a different component repair', () => {
    expect(priceRepairKind('Back Glass Replacement')).not.toBe(priceRepairKind('Rear housing replacement'))
    expect(priceRepairKind('Camera replacement')).not.toBe(priceRepairKind('Microphone repair'))
    expect(priceRepairKind('Front camera replacement')).not.toBe(priceRepairKind('Rear camera replacement'))
  })
  it.each(['Screen and battery', 'Screen + water damage', 'Battery supplied', 'Screen and camera repair', 'Discount screen'])('rejects an incomparable repair: %s', issue => {
    expect(historicalPriceOptions(query, [{ ...job, issue }], now)).toEqual([])
  })
  it('does not invent prices from zero, missing, disabled or add-on catalogue entries', () => {
    expect(websitePriceOptions(query, [{ ...quote, customerPriceGbp: 0 }, { ...quote, customerPriceGbp: null }, { ...quote, enabled: false }, { ...quote, priceType: 'add_on' }])).toEqual([])
  })
  it('labels a diagnostic charge as diagnosis only', () => {
    const result = websitePriceOptions({ ...query, issue: 'Diagnostics' }, [{ ...quote, repair: 'Diagnostic / first 30 minutes', customerPriceGbp: 40, priceType: 'diagnostic' }])
    expect(result[0].detail).toContain('Initial diagnosis only')
  })
  it.each([
    { price_total: 0 }, { price_total: -5 }, { price_total: null }, { price_total: 'bad' },
    { is_warranty: true }, { status: 'CANCELLED' }, { status: 'RECEIVED' },
    { created_at: '2025-01-01' }, { created_at: 'invalid' }, { customer_name: 'SMS test' },
    { additional_issues: ['battery'] }, { repair_outcome: 'unrepairable' },
    { device_model: 'iPhone 12 Pro' }, { device_type: 'tablet' },
  ])('excludes unsuitable previous jobs: %o', patch => {
    expect(historicalPriceOptions(query, [{ ...job, ...patch }], now)).toEqual([])
  })
  it('groups previous charges and dates without exposing customer details', () => {
    const result = historicalPriceOptions(query, [{ ...job, customer_name: 'Private name', customer_phone: 'Private number' }, { ...job, created_at: '2026-11-01' }, { ...job, price_total: 80, created_at: '2026-10-01' }], now)
    expect(result.map(x => [x.price, x.count])).toEqual([[70, 2], [80, 1]])
    expect(result[0].lastUsed).toBe(job.created_at)
    expect(JSON.stringify(result)).not.toContain('Private')
  })
  it('allows old unspecified makes only when the model identifies the brand', () => {
    expect(historicalPriceOptions(query, [{ ...job, device_make: 'Unspecified' }], now)).toHaveLength(1)
    expect(historicalPriceOptions(query, [{ ...job, device_type: 'Phones' }], now)).toHaveLength(1)
    expect(samePriceDevice({ ...query, make: 'Samsung', model: 'A15' }, 'Unknown', 'A15')).toBe(false)
  })
})
