import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient, supabaseRetry } from '@/lib/resilience'
import crypto from 'crypto'
import { checkRateLimit, getClientIP } from '@/lib/rate-limit'
import { isTrackingLinkExpired } from '@/lib/job-utils'

export async function POST(request: NextRequest) {
  try {
    const ip = getClientIP(request)
    const rl = await checkRateLimit(ip, 'tracking:view', 30)
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
    }

    const body = await request.json().catch(() => null)
    const trackingToken = body?.trackingToken

    // A job ID alone is not authority to write activity or read visit counts.
    if (typeof trackingToken !== 'string' || trackingToken.length < 10 || trackingToken.length > 64) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 400 })
    }

    const supabase = createServiceClient()

    const { data: job, error: jobError }: any = await supabaseRetry(() =>
      supabase
        .from('jobs')
        .select('id, status, tracking_link_expires_at')
        .eq('tracking_token', trackingToken)
        .maybeSingle()
    )
    if (jobError) throw jobError
    if (!job) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    }
    if (isTrackingLinkExpired(job.tracking_link_expires_at, job.status)) {
      return NextResponse.json({ error: 'Tracking link expired' }, { status: 410 })
    }
    const resolvedJobId = job.id

    // Preserve the existing user agent and hashed IP fields; never store raw IP.
    const userAgent = request.headers.get('user-agent') || ''
    const ipHash = ip !== 'unknown'
      ? crypto.createHash('sha256').update(ip).digest('hex').substring(0, 16)
      : null

    // Insert page view
    const { error: insertError }: any = await supabaseRetry(() =>
      supabase.from('tracking_page_views').insert({
        job_id: resolvedJobId,
        viewed_at: new Date().toISOString(),
        user_agent: userAgent.substring(0, 200),
        ip_hash: ipHash,
      })
    )
    if (insertError) throw insertError

    // Get visit counts for response
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()

    const [{ count: totalVisits }, { count: visitsLastHour }, { count: visitsLast24h }]: any = await Promise.all([
      supabaseRetry(() => supabase.from('tracking_page_views').select('*', { count: 'exact', head: true }).eq('job_id', resolvedJobId)),
      supabaseRetry(() => supabase.from('tracking_page_views').select('*', { count: 'exact', head: true }).eq('job_id', resolvedJobId).gte('viewed_at', oneHourAgo)),
      supabaseRetry(() => supabase.from('tracking_page_views').select('*', { count: 'exact', head: true }).eq('job_id', resolvedJobId).gte('viewed_at', twentyFourHoursAgo)),
    ])

    return NextResponse.json({
      success: true,
      totalVisits: totalVisits || 0,
      visitsLastHour: visitsLastHour || 0,
      visitsLast24h: visitsLast24h || 0,
    })
  } catch (error) {
    console.error('Error logging page view:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
