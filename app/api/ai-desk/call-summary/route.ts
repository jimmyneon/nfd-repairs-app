import { NextRequest, NextResponse } from 'next/server'
import { requireStaffOrCron } from '@/lib/api-auth'
import { phoneLookupVariants } from '@/lib/phone-lookup'
import { recordStaffCallAlert } from '@/lib/staff-call-alert'
import { createServiceClient } from '@/lib/resilience'

export const dynamic = 'force-dynamic'

/**
 * POST /api/ai-desk/call-summary
 *
 * Attaches a completed AI call's summary + transcript to the repair or
 * enquiry it belongs to, so the conversation is visible in the app where
 * staff already look. Resolves the target by explicit ref, else the most
 * recent open job/enquiry for the caller's number (the enquiry a call just
 * filed is always the newest candidate). NOTE plus a staff alert, controlled in notification settings.
 *
 * Body: { phone?, ref?, summary, transcript?, durationSeconds?, outcome? }
 */

const TRANSCRIPT_CAP = 4000

export async function POST(request: NextRequest) {
  const authResponse = await requireStaffOrCron(request)
  if (authResponse) return authResponse

  try {
    const body = await request.json().catch(() => ({}))
    const phone = typeof body.phone === 'string' ? body.phone.trim() : ''
    const ref = typeof body.ref === 'string' ? body.ref.trim().toUpperCase() : ''
    const summary = typeof body.summary === 'string' ? body.summary.trim() : ''
    const transcript = typeof body.transcript === 'string' ? body.transcript.slice(0, TRANSCRIPT_CAP) : ''
    const durationSeconds = Number(body.durationSeconds) || 0

    if (!summary && !transcript) {
      return NextResponse.json({ error: 'Provide summary or transcript' }, { status: 400 })
    }
    

    const supabase = createServiceClient()
    const identity = typeof body.callId === 'string' && body.callId.length <= 128 ? body.callId : JSON.stringify([phone, ref, summary, transcript, durationSeconds])
    const notify = (url: string, jobId?: string) => recordStaffCallAlert(supabase, {
      identity, type: 'CALL_SUMMARY', title: 'AI receptionist call summary',
      body: 'Open the repair app to see the call outcome.', detail: (phone ? phone + ' — ' : '') + (summary || transcript),
      url, jobId,
    })
    const stamp = new Date().toLocaleString('en-GB', { timeZone: 'Europe/London' })
    const dur = durationSeconds >= 60
      ? `${Math.floor(durationSeconds / 60)}m${durationSeconds % 60 ? ` ${durationSeconds % 60}s` : ''}`
      : `${durationSeconds}s`
    const noteLine = [
      `[AI Call ${stamp} — ${dur}] ${summary}`.trim(),
      transcript ? `\n--- Transcript ---\n${transcript}` : '',
    ].join('')

    // Explicit ref wins; otherwise the newest open record for the number.
    if (ref.startsWith('NFD-')) {
      const { data: job } = await supabase.from('jobs')
        .select('id').eq('job_ref', ref).maybeSingle()
      if (!job) return NextResponse.json({ error: `Job ${ref} not found`, attached: false }, { status: 404 })
      const { error } = await supabase.from('job_events').insert({
        job_id: job.id, type: 'NOTE', message: noteLine,
      } as never)
      if (error) throw error
      await notify('/app/jobs/' + job.id, job.id)
      console.log(`[ai-desk] call-summary → job ${ref}`)
      return NextResponse.json({ attached: true, ref })
    }
    if (ref.startsWith('ENQ-')) {
      const { data: enquiry } = await supabase.from('enquiries')
        .select('id, staff_notes').eq('enquiry_ref', ref).maybeSingle()
      if (!enquiry) return NextResponse.json({ error: `Enquiry ${ref} not found`, attached: false }, { status: 404 })
      const prev = enquiry.staff_notes ? `${enquiry.staff_notes}\n` : ''
      const { error } = await supabase.from('enquiries')
        .update({ staff_notes: `${prev}${noteLine}`, updated_at: new Date().toISOString() })
        .eq('id', enquiry.id)
      if (error) throw error
      await notify('/app/enquiries?ref=' + encodeURIComponent(ref))
      console.log(`[ai-desk] call-summary → enquiry ${ref}`)
      return NextResponse.json({ attached: true, ref })
    }

    // Phone-only: attach to the newest open job, else newest open enquiry.
    if (!phone) {
      await notify('/app/notifications')
      return NextResponse.json({ attached: false, reason: 'no_match' })
    }
    const variants = phoneLookupVariants(phone)
    const { data: jobs } = await supabase.from('jobs')
      .select('id, job_ref')
      .in('customer_phone', variants)
      .not('status', 'in', '("COMPLETED","COLLECTED","CANCELLED")')
      .order('created_at', { ascending: false }).limit(1)
    if (jobs?.[0]) {
      const { error } = await supabase.from('job_events').insert({
        job_id: jobs[0].id, type: 'NOTE', message: noteLine,
      } as never)
      if (error) throw error
      await notify('/app/jobs/' + jobs[0].id, jobs[0].id)
      console.log(`[ai-desk] call-summary → job ${jobs[0].job_ref} (phone match)`)
      return NextResponse.json({ attached: true, ref: jobs[0].job_ref })
    }

    const { data: enquiries } = await supabase.from('enquiries')
      .select('id, enquiry_ref, staff_notes')
      .in('customer_phone', variants)
      .neq('status', 'converted')
      .order('created_at', { ascending: false }).limit(1)
    if (enquiries?.[0]) {
      const e = enquiries[0]
      const prev = e.staff_notes ? `${e.staff_notes}\n` : ''
      const { error } = await supabase.from('enquiries')
        .update({ staff_notes: `${prev}${noteLine}`, updated_at: new Date().toISOString() })
        .eq('id', e.id)
      if (error) throw error
      await notify('/app/enquiries?ref=' + encodeURIComponent(e.enquiry_ref))
      console.log(`[ai-desk] call-summary → enquiry ${e.enquiry_ref} (phone match)`)
      return NextResponse.json({ attached: true, ref: e.enquiry_ref })
    }

    // No matching repair: retain the summary in the staff notifications inbox.
    await notify('/app/notifications')
    return NextResponse.json({ attached: false, reason: 'no_match' })
  } catch (err) {
    console.error('[ai-desk] call-summary error:', err)
    return NextResponse.json({ error: 'Failed to attach call summary', attached: false }, { status: 500 })
  }
}
