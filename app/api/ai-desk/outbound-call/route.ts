import { isPostalRepair, POSTAL_CONTACT_MESSAGE } from '@/lib/postal-repair'
import { NextRequest, NextResponse } from 'next/server'
import { requireStaffOrCron } from '@/lib/api-auth'
import { createServiceClient } from '@/lib/resilience'
import { isUkLandline, normaliseUkContactNumber, landlineConsentMessage, isLandlineCallPurpose } from '@/lib/landline-contact'

export const dynamic = 'force-dynamic'

const DEFAULT_AI_DESK_URL = 'https://ai-desk-theta.vercel.app'

/**
 * Trigger an outbound AI call from Alex (AI Desk) for a personalised quote,
 * quote follow-up, diagnostic explanation, or collection chase.
 *
 * POST /api/ai-desk/outbound-call
 */
export async function POST(request: NextRequest) {
  const authResponse = await requireStaffOrCron(request)
  if (authResponse) return authResponse

  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  // Booked landline customers explicitly consent only to diagnostic and collection calls.
  // Keep existing pre-booking enquiry callbacks separate from repair-job contact.
  if (typeof body.jobId === 'string') {
    const supabase = createServiceClient() as any
    const { data: job, error } = await supabase.from('jobs').select('customer_phone,status,source').eq('id', body.jobId).maybeSingle()
    if (error || !job) return NextResponse.json({ error: 'Repair job not found' }, { status: 404 })
    if (isPostalRepair(job)) return NextResponse.json({ error: POSTAL_CONTACT_MESSAGE }, { status: 409 })
    if (isUkLandline(job.customer_phone) || isUkLandline(typeof body.to === 'string' ? body.to : null)) {
      if (typeof body.to !== 'string' || normaliseUkContactNumber(body.to) !== normaliseUkContactNumber(job.customer_phone)) {
        return NextResponse.json({ error: 'Call destination must match the booked home phone' }, { status: 400 })
      }
      if (!isLandlineCallPurpose(body.purpose)) {
        return NextResponse.json({ error: 'Home phone calls are limited to diagnostic results and collection' }, { status: 400 })
      }
      if (body.purpose === 'collection_chase' && job.status !== 'READY_TO_COLLECT') {
        return NextResponse.json({ error: 'Device is not ready for collection' }, { status: 400 })
      }
      const { data: consent, error: consentError } = await supabase.from('job_events').select('id')
        .eq('job_id', body.jobId).eq('type', 'SYSTEM').eq('message', landlineConsentMessage(job.customer_phone)).limit(1)
      if (consentError || !consent?.length) {
        return NextResponse.json({ error: 'No consent recorded for Alex to call this home phone' }, { status: 403 })
      }
    }
  }

  const baseUrl = (process.env.AI_DESK_URL || DEFAULT_AI_DESK_URL).replace(/\/+$/, '')
  const apiKey = process.env.AI_DESK_API_KEY || process.env.CRON_SECRET

  if (!apiKey) {
    return NextResponse.json(
      { error: 'AI_DESK_API_KEY or CRON_SECRET is not configured' },
      { status: 503 }
    )
  }

  try {
    const res = await fetch(`${baseUrl}/api/outbound/call`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    })

    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      return NextResponse.json(
        { error: (data as any)?.error || `AI Desk outbound call failed (${res.status})` },
        { status: res.status }
      )
    }

    return NextResponse.json({ ok: true, ...data })
  } catch (e: any) {
    console.error('[ai-desk/outbound-call] failed:', e)
    return NextResponse.json(
      { error: e?.message || 'Could not reach AI Desk to start outbound call' },
      { status: 502 }
    )
  }
}
