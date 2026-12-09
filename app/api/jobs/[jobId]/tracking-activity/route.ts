import { NextRequest, NextResponse } from 'next/server'
import { requireStaffUser } from '@/lib/api-auth'
import { createServiceClient } from '@/lib/resilience'
import { JOB_STATUS_LABELS } from '@/lib/constants'
import { buildTrackingActivity } from '@/lib/tracking-activity'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }

/** Staff-only read. Viewing or refreshing this log never records a visit. */
export async function GET(request: NextRequest, { params }: { params: { jobId: string } }) {
  const { response } = await requireStaffUser(request)
  if (response) return response

  try {
    const db = createServiceClient()
    const { data: job, error: jobError } = await db.from('jobs')
      .select('id, status, created_at, status_changed_at').eq('id', params.jobId).maybeSingle()
    if (jobError) throw jobError
    if (!job) return NextResponse.json({ error: 'Job not found' }, { status: 404, headers })

    const lastUpdateAt = job.status_changed_at || job.created_at
    const results = await Promise.all([
      db.from('tracking_page_views').select('id, viewed_at, user_agent')
        .eq('job_id', job.id).order('viewed_at', { ascending: false }).limit(100),
      db.from('job_events').select('id, created_at, message').eq('job_id', job.id)
        .eq('type', 'STATUS_CHANGE').order('created_at', { ascending: false }).limit(50),
      db.from('tracking_page_views').select('*', { count: 'exact', head: true }).eq('job_id', job.id),
      db.from('tracking_page_views').select('*', { count: 'exact', head: true }).eq('job_id', job.id)
        .gte('viewed_at', new Date(Date.now() - 86400000).toISOString()),
      db.from('tracking_page_views').select('*', { count: 'exact', head: true }).eq('job_id', job.id)
        .gte('viewed_at', lastUpdateAt),
    ])
    for (const result of results) if (result.error) throw result.error
    const [views, events, total, recent, sinceUpdate] = results

    return NextResponse.json({
      entries: buildTrackingActivity(views.data || [], events.data || [], lastUpdateAt,
        JOB_STATUS_LABELS[job.status as keyof typeof JOB_STATUS_LABELS] || job.status),
      totalVisits: total.count || 0,
      visitsLast24h: recent.count || 0,
      viewsSinceUpdate: sinceUpdate.count || 0,
      lastVisitAt: views.data?.[0]?.viewed_at || null,
      lastUpdateAt,
    }, { headers })
  } catch (error) {
    console.error('[tracking activity] Could not load activity:', error)
    return NextResponse.json({ error: 'Could not load tracking activity. Please try again.' }, { status: 500, headers })
  }
}
