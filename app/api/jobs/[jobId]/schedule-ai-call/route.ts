import { isPostalRepair, POSTAL_CONTACT_MESSAGE } from '@/lib/postal-repair'
import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { requireStaffUser } from '@/lib/api-auth'
import {
  isUkLandline,
  normaliseUkContactNumber,
  landlineConsentMessage,
  isLandlineCallPurpose,
} from '@/lib/landline-contact'

export const dynamic = 'force-dynamic'

import {
  readQueue,
  writeQueue,
  type ScheduledAiCall,
} from '@/lib/ai-call-schedule'

// Convert a Europe/London wall-clock time to the matching UTC instant —
// correct across BST/GMT by measuring London's offset at that moment.
function londonWallToUtc(
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
): string {
  const wanted = Date.UTC(y, mo - 1, d, h, mi)
  const shown = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/London',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
      .formatToParts(new Date(wanted))
      .map((p) => [p.type, p.value]),
  )
  const shownAsUtc = Date.UTC(
    Number(shown.year),
    Number(shown.month) - 1,
    Number(shown.day),
    Number(shown.hour) % 24,
    Number(shown.minute),
  )
  return new Date(wanted + (wanted - shownAsUtc)).toISOString()
}

// Tomorrow at a fixed UK clock time (Europe/London).
function tomorrowUK(hour: number, minute = 0): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/London',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .formatToParts(new Date(Date.now() + 24 * 60 * 60 * 1000))
      .map((p) => [p.type, p.value]),
  )
  return londonWallToUtc(
    Number(parts.year),
    Number(parts.month),
    Number(parts.day),
    hour,
    minute,
  )
}

// GET — pending scheduled calls for this job.
export async function GET(
  request: NextRequest,
  { params }: { params: { jobId: string } },
) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse
  const db = createServiceClient()
  const calls = (await readQueue(db)).filter((c) => c.job_id === params.jobId)
  return NextResponse.json({ calls })
}

// POST — schedule a call. Body: { when: 'in_1h'|'in_2h'|'tomorrow_9'|'tomorrow_14', call: <same payload as /api/ai-desk/outbound-call> }
export async function POST(
  request: NextRequest,
  { params }: { params: { jobId: string } },
) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse
  try {
    const { when, call } = await request.json()
    if (!call || typeof call !== 'object')
      throw Error('Missing call details.')

    const db = createServiceClient() as any
    const { data: job, error } = await db
      .from('jobs')
      .select('customer_phone,status,source')
      .eq('id', params.jobId)
      .maybeSingle()
    if (error || !job) throw Error('Repair job not found')
    if (isPostalRepair(job)) return NextResponse.json({ error: POSTAL_CONTACT_MESSAGE }, { status: 409 })

    // Same rules as placing the call now — landlines need recorded consent
    // and only diagnostic/collection purposes.
    if (
      isUkLandline(job.customer_phone) ||
      isUkLandline(typeof call.to === 'string' ? call.to : null)
    ) {
      if (
        typeof call.to !== 'string' ||
        normaliseUkContactNumber(call.to) !==
          normaliseUkContactNumber(job.customer_phone)
      )
        throw Error('Call destination must match the booked home phone')
      if (!isLandlineCallPurpose(call.purpose))
        throw Error(
          'Home phone calls are limited to diagnostic results and collection',
        )
      if (call.purpose === 'collection_chase' && job.status !== 'READY_TO_COLLECT')
        throw Error('Device is not ready for collection')
      const { data: consent } = await db
        .from('job_events')
        .select('id')
        .eq('job_id', params.jobId)
        .eq('type', 'SYSTEM')
        .eq('message', landlineConsentMessage(job.customer_phone))
        .limit(1)
      if (!consent?.length)
        throw Error('No consent recorded for Alex to call this home phone')
    }
    call.jobId = params.jobId

    const now = Date.now()
    let callAt: number
    switch (when) {
      case 'in_1h':
        callAt = now + 60 * 60 * 1000
        break
      case 'in_2h':
        callAt = now + 2 * 60 * 60 * 1000
        break
      case 'tomorrow_9':
        callAt = Date.parse(tomorrowUK(9, 30))
        break
      case 'tomorrow_14':
        callAt = Date.parse(tomorrowUK(14, 0))
        break
      default:
        throw Error('Choose when Alex should call.')
    }
    if (!callAt || callAt <= now || callAt > now + 7 * 24 * 60 * 60 * 1000)
      throw Error('Call time must be within the next week.')

    const entry: ScheduledAiCall = {
      id: crypto.randomUUID(),
      job_id: params.jobId,
      call_at: new Date(callAt).toISOString(),
      body: call,
      created_at: new Date().toISOString(),
    }
    const queue = await readQueue(db)
    queue.push(entry)
    await writeQueue(db, queue)

    await db.from('job_events').insert({
      job_id: params.jobId,
      type: 'SYSTEM',
      message: `AI call scheduled for ${new Date(callAt).toLocaleString('en-GB', { timeZone: 'Europe/London', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} (${call.purpose || 'call'})`,
    })
    return NextResponse.json({ ok: true, call: entry })
  } catch (e) {
    return NextResponse.json(
      { error: (e as Error).message },
      { status: 400 },
    )
  }
}

// DELETE — cancel a pending scheduled call. Body: { id }
export async function DELETE(
  request: NextRequest,
  { params }: { params: { jobId: string } },
) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse
  const { id } = await request.json()
  const db = createServiceClient()
  const queue = await readQueue(db)
  await writeQueue(
    db,
    queue.filter((c) => !(c.id === id && c.job_id === params.jobId)),
  )
  await db.from('job_events').insert({
    job_id: params.jobId,
    type: 'SYSTEM',
    message: 'Scheduled AI call cancelled',
  })
  return NextResponse.json({ ok: true })
}
