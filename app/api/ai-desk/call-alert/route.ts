import { NextRequest, NextResponse } from 'next/server'
import { requireCronSecret } from '@/lib/api-auth'
import { createServiceClient } from '@/lib/resilience'
import { recordStaffCallAlert } from '@/lib/staff-call-alert'
export const dynamic = 'force-dynamic'
export async function POST(request: NextRequest) {
  const auth = requireCronSecret(request)
  if (auth) return auth
  const input = await request.json().catch(() => ({}))
  if (typeof input.callId !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(input.callId)) return NextResponse.json({ error: 'Invalid call ID' }, { status: 400 })
  const phone = typeof input.phone === 'string' && /^\+?\d{7,15}$/.test(input.phone) ? input.phone : null
  const unavailable = input.unavailable === true
  const saved = await recordStaffCallAlert(createServiceClient(), {
    identity: input.callId, type: unavailable ? 'CALL_UNAVAILABLE' : 'CALL_INCOMING',
    title: unavailable ? 'AI receptionist unavailable' : 'Incoming call to Alex',
    body: phone ? 'Caller ending ' + phone.slice(-4) + (unavailable ? ' — review for callback.' : ' · AI receptionist') : 'Private or unknown caller',
    detail: (phone || 'Unknown caller') + (unavailable ? ' — receptionist unavailable, review for callback.' : ' — incoming call to AI receptionist.'),
    url: '/app/notifications',
  })
  return NextResponse.json({ saved }, { status: saved ? 200 : 503 })
}
