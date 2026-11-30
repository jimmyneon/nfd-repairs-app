import { NextRequest, NextResponse } from 'next/server'
import { requireCronSecret } from '@/lib/api-auth'
import { createServiceClient } from '@/lib/resilience'
import { runStaffQuoteReminders } from '@/lib/staff-quote-reminders'
export const dynamic = 'force-dynamic'
export const maxDuration = 60
export async function GET(request: NextRequest) {
  const denied = requireCronSecret(request)
  if (denied) return denied
  if (request.nextUrl.searchParams.get('dry_run') === '1') return NextResponse.json({ success: true, dry_run: true })
  try { return NextResponse.json({ success: true, ...await runStaffQuoteReminders(createServiceClient()) }, { headers: { 'Cache-Control': 'no-store' } }) }
  catch { return NextResponse.json({ error: 'Staff quote reminders could not be delivered; they will retry.' }, { status: 502 }) }
}
export const POST = GET
