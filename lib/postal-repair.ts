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
    return url.origin === 'https://ps5hdmirepair.co.uk' && /^\\/track\\/[^/]+$/.test(url.pathname) && !url.username && !url.password ? value : null
  } catch { return null }
}
