import { NextRequest, NextResponse } from 'next/server'
import { requireStaffUser } from '@/lib/api-auth'
import { createServiceClient, fetchWithTimeout } from '@/lib/resilience'
import { historicalPriceOptions, RepairPriceQuery, websitePriceOptions } from '@/lib/price-suggestions'

export const dynamic = 'force-dynamic'
const CATALOGUE_URL = 'https://newforestdevicerepairs.co.uk/data/quote-catalogue.json'
async function catalogue(): Promise<any[]> {
  // The website owns these prices. Fetch on every lookup and bypass both
  // Next's data cache and shared HTTP caches; never reuse a ten-minute copy.
  const response = await fetchWithTimeout(CATALOGUE_URL, { cache: 'no-store', headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' } }, 8000)
  if (!response.ok) throw new Error('Catalogue unavailable')
  const data = await response.json()
  if (!Array.isArray(data.quotes)) throw new Error('Invalid catalogue')
  return data.quotes
}

export async function GET(request: NextRequest) {
  const { response } = await requireStaffUser(request)
  if (response) return response
  const params = request.nextUrl.searchParams
  const query: RepairPriceQuery = { deviceType: params.get('deviceType')?.trim() || '', make: params.get('make')?.trim() || '', model: params.get('model')?.trim() || '', issue: params.get('issue')?.trim() || '' }
  if (Object.values(query).some(v => !v || v.length > 150) || !['phone', 'tablet', 'laptop', 'desktop', 'console', 'watch', 'other'].includes(query.deviceType)) {
    return NextResponse.json({ error: 'Enter a device type, make, model and repair to check prices.' }, { status: 400 })
  }
  const since = new Date(Date.now() - 180 * 86400000).toISOString()
  const [website, history] = await Promise.allSettled([
    catalogue().then(quotes => websitePriceOptions(query, quotes)),
    (async () => {
      const { data, error } = await createServiceClient().from('jobs')
        .select('device_type,device_make,device_model,issue,price_total,created_at,status,is_warranty,additional_issues,repair_outcome,customer_name')
        .in('status', ['COMPLETED', 'COLLECTED']).gt('price_total', 0).gte('created_at', since)
        .order('created_at', { ascending: false }).limit(1000).abortSignal(AbortSignal.timeout(8000))
      if (error) throw new Error('History unavailable')
      return historicalPriceOptions(query, data || [])
    })(),
  ])
  return NextResponse.json({ website: website.status === 'fulfilled' ? website.value : [], history: history.status === 'fulfilled' ? history.value : [], websiteUnavailable: website.status === 'rejected', historyUnavailable: history.status === 'rejected' }, { headers: { 'Cache-Control': 'private, no-store' } })
}
