import { getEnquiryQueue, enquiryNextStep, enquiryActionLabel, enquiryChannel, isEnquiryAccepted, latestCustomerActivity } from './enquiry-inbox'
import { hasCustomerArrived } from './job-utils'
import type { Job } from './types-v3'
import { diagnosticReview } from './advanced-diagnostics'

export interface RepairListAlert {
  id: string
  revision: string
  title: string
  detail: string
  href: string
  tone: 'green' | 'purple' | 'amber' | 'blue'
  urgent?: boolean
  order: number
}

/** A dismissal belongs to one event version, so a later customer update stays new. */
// URI encoding also keeps commas, quotes and backslashes out of PostgREST in-filters.
export const alertDismissalId = (alert: Pick<RepairListAlert, 'id' | 'revision'>) => encodeURIComponent(JSON.stringify([alert.id, alert.revision]))

export function isAlertDismissalId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 1000) return false
  try {
    const parts = JSON.parse(decodeURIComponent(value))
    return Array.isArray(parts) && parts.length === 2 && typeof parts[0] === 'string' && /^(enquiry|arrival|awaiting|postal|profitability|diagnostic-stop|diagnostic-review):[a-zA-Z0-9_-]{1,100}$/.test(parts[0]) && typeof parts[1] === 'string' && parts[1].length > 0 && value === encodeURIComponent(JSON.stringify(parts))
  } catch { return false }
}

export function buildRepairListAlerts({ jobs, enquiries, reminder }: {
  jobs: Job[]
  enquiries: any[]
  reminder: { show: boolean; missing_dates: string[] } | null
}): RepairListAlert[] {
  const alerts: RepairListAlert[] = []
  for (const enquiry of enquiries) {
    if (getEnquiryQueue(enquiry) !== 'inbox') continue
    const accepted = isEnquiryAccepted(enquiry)
    alerts.push({
      id: `enquiry:${enquiry.id}`,
      // Staff notes/reminders update updated_at too; those must not revive an alert.
      revision: JSON.stringify([enquiry.created_at, latestCustomerActivity(enquiry), enquiry.staff_review_requested_at || '', enquiry.status, enquiry.quoted_price, !!enquiry.proceed_with_repair, !!enquiry.repair_reserved, !!enquiry.part_reserved, !!enquiry.hesitation_reason, enquiry.customer_budget ?? null]),
      title: `${enquiryActionLabel(enquiry)} · ${enquiry.customer_name}`,
      detail: [enquiryChannel(enquiry).label, [enquiry.device_make, enquiry.device_model].filter(Boolean).join(' '), enquiryNextStep(enquiry)].filter(Boolean).join(' · '),
      href: `/app/enquiries?ref=${encodeURIComponent(enquiry.enquiry_ref)}`,
      tone: accepted ? 'green' : 'purple', order: accepted ? 1 : 2,
    })
  }
  for (const job of jobs) {
    if (job.diagnostic_stop_requested_at) {
      alerts.push({
        id: `diagnostic-stop:${job.id}`, revision: job.diagnostic_stop_requested_at,
        title: `Discontinue diagnostics requested · ${job.customer_name}`,
        detail: `${job.device_make} ${job.device_model} · ${job.job_ref} · Contact customer before proceeding`,
        href: `/app/jobs/${job.id}`, tone: 'amber', order: 0,
      })
    }
    const review = diagnosticReview(job)
    if (review && review.state !== 'in_progress' && !job.diagnostic_stop_requested_at) {
      alerts.push({
        id: `diagnostic-review:${job.id}`, revision: `${job.advanced_diagnostic_started_at}:${review.latest.toISOString()}:${review.state}`,
        title: `${review.state === 'decision_due' ? 'Diagnostic decision due' : 'Diagnostic review due'} · ${job.customer_name}`,
        detail: `${job.device_make} ${job.device_model} · ${job.job_ref} · Review repair viability`,
        href: `/app/jobs/${job.id}`, tone: 'amber', order: 1,
      })
    }
    if (hasCustomerArrived(job)) {
      alerts.push({
      id: `arrival:${job.id}`, revision: job.customer_arrived_at!,
      title: `${job.customer_name} is here`, detail: `${job.device_make} ${job.device_model} · ${job.job_ref}`,
      href: `/app/jobs/${job.id}?customer_arrived=true`, tone: 'green', urgent: true, order: 0,
      })
      continue
    }
    if (!['AWAITING_DEVICE', 'QUOTE_APPROVED', 'PARTS_ARRIVED'].includes(job.status) || job.device_in_shop) continue
    const postal = job.source === 'hdmi_repair_uk' && job.status === 'AWAITING_DEVICE'
    alerts.push({
      id: `${postal ? 'postal' : 'awaiting'}:${job.id}`,
      revision: JSON.stringify([job.status, job.awaiting_device_followup_at || '']),
      title: `${postal ? 'Postal console expected' : 'Waiting for device'} · ${job.customer_name}`,
      detail: `${job.device_make} ${job.device_model} · ${job.job_ref}${job.awaiting_device_followup_at ? ' · Follow-up already sent' : ''}`,
      href: `/app/jobs/${job.id}`, tone: postal ? 'blue' : 'amber', order: 3,
    })
  }
  if (reminder?.show) {
    for (const date of [...new Set(reminder.missing_dates)].sort()) alerts.push({
      id: `profitability:${date}`, revision: 'missing-v1', title: `Profitability missing · ${date.split('-').reverse().join('/')}`,
      detail: 'Revenue, parts, petty cash and jobs still need entering.', href: '/app/profitability', tone: 'amber', order: 4,
    })
  }
  return alerts.sort((a, b) => a.order - b.order)
}
