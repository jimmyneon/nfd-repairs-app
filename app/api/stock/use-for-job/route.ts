import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { requireStaffUser } from '@/lib/api-auth'
import { applyJobStock } from '@/lib/stock-jobs'

export const dynamic = 'force-dynamic'

/**
 * POST /api/stock/use-for-job  { jobId, outcome?, itemId? }
 * Called when a confirmed device arrives or a job reaches Ready to Collect / Collected. Takes the matching
 * part off stock (once per job), or puts it back when collected unrepaired.
 * With itemId, staff picked the part manually on the job page — same dedupe.
 * Every change is written to the job's timeline.
 */
export async function POST(request: NextRequest) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse

  const body = await request.json().catch(() => null)
  const jobId = String(body?.jobId || '').trim()
  if (!jobId) return NextResponse.json({ error: 'jobId is required' }, { status: 400 })

  try {
    const result = await applyJobStock(createServiceClient(), jobId, body?.outcome ?? null, body?.itemId ?? null, body?.allocate === true ? 'allocation' : 'completion')
    return NextResponse.json(result)
  } catch (error: any) {
    console.error('[stock] use-for-job failed:', error)
    return NextResponse.json({ error: 'Could not update stock for job' }, { status: 500 })
  }
}
