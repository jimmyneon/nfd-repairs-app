import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { createServiceClient } from '@/lib/resilience'
import { checkRateLimit, getClientIP } from '@/lib/rate-limit'
import { reviewRequestsAllowed } from '@/lib/repair-aftercare-message'
import { AFTERCARE_STATUSES, boundedText, publicReviewLinks } from '@/lib/customer-aftercare'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers })
const validToken = (token: string) => !!token && token.length >= 10 && token.length <= 64

/** Aftercare remains available after live tracking expires; no customer details are returned. */
export async function GET(request: NextRequest, { params }: { params: { token: string } }) {
  if (!validToken(params.token)) return reply({ error: 'Invalid tracking link' }, 400)
  if (!(await checkRateLimit(getClientIP(request), 'tracking:aftercare', 30)).allowed) return reply({ error: 'Please try again shortly.' }, 429)
  try {
    const db = createServiceClient()
    const { data: job, error } = await db.from('jobs').select('status, skip_review_request, customer_flag, repair_outcome').eq('tracking_token', params.token).maybeSingle()
    if (error) throw error
    if (!job) return reply({ error: 'Tracking link not found' }, 404)
    if (!AFTERCARE_STATUSES.includes(job.status)) return reply({ available: false, reviewLinks: [] })
    if (!reviewRequestsAllowed(job)) return reply({ available: true, reviewLinks: [] })
    const { data: settings } = await db.from('admin_settings').select('key, value').in('key', ['google_review_link', 'trustpilot_review_link'])
    return reply({ available: true, reviewLinks: publicReviewLinks(settings || []) })
  } catch { return reply({ error: 'Aftercare is temporarily unavailable. Please text us instead.' }, 503) }
}
export async function POST(request: NextRequest, { params }: { params: { token: string } }) {
  if (!validToken(params.token)) return reply({ error: 'Invalid tracking link' }, 400)
  if (!(await checkRateLimit(getClientIP(request), 'tracking:report-problem', 5)).allowed) return reply({ error: 'Please wait a minute before trying again.' }, 429)
  try {
    const body = await request.json().catch(() => null)
    const description = boundedText(body?.description, 3000), started = boundedText(body?.started, 200), tried = boundedText(body?.tried, 1000)
    if (description.length < 10 || (body?.started && !started) || (body?.tried && !tried) || typeof body?.requestId !== 'string' || !/^[a-f\d-]{36}$/i.test(body.requestId)) return reply({ error: 'Please tell us what’s happening (10–3,000 characters).' }, 400)
    const db = createServiceClient()
    const { data: job, error } = await db.from('jobs').select('id, job_ref, status, customer_name, customer_phone, customer_email, device_make, device_model').eq('tracking_token', params.token).maybeSingle()
    if (error) throw error
    if (!job) return reply({ error: 'Tracking link not found' }, 404)
    if (!AFTERCARE_STATUSES.includes(job.status)) return reply({ error: 'Please text us about your ongoing repair.' }, 409)
    const idempotencyKey = crypto.createHash('sha256').update(`tracking-aftercare:${job.id}:${body.requestId}`).digest('hex')
    const { data: previous, error: duplicateError } = await db.from('warranty_tickets').select('ticket_ref').eq('idempotency_key', idempotencyKey).maybeSingle()
    if (duplicateError) throw duplicateError
    if (previous) return reply({ success: true, ticketRef: previous.ticket_ref })
    const { data: ticket, error: insertError } = await db.from('warranty_tickets').insert({
      source: 'website', submitted_at: new Date().toISOString(), status: 'NEW', customer_name: job.customer_name,
      customer_phone: job.customer_phone || '', customer_email: job.customer_email, matched_job_id: job.id,
      match_confidence: 'high', job_reference: job.job_ref, device_model: `${job.device_make || ''} ${job.device_model || ''}`.trim(),
      issue_description: [description, started && `When it started: ${started}`, tried && `Already tried: ${tried}`].filter(Boolean).join('\n\n'),
      issue_category: 'aftercare', idempotency_key: idempotencyKey,
    }).select('id, ticket_ref').single()
    if (insertError?.code === '23505') {
      const { data: duplicate } = await db.from('warranty_tickets').select('ticket_ref').eq('idempotency_key', idempotencyKey).maybeSingle()
      if (duplicate) return reply({ success: true, ticketRef: duplicate.ticket_ref })
    }
    if (insertError || !ticket) throw insertError || new Error('Ticket not saved')
    const results = await Promise.all([
      db.from('warranty_ticket_events').insert({ ticket_id: ticket.id, type: 'SYSTEM', message: 'Problem reported from the original repair tracking link; matched to original repair.' }),
      db.from('job_events').insert({ job_id: job.id, type: 'SYSTEM', message: `Aftercare problem reported: ${ticket.ticket_ref}`, metadata: { warranty_ticket_id: ticket.id } }),
      db.from('notifications').insert({ type: 'WARRANTY_CLAIM', title: `Problem reported: ${job.job_ref}`, body: `${job.customer_name}: ${description.slice(0, 100)}`, job_id: job.id, link: `/app/warranty/${ticket.id}` }),
    ])
    if (results.some(result => result.error)) console.error('[aftercare] Ticket saved; supporting log or notification failed')
    return reply({ success: true, ticketRef: ticket.ticket_ref }, 201)
  } catch { return reply({ error: 'We couldn’t send your message. Please try again or text us.' }, 503) }
}
