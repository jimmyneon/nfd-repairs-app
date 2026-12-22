import { isPostalRepair } from '@/lib/postal-repair'
import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { checkRateLimit, getClientIP } from '@/lib/rate-limit'
import {
  WORK_FIELDS,
  publicWorkEntry,
  validWorkId,
  workHeaders,
} from '@/lib/job-work-log'
import { workPhotoResponse } from '@/lib/work-log-server'
export const dynamic = 'force-dynamic'
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: workHeaders })
export async function GET(
  request: NextRequest,
  { params }: { params: { token: string } },
) {
  if (!params.token || params.token.length < 10 || params.token.length > 64)
    return reply({ error: 'Invalid tracking link' }, 400)
  if (
    !(await checkRateLimit(getClientIP(request), 'tracking:work-log', 60))
      .allowed
  )
    return reply({ error: 'Please try again shortly' }, 429)
  try {
    const db = createServiceClient(),
      { data: job, error } = await db
        .from('jobs')
        .select('id,source')
        .eq('tracking_token', params.token)
        .maybeSingle()
    if (error) throw error
    if (!job) return reply({ error: 'Tracking link not found' }, 404)
    const photo = request.nextUrl.searchParams.get('photo')
    if (isPostalRepair(job)) return photo ? reply({ error: 'Photo not found' }, 404) : reply({ entries: [] })
    let query = db
      .from('job_work_entries')
      .select(WORK_FIELDS)
      .eq('job_id', job.id)
      .not('published_at', 'is', null)
    if (photo) {
      if (!validWorkId(photo)) return reply({ error: 'Invalid photo' }, 400)
      const { data, error } = await query.eq('id', photo).maybeSingle()
      if (error) throw error
      return data?.photo_path
        ? workPhotoResponse(db, job.id, data.photo_path)
        : reply({ error: 'Photo not found' }, 404)
    }
    const { data, error: loadError } = await query.order('published_at', {
      ascending: false,
    })
    if (loadError) throw loadError
    return reply({
      entries: (data || []).map((row) =>
        publicWorkEntry(row, `/api/tracking/${params.token}/work-log`),
      ),
    })
  } catch {
    return reply(
      {
        error: 'Repair updates could not be loaded. Please refresh or text us.',
      },
      503,
    )
  }
}
