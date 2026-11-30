import { NextRequest, NextResponse } from 'next/server'
import { requireStaffUser } from '@/lib/api-auth'
import { createServiceClient } from '@/lib/resilience'
export const dynamic = 'force-dynamic'
export async function POST(request: NextRequest) {
  const { response } = await requireStaffUser(request)
  if (response) return response
  let body: any
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400 }) }
  if (!body || typeof body !== 'object' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(body.id || '') || (body.updated_at != null && !Number.isFinite(Date.parse(body.updated_at)))) return NextResponse.json({ error: 'Invalid enquiry' }, { status: 400 })
  const db = createServiceClient()
  const now = new Date().toISOString()
  let query = db.from('enquiries').update({ staff_handled_at: now, updated_at: now }).eq('id', body.id).is('staff_handled_at', null)
  query = body.updated_at ? query.eq('updated_at', body.updated_at) : query.is('updated_at', null)
  const { data, error } = await query.select('id').maybeSingle()
  if (error) return NextResponse.json({ error: 'Could not mark dealt with' }, { status: 500 })
  if (!data) return NextResponse.json({ error: 'This enquiry has changed. Review the latest update first.' }, { status: 409 })
  return NextResponse.json({ id: data.id, acknowledged: true })
}
