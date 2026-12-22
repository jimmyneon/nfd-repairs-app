import { NextRequest, NextResponse } from 'next/server'
import { workStaff } from '@/lib/work-log-server'
import { validWorkId, workHeaders } from '@/lib/job-work-log'
import { DIAGNOSTIC_STAGES, isDiagnosticStage } from '@/lib/advanced-diagnostics'

export const dynamic = 'force-dynamic'
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: workHeaders })
const timestamp = (s: unknown): s is string => typeof s === 'string' && Number.isFinite(Date.parse(s))

export async function POST(request: NextRequest, { params }: { params: { jobId: string } }) {
  try {
    const auth = await workStaff(request)
    if (auth.response) return auth.response
    if (!validWorkId(params.jobId)) return reply({ error: 'Invalid job' }, 400)
    const body = await request.json()
    if (body.action === 'resolve_stop') {
      if (!timestamp(body.expectedRequestAt)) return reply({ error: 'Invalid request' }, 400)
      const { data, error } = await auth.db!.rpc('resolve_diagnostic_stop', {
        p_job_id: params.jobId, p_expected_request_at: body.expectedRequestAt,
      })
      if (error) throw error
      return data === 'ok' ? reply({ success: true }) : reply({ error: 'The request changed. Refresh the repair and try again.' }, 409)
    }
    const stage: unknown = body.stage
    if (body.action !== 'publish' || !isDiagnosticStage(stage) ||
      typeof body.note !== 'string' || !body.note.trim() || body.note.length > 5000 ||
      !validWorkId(body.requestId) || (body.expectedStatusChangedAt !== null && !timestamp(body.expectedStatusChangedAt))) {
      return reply({ error: 'Choose a diagnostic stage and enter a customer-facing update.' }, 400)
    }
    const reviewBy = body.reviewBy ?? null
    if (reviewBy !== null && (typeof reviewBy !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(reviewBy) || !Number.isFinite(Date.parse(reviewBy)) || new Date(reviewBy).toISOString().slice(0, 10) !== reviewBy))
      return reply({ error: 'Enter a valid extended review date.' }, 400)
    const { data, error } = await auth.db!.rpc('save_advanced_diagnostic_update', {
      p_job_id: params.jobId,
      p_expected_status_changed_at: body.expectedStatusChangedAt,
      p_stage: stage,
      p_body: `${DIAGNOSTIC_STAGES[stage]}\n${body.note.trim()}${reviewBy ? `\nAgreed extended review date: ${new Date(reviewBy).toLocaleDateString('en-GB', {timeZone: 'Europe/London'})}` : ''}`,
      p_author: auth.user!.email!,
      p_request_id: body.requestId,
      p_review_by: reviewBy,
    })
    if (error) throw error
    if (data === 'ok') return reply({ success: true })
    if (data === 'invalid_review') return reply({ error: 'The agreed extension must be after the current decision date and today.' }, 400)
    if (data === 'stop_pending') return reply({ error: 'The customer has requested an end to diagnostics. Handle their request before continuing.' }, 409)
    if (data === 'not_found') return reply({ error: 'Repair not found' }, 404)
    return reply({ error: 'This repair is no longer in the same diagnostic stage. Refresh and try again.' }, 409)
  } catch {
    return reply({ error: 'Could not save the diagnostic change. Please try again.' }, 503)
  }
}
