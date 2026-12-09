import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { checkRateLimit, getClientIP } from '@/lib/rate-limit'
/** Recipient opt-out never exposes or changes the owner's contact details. GET is read only. */
export async function POST(request: NextRequest, { params }: { params: { token: string } }) {
  const headers = { 'Cache-Control': 'private, no-store' }
  if (!/^[a-f\d]{64}$/i.test(params.token)) return NextResponse.json({ error: 'Invalid link' }, { status: 400, headers })
  if (!(await checkRateLimit(getClientIP(request), 'contact-unsubscribe', 10)).allowed) return NextResponse.json({ error: 'Please try again shortly' }, { status: 429, headers })
  const { error } = await createServiceClient().from('job_authorised_contacts').update({ receive_updates: false }).eq('unsubscribe_token', params.token)
  if (error) return NextResponse.json({ error: 'Could not stop texts. Please message us.' }, { status: 503, headers })
  return NextResponse.json({ success: true }, { headers })
}
