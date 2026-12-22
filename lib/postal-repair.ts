import type { JobStatus } from './types-v3'

// Postal service channels are deliberately distinct from the shop phone/email.
export const HDMI_POSTAL_SOURCE = 'hdmi_repair_uk'
export const HDMI_REPLY_ADDRESS = 'ps5hdmirepair@gmail.com'
export const POSTAL_CONTACT_MESSAGE = 'Postal repair — contact the customer through the PS5 HDMI email channel only.'

export function isPostalRepair(job: { source?: string | null } | null | undefined) {
  return job?.source === HDMI_POSTAL_SOURCE
}

// Dispatch and cancellation are handled by the postal booking/payment workflow,
// not by manual repair status changes.
export const POSTAL_MANUAL_STATUSES: readonly JobStatus[] = [
  'AWAITING_DEVICE', 'RECEIVED', 'DIAGNOSTIC', 'AWAITING_CUSTOMER',
  'PARTS_ORDERED', 'PARTS_ARRIVED', 'IN_REPAIR',
  'DELAYED', 'READY_TO_COLLECT',
]

// Never fall back to the local repair token for a postal tracking link.
export function postalCustomerTrackingUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    const path = url.pathname.split('/')
    return url.origin === 'https://ps5hdmirepair.co.uk' && path.length === 3 && path[1] === 'track' && !!path[2] && !url.username && !url.password ? value : null
  } catch { return null }
}

// Postal jobs have already been booked and agreed on the PS5 site. A normal
// HDMI repair can go straight into repair after physical check-in.
export function postalWorkshopNextAction(status: JobStatus): { status: JobStatus; label: string } | null {
  switch (status) {
    case 'QUOTE_APPROVED': case 'AWAITING_DEVICE': case 'DROPPED_OFF': return {status: 'RECEIVED', label: 'Check console in — Received'}
    case 'RECEIVED': return {status: 'DIAGNOSTIC', label: 'Incoming inspection'}
    case 'DIAGNOSTIC': case 'PARTS_ARRIVED': return {status: 'IN_REPAIR', label: 'Start repair'}
    case 'AWAITING_CUSTOMER': case 'DELAYED': case 'AWAITING_WORKSHOP': return {status: 'IN_REPAIR', label: 'Resume repair'}
    case 'PARTS_ORDERED': return {status: 'PARTS_ARRIVED', label: 'Mark parts arrived'}
    case 'IN_REPAIR': return {status: 'READY_TO_COLLECT', label: 'Repair assessment & testing complete'}
    default: return null
  }
}

export type PostalEvidence = { inspectionPhoto: boolean; inspectionReport: boolean; testPhotos: number; selectedTestPhotos: number }
export function postalEvidenceCanContinue(status: JobStatus, evidence: PostalEvidence | null) {
  if (status === 'DIAGNOSTIC') return !!evidence?.inspectionPhoto && !!evidence?.inspectionReport
  if (status === 'IN_REPAIR') return evidence?.selectedTestPhotos === 1
  return true
}
