import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { requireStaffUser } from '@/lib/api-auth'
import { sendStaffWebPush } from '@/lib/staff-web-push'
export async function POST(request: NextRequest) {
  const { response, user } = await requireStaffUser(request)
  if (response || !user) return response || NextResponse.json({ error: 'Sign in required' }, { status: 401 })
  const { title, body, url, jobId, type } = await request.json().catch(() => ({}))
  if (typeof title !== 'string' || typeof body !== 'string' || !title || !body) return NextResponse.json({ error: 'Missing title or body' }, { status: 400 })
  const result = await sendStaffWebPush(createServiceClient(), { title, body, url: typeof url === 'string' ? url : '/app/notifications', jobId: typeof jobId === 'string' ? jobId : undefined, type: typeof type === 'string' ? type : 'JOB_UPDATE' })
  return NextResponse.json({ success: result.sent > 0 || result.suppressed, ...result }, { status: result.sent > 0 || result.suppressed ? 200 : 503 })
}
