import { isPostalRepair } from './postal-repair'
import { createServiceClient, isWithinShopSendingHours, sendSms } from './resilience'
import { JOB_STATUS_LABELS } from './constants'
import { getAppUrl } from './utils'
import { safeDeviceLabel } from './sms-template'
export function contactUpdateMessage(job: { status: string; device_make: string; device_model: string }, unsubscribeToken: string) {
  const label = JOB_STATUS_LABELS[job.status as keyof typeof JOB_STATUS_LABELS] || 'Status updated'
  const collection = job.status === 'READY_TO_COLLECT' ? '\nPlease check collection arrangements with the customer.' : ''
  return `NFD Repairs: ${safeDeviceLabel(job.device_make, job.device_model)} repair update — ${label}.${collection}\n\nYou are a nominated progress contact. Stop these texts:\n${getAppUrl()}/repair-contact/${unsubscribeToken}`
}
/** Uses the existing five-minute SMS drain and staff status SMS requests. */
export async function deliverJobContactUpdates(db: ReturnType<typeof createServiceClient>, jobId?: string) {
  if (!(await isWithinShopSendingHours(db))) return { queued: 0, skipped: 0 }
  let query = db.from('job_contact_updates').select('id, contact_id, job_id, job_status, status_at, attempts').eq('state', 'pending').order('created_at', { ascending: true }).limit(20)
  if (jobId) query = query.eq('job_id', jobId)
  const { data: updates, error } = await query
  if (error) throw error
  let queued = 0, skipped = 0
  for (const update of updates || []) {
    if (!(await isWithinShopSendingHours(db))) break
    const { data: claim, error: claimError } = await db.from('job_contact_updates').update({ state: 'sending', attempts: update.attempts + 1, attempted_at: new Date().toISOString() }).eq('id', update.id).eq('state', 'pending').select('id').maybeSingle()
    if (claimError) throw claimError
    if (!claim) continue
    let attemptedSend = false
    try {
      const [{ data: contact, error: contactError }, { data: job, error: jobError }] = await Promise.all([
        db.from('job_authorised_contacts').select('phone, receive_updates, revoked_at, unsubscribe_token, job_id').eq('id', update.contact_id).maybeSingle(),
        db.from('jobs').select('status, status_changed_at, device_make, device_model, source').eq('id', update.job_id).maybeSingle(),
      ])
      if (contactError || jobError) throw contactError || jobError
      const obsolete = !contact || contact.job_id !== update.job_id || !contact.receive_updates || contact.revoked_at || !job || isPostalRepair(job) || job.status !== update.job_status || (job.status_changed_at && Date.parse(job.status_changed_at) !== Date.parse(update.status_at))
      if (obsolete) {
        const { error } = await db.from('job_contact_updates').update({ state: 'skipped' }).eq('id', update.id)
        if (error) throw error
        skipped++; continue
      }
      if (!(await isWithinShopSendingHours(db))) {
        await db.from('job_contact_updates').update({ state: 'pending', attempts: update.attempts }).eq('id', update.id).eq('state', 'sending')
        break
      }
      attemptedSend = true
      const result = await sendSms(contact.phone, contactUpdateMessage(job, contact.unsubscribe_token))
      const state = result.ok ? (result.queued ? 'queued' : 'sent') : update.attempts >= 2 ? 'failed' : 'pending'
      const { error: saveError } = await db.from('job_contact_updates').update({ state, relay_message_id: result.relayMessageId || null }).eq('id', update.id)
      if (saveError) throw saveError
      if (result.ok) {
        queued++
        await db.from('job_events').insert({ job_id: update.job_id, type: 'SYSTEM', message: `Progress text ${result.queued ? 'queued' : 'sent'} for authorised contact ${contact.phone}: ${JOB_STATUS_LABELS[job.status as keyof typeof JOB_STATUS_LABELS] || job.status}`, metadata: { contact_id: update.contact_id, contact_update_id: update.id, relay_message_id: result.relayMessageId || null } })
      }
    } catch {
      await db.from('job_contact_updates').update({ state: attemptedSend || update.attempts >= 2 ? 'failed' : 'pending' }).eq('id', update.id)
      console.error('[contact updates] An update could not be completed; review private outbox')
    }
  }
  return { queued, skipped }
}
