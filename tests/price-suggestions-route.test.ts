import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
const mocks = vi.hoisted(() => ({ authorised: true, historyError: false, websiteError: false, dbCalls: 0, rows: [] as any[] }))
vi.mock('@/lib/api-auth', () => ({ requireStaffUser: async () => ({ response: mocks.authorised ? null : NextResponse.json({}, { status: 401 }) }) }))
vi.mock('@/lib/resilience', () => ({
  fetchWithTimeout: async () => { if (mocks.websiteError) throw Error('Offline'); return { ok: true, json: async () => ({ quotes: [{ deviceType: 'Phone', brand: 'Apple', model: 'iPhone 12', repair: 'Battery replacement', customerPriceGbp: 55, priceType: 'fixed', enabled: true }] }) } },
  createServiceClient: () => ({ from: () => { mocks.dbCalls++; const q: any = { select: () => q, in: () => q, gt: () => q, gte: () => q, order: () => q, limit: () => q, abortSignal: async () => ({ data: mocks.rows, error: mocks.historyError ? {} : null }) }; return q } }),
}))
const request = (search = '?deviceType=phone&make=Apple&model=iPhone+12&issue=Battery+Replacement') => new NextRequest('http://localhost/api/jobs/price-suggestions' + search)
beforeEach(() => { vi.resetModules(); mocks.authorised = true; mocks.historyError = false; mocks.websiteError = false; mocks.dbCalls = 0; mocks.rows = [] })
describe('staff price suggestion API', () => {
  it('requires sign-in before fetching either source', async () => {
    mocks.authorised = false
    const { GET } = await import('@/app/api/jobs/price-suggestions/route')
    expect((await GET(request())).status).toBe(401); expect(mocks.dbCalls).toBe(0)
  })
  it('rejects incomplete and excessive input', async () => {
    const { GET } = await import('@/app/api/jobs/price-suggestions/route')
    expect((await GET(request('?model=12'))).status).toBe(400)
    expect((await GET(request('?deviceType=phone&make=Apple&issue=Battery&model=' + 'x'.repeat(151)))).status).toBe(400)
    expect(mocks.dbCalls).toBe(0)
  })
  it('returns independently available sources and does not publicly cache history', async () => {
    mocks.historyError = true
    const { GET } = await import('@/app/api/jobs/price-suggestions/route')
    const response = await GET(request()), body = await response.json()
    expect(body.website[0].price).toBe(55); expect(body.historyUnavailable).toBe(true)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  })
  it('returns history when the website fails without customer identities', async () => {
    mocks.websiteError = true
    mocks.rows = [{ device_model: 'iPhone 12', device_make: 'Apple', device_type: 'phone', issue: 'Battery', price_total: 50, status: 'COMPLETED', created_at: new Date().toISOString(), customer_name: 'Private customer' }]
    const { GET } = await import('@/app/api/jobs/price-suggestions/route')
    const body = await (await GET(request())).json()
    expect(body.websiteUnavailable).toBe(true); expect(body.history[0].price).toBe(50)
    expect(JSON.stringify(body)).not.toContain('Private customer')
  })
})
