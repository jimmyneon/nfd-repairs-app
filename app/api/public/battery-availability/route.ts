import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { batteryMatch, availability } from '@/lib/screen-availability'

export const dynamic = 'force-dynamic'
const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }

export async function GET(request: NextRequest) {
  const model = request.nextUrl.searchParams.get('model') || ''
  // All catalogue iPhone variants, including older 5c/5s/6s and SE generations.
  if (!/^iPhone (?:[0-9]{1,2}[ecs]?|X[RS]?|Air|SE \([123](?:st|nd|rd) generation\))(?: Pro Max| Pro| Plus| mini| Max)?$/i.test(model))
    return NextResponse.json({}, { headers, status: 400 })
  try {
    const db = createServiceClient()
    const items = await db.from('stock_items')
      .select('id,name,category,device_make,device_model,quantity,on_order')
      .eq('category', 'battery').eq('device_make', 'iPhone')
    if (items.error || !items.data) throw new Error('Stock unavailable')
    // Never disclose internal quantities or supplier details. Genuine Apple
    // batteries are sourced to order, regardless of the standard shelf stock.
    return NextResponse.json({
      aftermarket: availability(batteryMatch(items.data, model), {}),
      genuine: 'order',
    }, { headers })
  } catch {
    return NextResponse.json({}, { headers, status: 503 })
  }
}
