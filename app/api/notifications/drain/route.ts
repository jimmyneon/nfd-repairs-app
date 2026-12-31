import { NextRequest, NextResponse } from 'next/server'
import { requireCronSecret } from '@/lib/api-auth'
import { createServiceClient } from '@/lib/resilience'
import { sendStaffWebPush } from '@/lib/staff-web-push'

export const dynamic = 'force-dynamic'
export const maxDuration = 60
export async function POST(request: NextRequest) {
  const unauthorised = requireCronSecret(request)
  if (unauthorised) return unauthorised
  if (request.nextUrl.searchParams.get('dry_run') === '1') return NextResponse.json({ ok: true, dryRun: true })
  const db = createServiceClient()
  const { data: claims, error } = await db.rpc('claim_staff_push_outbox', { p_limit: 10 })
  if (error) return NextResponse.json({ error: 'Outbox unavailable' }, { status: 503 })
  const results = await Promise.all((claims || []).map(async (claim: { notification_id: string; attempts: number }) => {
    let outcome = 'failed'
    let done = false
    try {
      const { data: row, error: readError } = await db.from('notifications').select('id,type,title,body,job_id,link,is_read')
        .eq('id', claim.notification_id).maybeSingle()
      if (readError) throw readError
      if (!row || row.is_read) { outcome = 'already-read'; done = true }
      else {
        const ref = (String(row.title) + ' ' + String(row.body)).match(/\bENQ-[A-Z0-9-]+\b/i)?.[0]
        const url = row.link || (row.job_id ? '/app/jobs/' + row.job_id : ref ? '/app/enquiries?ref=' + encodeURIComponent(ref) : '/app/notifications')
        const labels: Record<string, string> = { INTAKE_COMPLETED: 'Customer intake completed', QUOTE_ACTION: 'Quote needs attention', QUOTE_OPTIONS_UPDATED: 'Quote options updated', QUOTE_APPROVED: 'Quote approved', QUOTE_ACCEPTED: 'Quote accepted', ENQUIRY_ACCEPTED: 'Enquiry accepted', PARTS_ARRIVED: 'Parts arrived', READY_TO_COLLECT: 'Repair ready to collect', QUOTE_DECLINED: 'Quote declined' }
        const push = await sendStaffWebPush(db, {
          type: row.type, title: labels[row.type] || 'Repair status updated',
          body: 'Open the repair or enquiry for details.', url, jobId: row.job_id || undefined,
          tag: 'notification-' + row.id,
        })
        outcome = push.sent > 0 ? 'accepted' : push.suppressed ? 'suppressed' : push.total === 0 ? 'no-active-device' : 'failed'
        done = outcome !== 'failed'
      }
    } catch { /* Lease/retry below. */ }
    const { error: finishError } = await db.from('staff_push_outbox').update({
      outcome, lease_until: null,
      ...(done || claim.attempts >= 3 ? { finished_at: new Date().toISOString() } : { next_attempt_at: new Date(Date.now() + 60000).toISOString() }),
    }).eq('notification_id', claim.notification_id).eq('attempts', claim.attempts)
    return finishError ? 'retry' : outcome
  }))
  return NextResponse.json({ ok: true, processed: results.length, results })
}
