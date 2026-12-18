import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { requireStaffOrCron } from '@/lib/api-auth'
import { getAppUrl } from '@/lib/utils'
import { readQueue, writeQueue } from '@/lib/ai-call-schedule'

export const dynamic = 'force-dynamic'

// pg_cron POSTs here (see supabase/setup-ai-call-scheduler-cron.sql); GET is
// kept so the runner can also be triggered manually like the other cron routes.

// Cron — every 15 min. Fires scheduled AI calls by posting them through the
// normal /api/ai-desk/outbound-call route, so all of its rules (landline
// consent, purposes, hours gate, attempt caps) apply exactly as if a staff
// member had pressed the button at that moment.
export async function POST(request: NextRequest) {
  const authResponse = await requireStaffOrCron(request)
  if (authResponse) return authResponse
  try {
    const db = createServiceClient()
    const queue = await readQueue(db)
    if (!queue.length) return NextResponse.json({ fired: 0 })
    const now = Date.now()
    const due = queue.filter((c) => Date.parse(c.call_at) <= now)
    const keep = queue.filter((c) => Date.parse(c.call_at) > now)
    const results: { id: string; ok: boolean; detail: string }[] = []

    for (const entry of due) {
      try {
        const res = await fetch(`${getAppUrl()}/api/ai-desk/outbound-call`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${process.env.CRON_SECRET}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(entry.body),
          signal: AbortSignal.timeout(20000),
        })
        const data = await res.json().catch(() => ({}))
        const ok = res.ok && data.ok !== false
        const detail = ok
          ? 'placed'
          : (data.error || `HTTP ${res.status}`)
        results.push({ id: entry.id, ok, detail })
        await db.from('job_events').insert({
          job_id: entry.job_id,
          type: 'SYSTEM',
          message: ok
            ? `Scheduled AI call placed (${entry.body?.purpose || 'call'})`
            : `Scheduled AI call did not go through: ${String(detail).slice(0, 300)}`,
        })
        // A call that failed to place still leaves the queue — the failure is
        // on the job timeline for staff to retry by hand.
      } catch (e) {
        results.push({
          id: entry.id,
          ok: false,
          detail: (e as Error).message,
        })
      }
    }
    await writeQueue(db, keep)
    return NextResponse.json({ fired: results.length, results })
  } catch (e) {
    return NextResponse.json(
      { error: (e as Error).message },
      { status: 500 },
    )
  }
}

export const GET = POST
