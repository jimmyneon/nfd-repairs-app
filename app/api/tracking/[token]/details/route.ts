import { isPostalRepair, HDMI_REPLY_ADDRESS } from '@/lib/postal-repair'
import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { createServiceClient, isSafeSmsDestination, sendSms } from '@/lib/resilience'
import { boundedText, contactPhone } from '@/lib/customer-aftercare'
import { checkRateLimit, getClientIP } from '@/lib/rate-limit'
import { getAppUrl } from '@/lib/utils'
export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers })
const newCode = () => {
  const code = String(crypto.randomInt(100000, 1000000)), salt = crypto.randomBytes(16).toString('hex')
  return { code, salt, hash: crypto.createHash('sha256').update(`${salt}:${code}`).digest('hex') }
}
export async function POST(request: NextRequest, { params }: { params: { token: string } }) {
  if (!params.token || params.token.length < 10 || params.token.length > 64) return reply({ error: 'This repair link is not valid. Please message us.' }, 400)
  if (!(await checkRateLimit(getClientIP(request), 'tracking:booking-details', 10)).allowed) return reply({ error: 'Please wait a minute before trying again.' }, 429)
  try {
    const body = await request.json().catch(() => null)
    if (!['request-code','verify'].includes(body?.action)) return reply({ error: 'Please choose what you would like to change.' }, 400)
    const db = createServiceClient()
    const { data: job, error } = await db.from('jobs').select('id, source, customer_name, customer_phone, customer_email').eq('tracking_token', params.token).maybeSingle()
    if (error) throw error
    if (!job) return reply({ error: 'This link has ended or changed. Please use your latest link or message us.' }, 404)
    if (isPostalRepair(job)) return reply({ error: `Please email ${HDMI_REPLY_ADDRESS} to change postal repair details.` }, 409)
    if (body.action === 'verify') {
      if (typeof body.changeId !== 'string' || !/^[a-f\d-]{36}$/i.test(body.changeId) || typeof body.code !== 'string' || !/^\d{6}$/.test(body.code)) return reply({ error: 'Please enter the six-digit code.' }, 400)
      const { data: change, error: lookupError } = await db.from('job_booking_changes').select('salt, owner_verified_at, recipient_salt').eq('id', body.changeId).eq('job_id', job.id).maybeSingle()
      if (lookupError) throw lookupError
      if (!change) return reply({ error: 'Please start again to get a new code.' }, 400)
      const salt = change.owner_verified_at ? change.recipient_salt : change.salt
      if (!salt) return reply({ error: 'Please start again to get a new code.' }, 400)
      const hash = crypto.createHash('sha256').update(`${salt}:${body.code}`).digest('hex')
      const recipient = newCode()
      const { data: result, error: verifyError } = await db.rpc('verify_job_booking_change', {
        p_job_id: job.id,p_change_id: body.changeId,p_code_hash: hash,
        p_recipient_hash: recipient.hash,p_recipient_salt: recipient.salt,
      })
      if (verifyError) throw verifyError
      if (!result?.success) return reply({ error: result?.error || 'That code does not match. Please try again.' }, 400)
      if (!result.complete) {
        const sent = await sendSms(result.phone, `NFD Repairs: ${recipient.code} is your code to confirm the new main number for a repair booking. It expires in 10 minutes. Only enter it on the repair page if you agreed to this change.`)
        if (!sent.ok) {
          await db.from('job_booking_changes').update({ used_at: new Date().toISOString() }).eq('id', body.changeId).eq('job_id', job.id)
          return reply({ error: 'We could not send a code to the new number. Nothing has changed. Please start again or message us.' }, 503)
        }
        return reply({ success: true, complete: false, nextStep: 'new_number', message: 'That is confirmed. We have now requested a code to the new number. Enter that code below to finish.' })
      }
      let linkSent = true
      if (result.linkChanged) {
        const sent = await sendSms(result.phone, `NFD Repairs: the main contact details for your repair booking have been updated. Here is your new repair link:\n${getAppUrl()}/t/${result.trackingToken}\n\nPlease use this link from now on.`)
        linkSent = sent.ok
      }
      // Do not give an old tracking-link holder the new capability URL after a handover.
      return reply({ success: true, complete: true, linkChanged: !!result.linkChanged,
        message: result.linkChanged
          ? linkSent ? 'All done. We have requested a text with a new repair link to the new main number. The old link no longer works.' : 'The details are saved, but we could not text the new link. Please message us from the new number and we will help.'
          : 'All done. Your booking details have been updated.' })
    }
    const kind = body.kind, name = boundedText(body.name,100)
    const phone = body.phone ? contactPhone(body.phone) : contactPhone(job.customer_phone)
    if (!['update','transfer'].includes(kind) || !name || !phone || body.confirmed !== true) return reply({ error: 'Please enter the name and number and confirm the change.' }, 400)
    if (!isSafeSmsDestination(job.customer_phone || '').ok) return reply({ error: 'We cannot send a code to the number on this booking. Please message us so we can check the details with you.' }, 400)
    if (!isSafeSmsDestination(phone).ok) return reply({ error: 'Please use a standard UK mobile number for the main contact.' }, 400)
    if (!(await checkRateLimit(job.id, 'tracking:booking-details-code', 2)).allowed) return reply({ error: 'A code was just requested. Please wait a moment before trying again.' }, 429)
    const { count, error: countError } = await db.from('job_booking_changes').select('*',{ count:'exact',head:true }).eq('job_id',job.id).gte('created_at',new Date(Date.now()-3600000).toISOString())
    if (countError) throw countError
    if ((count || 0)>=3) return reply({ error:'Too many codes have been requested for this booking. Please try later or message us.' },429)
    const owner = newCode()
    const { data: change,error: insertError } = await db.from('job_booking_changes').insert({
      job_id: job.id,kind,expected_token: params.token,booking_phone: job.customer_phone,booking_name: job.customer_name,booking_email: job.customer_email,
      new_name: name,new_phone: phone,needs_new_number: phone !== contactPhone(job.customer_phone),code_hash: owner.hash,salt: owner.salt,
    }).select('id').single()
    if (insertError || !change) throw insertError || new Error('Could not save code request')
    const sent = await sendSms(job.customer_phone, `NFD Repairs: ${owner.code} is your code to ${kind==='transfer'?'hand this repair booking to someone else':'change the main details on your repair booking'}. It expires in 10 minutes. Only enter it on your repair page. If this was not you, ignore it.`)
    if (!sent.ok) {
      await db.from('job_booking_changes').update({ used_at:new Date().toISOString() }).eq('id',change.id)
      return reply({ error:'We could not send the code. Nothing has changed. Please try later or message us.' },503)
    }
    return reply({ success:true,changeId:change.id,nextStep:'current_number',message:'We have requested a code to the mobile number currently on your booking. Enter it below to confirm this change.' })
  } catch { return reply({ error:'We could not finish this change. Please try again or message us.' },503) }
}
