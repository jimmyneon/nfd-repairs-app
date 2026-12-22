import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { checkRateLimit, getClientIP } from '@/lib/rate-limit'
import { workHeaders } from '@/lib/job-work-log'

export const dynamic = 'force-dynamic'
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: workHeaders })

export async function POST(request: NextRequest, { params }: { params: { token: string } }) {
  if (!params.token || params.token.length < 10 || params.token.length > 64)
    return reply({ error: 'Invalid tracking link' }, 400)
  if (!(await checkRateLimit(getClientIP(request), 'tracking:diagnostic-stop', 5)).allowed)
    return reply({ error: 'Please try again shortly.' }, 429)
  try {
    const body = await request.json()
    if (body.confirm !== true || (body.expectedStatusChangedAt !== null &&
      (typeof body.expectedStatusChangedAt !== 'string' || !Number.isFinite(Date.parse(body.expectedStatusChangedAt)))))
      return reply({ error: 'Please confirm your request.' }, 400)
    const { data, error } = await createServiceClient().rpc('request_diagnostic_stop', {
      p_token: params.token,
      p_expected_status_changed_at: body.expectedStatusChangedAt,
    })
    if (error) throw error
    if (data === 'ok') return reply({ success: true })
    if (data === 'not_found') return reply({ error: 'Tracking link not found' }, 404)
    return reply({ error: 'Diagnostics are no longer in progress. Refresh the tracking page for the latest status.' }, 409)
  } catch {
    return reply({ error: 'Your request could not be sent. Please try again.' }, 503)
  }
}
