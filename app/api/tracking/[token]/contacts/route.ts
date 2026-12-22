import { isPostalRepair, HDMI_REPLY_ADDRESS } from '@/lib/postal-repair'
import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { createServiceClient, sendSms, isSafeSmsDestination } from '@/lib/resilience'
import { checkRateLimit, getClientIP } from '@/lib/rate-limit'
import { isTrackingLinkExpired } from '@/lib/job-utils'
import { AFTERCARE_STATUSES, boundedText, contactPhone } from '@/lib/customer-aftercare'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers })

/** A code to the stored booking number authorises one specific contact change. */
export async function POST(request: NextRequest, { params }: { params: { token: string } }) {
  if (!params.token || params.token.length < 10 || params.token.length > 64) return reply({ error: 'Invalid tracking link' }, 400)
  if (!(await checkRateLimit(getClientIP(request), 'tracking:contact-permission', 10)).allowed) return reply({ error: 'Please wait a minute before trying again.' }, 429)
  try {
    const body = await request.json().catch(() => null)
    if (!['request-code', 'verify'].includes(body?.action)) return reply({ error: 'Invalid request' }, 400)
    const db = createServiceClient()
    const { data: job, error } = await db.from('jobs').select('id, source, customer_phone, status, tracking_link_expires_at').eq('tracking_token', params.token).maybeSingle()
    if (error) throw error
    if (!job) return reply({ error: 'Tracking link not found' }, 404)
    if (isPostalRepair(job)) return reply({ error: `Please email ${HDMI_REPLY_ADDRESS} to change postal repair details.` }, 409)
    if (body.action === 'verify') {
      if (typeof body.challengeId !== 'string' || !/^[a-f\d-]{36}$/i.test(body.challengeId) || typeof body.code !== 'string' || !/^\d{6}$/.test(body.code)) return reply({ error: 'Enter the six-digit code.' }, 400)
      const { data: challenge, error: challengeError } = await db.from('job_contact_challenges').select('salt, operation').eq('id', body.challengeId).eq('job_id', job.id).maybeSingle()
      if (challengeError) throw challengeError
      if (!challenge) return reply({ error: 'Request a new verification code.' }, 400)
      const codeHash = crypto.createHash('sha256').update(`${challenge.salt}:${body.code}`).digest('hex')
      const { data, error: verifyError } = await db.rpc('verify_job_contact_permission', { p_job_id: job.id, p_challenge_id: body.challengeId, p_code_hash: codeHash })
      if (verifyError) throw verifyError
      if (!data?.success) return reply({ error: data?.error || 'Code not accepted. Request a new code.' }, 400)
      return reply({ success: true, message: challenge.operation === 'remove' ? 'Permission removed. The main booking number is unchanged.' : data.receiveUpdates ? 'Permission saved. This person will receive future repair status texts, including when it is ready. Your main number is unchanged.' : 'Permission saved. This person may ask about repair progress; automatic texts are off.' })
    }
    const operation = body.operation, phone = contactPhone(body.phone), name = boundedText(body.name, 100)
    if (!phone || !['add', 'remove'].includes(operation) || (operation === 'add' && (!name || body.permission !== true || typeof body.receiveUpdates !== 'boolean'))) return reply({ error: 'Enter the contact details and confirm permission.' }, 400)
    if (operation === 'add' && (AFTERCARE_STATUSES.includes(job.status) || job.status === 'CANCELLED' || isTrackingLinkExpired(job.tracking_link_expires_at, job.status))) return reply({ error: 'This repair has ended. Please text us to discuss contact permissions.' }, 409)
    if (phone === contactPhone(job.customer_phone)) return reply({ error: 'That is already the main booking number.' }, 400)
    if (!isSafeSmsDestination(job.customer_phone || '').ok) return reply({ error: 'The booking number cannot receive a verification text. Please message us for help.' }, 400)
    if (operation === 'add' && body.receiveUpdates && !isSafeSmsDestination(phone).ok) return reply({ error: 'Automatic texts need a standard UK mobile number. Choose permission to ask instead.' }, 400)
    if (!(await checkRateLimit(job.id, 'tracking:contact-code-job', 2)).allowed) return reply({ error: 'A code was recently requested. Please wait before trying again.' }, 429)
    const { count, error: countError } = await db.from('job_contact_challenges').select('*', { count: 'exact', head: true }).eq('job_id', job.id).gte('created_at', new Date(Date.now() - 3600000).toISOString())
    if (countError) throw countError
    if ((count || 0) >= 3) return reply({ error: 'Too many code requests for this repair. Try again later or message us.' }, 429)
    const code = String(crypto.randomInt(100000, 1000000)), salt = crypto.randomBytes(16).toString('hex')
    const codeHash = crypto.createHash('sha256').update(`${salt}:${code}`).digest('hex')
    const { data: challenge, error: challengeError } = await db.from('job_contact_challenges').insert({ job_id: job.id, operation, booking_phone: job.customer_phone, name: name || '', phone, receive_updates: operation === 'add' && body.receiveUpdates, code_hash: codeHash, salt }).select('id').single()
    if (challengeError || !challenge) throw challengeError || new Error('Code request not saved')
    const result = await sendSms(job.customer_phone, `NFD Repairs: ${code} is your code to ${operation === 'add' ? 'authorise a repair contact' : 'remove repair contact permission'} for the number ending ${phone.slice(-4)}. It expires in 10 minutes. Only enter it on your repair page. If you did not request this, ignore this message.`)
    if (!result.ok) {
      await db.from('job_contact_challenges').update({ used_at: new Date().toISOString() }).eq('id', challenge.id)
      return reply({ error: 'The code could not be sent. Please try again later or message us.' }, 503)
    }
    return reply({ success: true, challengeId: challenge.id, message: 'A verification code has been requested to the original booking number. It may take a moment to arrive.' })
  } catch { return reply({ error: 'We could not save this change. Please try again or text us.' }, 503) }
}
