import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { screenMatch, availability, screenHolds, londonDay } from '@/lib/screen-availability'

export const dynamic = 'force-dynamic'
const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }

export async function GET(request: NextRequest) {
  const model = request.nextUrl.searchParams.get('model') || ''
  if (!/^iPhone (?:[0-9]{1,2}e?|X[RS]?|Air|SE \([123](?:st|nd|rd) generation\))(?: Pro Max| Pro| Plus| mini| Max)?$/i.test(model))
    return NextResponse.json({}, { headers, status: 400 })
  try {
    const db = createServiceClient()
    const [items, held, setting] = await Promise.all([
      db.from('stock_items').select('id,name,category,device_make,device_model,quantity,on_order')
        .eq('category', 'screen').eq('device_make', 'iPhone'),
      screenHolds(db),
      db.from('admin_settings').select('value').eq('key', 'same_day_screens').maybeSingle(),
    ])
    if (items.error || !items.data) throw new Error('Stock unavailable')
    return NextResponse.json({
      lcd: availability(screenMatch(items.data, model, 'lcd'), held),
      oled: availability(screenMatch(items.data, model, 'oled'), held),
      sameDay: setting.data?.value === londonDay(),
    }, { headers })
  } catch {
    return NextResponse.json({}, { headers, status: 503 })
  }
}
