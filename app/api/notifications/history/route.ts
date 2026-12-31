import { NextRequest, NextResponse } from 'next/server'
import { requireStaffUser } from '@/lib/api-auth'
import { createServiceClient } from '@/lib/resilience'
import { isCheckinId } from '@/lib/booking-checkin'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
export async function GET(request: NextRequest) {
  const { user, response } = await requireStaffUser(request)
  if (response || !user) return response || NextResponse.json({ error: 'Sign in required' }, { status: 401 })
  const { data, error } = await createServiceClient().from('staff_push_delivery_log')
    .select('id,event_type,category,channel,status,error_code,created_at,displayed_at,opened_at')
    .or('user_id.is.null,user_id.eq.' + user.id).order('created_at', { ascending: false }).limit(60)
  if (error) return NextResponse.json({ error: 'Delivery history unavailable' }, { status: 503, headers })
  return NextResponse.json({ entries: data || [] }, { headers })
}
export async function POST(request: NextRequest) {
  const { user, response } = await requireStaffUser(request)
  if (response || !user) return response || NextResponse.json({ error: 'Sign in required' }, { status: 401 })
  const body = await request.json().catch(() => ({}))
  if (!isCheckinId(body.id) || !['displayed','opened'].includes(body.kind)) return NextResponse.json({ error: 'Invalid receipt' }, { status: 400, headers })
  const column = body.kind === 'displayed' ? 'displayed_at' : 'opened_at'
  const { error } = await createServiceClient().from('staff_push_delivery_log').update({ [column]: new Date().toISOString() })
    .eq('id', body.id).eq('user_id', user.id).eq('channel', 'web-push').is(column, null)
  return NextResponse.json({ ok: !error }, { status: error ? 503 : 200, headers })
}
