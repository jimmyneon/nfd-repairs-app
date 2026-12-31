import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { sendStaffWebPush } from '@/lib/staff-web-push'

export const dynamic = 'force-dynamic'

// Service-to-service alerts from the HDMI site. Shared-secret protected.
export async function POST(request: NextRequest) {
  const secret = process.env.HDMI_STAFF_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  }
  const { title, body, url } = await request.json().catch(() => ({}))
  if (typeof title !== 'string' || typeof body !== 'string' || !title || !body) {
    return NextResponse.json({ error: 'Missing title or body' }, { status: 400 })
  }
  if (!process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) {
    return NextResponse.json({ error: 'Push not configured' }, { status: 503 })
  }

  const result = await sendStaffWebPush(createServiceClient(), {
    title, body, url: typeof url === 'string' ? url : '/app/jobs', type: 'HDMI_ALERT',
  })
  return NextResponse.json(result, { status: result.sent > 0 || result.suppressed ? 200 : 503 })
}
