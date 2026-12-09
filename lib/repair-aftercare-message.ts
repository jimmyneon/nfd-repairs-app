import { CUSTOMER_MESSAGE_TEMPLATES } from './customer-message-templates'
import { getFirstName, renderSmsTemplate, safeDeviceLabel } from './sms-template'
import { shortTrackingLink } from './utils'

export function reviewRequestsAllowed(job: { skip_review_request?: boolean | null; customer_flag?: string | null; repair_outcome?: string | null }) {
  return !job.skip_review_request && !['sensitive', 'awkward'].includes(job.customer_flag || '') && job.repair_outcome !== 'unrepaired'
}

export function serviceAftercareMessage(job: {
  customer_name?: string | null; device_make?: string | null; device_model?: string | null
  short_token?: string | null; tracking_token?: string | null; job_ref?: string
}, template?: string | null) {
  // Older saved aftercare templates included a review request. Keep those out
  // of service-only messages while still allowing staff to customise guidance.
  const serviceTemplate = template && !/review|trustpilot|facebook|5.star/i.test(template)
    ? template : CUSTOMER_MESSAGE_TEMPLATES.POST_COLLECTION_AFTERCARE
  return renderSmsTemplate(serviceTemplate, {
    first_name: getFirstName(job.customer_name),
    device_summary: safeDeviceLabel(job.device_make, job.device_model),
    tracking_link: job.short_token || job.tracking_token ? shortTrackingLink((job.short_token || job.tracking_token)!) : '',
    job_ref: job.job_ref,
  })
}

// Do not turn previously skipped historical jobs into a new message backlog.
export const AFTERCARE_POLICY_STARTED_AT = '2026-12-09T13:50:00.000Z'
export function canBackfillCollectionMessage(job: { skip_review_request?: boolean | null; customer_flag?: string | null; repair_outcome?: string | null; collected_at?: string | null; closed_at?: string | null }) {
  if (job.repair_outcome === 'unrepaired') return false
  return reviewRequestsAllowed(job) || Date.parse(job.collected_at || job.closed_at || '') >= Date.parse(AFTERCARE_POLICY_STARTED_AT)
}
