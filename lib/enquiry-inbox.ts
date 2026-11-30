export interface EnquiryInboxRecord {
  id: string
  enquiry_type: string
  status: string
  created_at: string
  updated_at?: string | null
  staff_handled_at?: string | null
  staff_review_requested_at?: string | null
  customer_activity_at?: string | null
  responded_at?: string | null
  quote_sent_at?: string | null
  quote_sent_method?: string | null
  quoted_price?: number | null
  converted_job_id?: string | null
  converted_to_job?: boolean
  repair_reserved?: boolean
  proceed_with_repair?: boolean
  hesitation_reason?: string | null
  customer_budget?: number | null
  part_reserved?: boolean
  customer_notes?: string | null
  intake_channel?: string | null
  quote_source?: string | null
  quote_type?: string | null
  help_type?: string | null
  additional_info?: string | null
}

export type EnquiryQueue = 'inbox' | 'waiting' | 'history'
export type EnquiryView = EnquiryQueue | 'all'
export const ENQUIRY_PAGE_SIZE = 30

const time = (value?: string | null) => value ? Date.parse(value) || 0 : 0

export const isEnquiryConverted = (e: EnquiryInboxRecord) =>
  Boolean(e.converted_job_id || e.converted_to_job)

export const isEnquiryAccepted = (e: EnquiryInboxRecord) =>
  !isEnquiryConverted(e) && e.enquiry_type === 'repair_quote' && e.status !== 'rejected' &&
  (e.status === 'approved' || e.status === 'converted' || Boolean(e.repair_reserved || e.proceed_with_repair))

export const hasEnquiryQuoteBeenSent = (e: EnquiryInboxRecord) =>
  Number(e.quoted_price) > 0 && Boolean(e.quote_sent_at)

export function latestCustomerActivity(e: EnquiryInboxRecord): number {
  let latest = time(e.customer_activity_at)
  // Existing SMS replies predate customer_activity_at. Read their real event
  // timestamps rather than treating reminders or staff note edits as replies.
  try {
    const notes = typeof e.customer_notes === 'string' ? JSON.parse(e.customer_notes) : e.customer_notes
    if (Array.isArray(notes)) {
      for (const note of notes) {
        if (note?.type === 'customer_sms') latest = Math.max(latest, time(note.timestamp))
      }
    }
  } catch { /* Free-text notes are valid too. */ }
  return latest
}

export function enquiryHasNewReply(e: EnquiryInboxRecord): boolean {
  return latestCustomerActivity(e) > Math.max(time(e.responded_at), time(e.quote_sent_at), time(e.staff_handled_at))
}

export function getEnquiryQueue(e: EnquiryInboxRecord): EnquiryQueue {
  if (isEnquiryConverted(e) || e.status === 'rejected' || e.staff_handled_at) return 'history'
  if (isEnquiryAccepted(e) || enquiryHasNewReply(e)) return 'inbox'
  if (time(e.staff_review_requested_at) > Math.max(time(e.responded_at), time(e.quote_sent_at))) return 'inbox'
  if (e.enquiry_type !== 'repair_quote' && e.status === 'approved') return 'history'
  const responded = Boolean(e.responded_at || e.status === 'more_info_requested')
  const followUp = Boolean(e.hesitation_reason || e.customer_budget != null || e.part_reserved)
  if (followUp && !responded && !e.quote_sent_at) return 'inbox'
  if (responded || hasEnquiryQuoteBeenSent(e)) return 'waiting'
  return 'inbox'
}

export const isEnquiryFollowUp = (e: EnquiryInboxRecord) =>
  getEnquiryQueue(e) === 'inbox' && !isEnquiryAccepted(e) &&
  (enquiryHasNewReply(e) || Boolean(e.hesitation_reason || e.customer_budget != null || e.part_reserved))

export const isEnquiryQuoteNeeded = (e: EnquiryInboxRecord) =>
  getEnquiryQueue(e) === 'inbox' && e.enquiry_type === 'repair_quote' &&
  !isEnquiryAccepted(e) && !(Number(e.quoted_price) > 0)

export function enquirySubmissionSource(quoteSource?: string | null, source?: string | null): string | null {
  if (source === 'ai-desk') return quoteSource === 'ai-desk-quote-request' ? quoteSource : 'ai-desk-phone'
  return quoteSource || null
}

// Origin and current work are separate: a website quote can later receive an
// SMS reply, and a telephone message need not be a repair quote at all.
export function enquiryChannel(e: EnquiryInboxRecord): { key: string; label: string; inferred?: boolean } {
  const channels: Record<string, string> = { phone: 'Phone call', website: 'Website', sms: 'Text message', email: 'Email', unknown: 'Source not recorded' }
  if (e.intake_channel && channels[e.intake_channel]) return { key: e.intake_channel, label: channels[e.intake_channel] }
  const source = String(e.quote_source || '').toLowerCase()
  if (['ai-desk', 'ai-desk-phone', 'ai-desk-quote-request', 'phone', 'phone_call'].includes(source)) return { key: 'phone', label: 'Phone call' }
  if (['instant_quote_form', 'customer_wants_to_proceed', 'reserve_for_payday', 'timing_loss_risk', 'price_option_review', 'remind_later', 'website'].includes(source)) return { key: 'website', label: 'Website' }
  if (source === 'sms') return { key: 'sms', label: 'Text message' }
  if (source === 'email') return { key: 'email', label: 'Email' }
  // Old AI Desk submissions lost their source field. Only infer a call where
  // the original saved message explicitly describes the caller; never use
  // preferred_contact_method, a device named "phone", or staff call notes.
  if (!source && /\bcaller\b|\bcustomer (?:called|phoned|rang)\b/i.test(e.additional_info || '')) return { key: 'phone', label: 'Phone call', inferred: true }
  return { key: 'unknown', label: 'Source not recorded' }
}

export function enquiryCategory(e: EnquiryInboxRecord): { key: string; label: string } {
  if (isEnquiryAccepted(e)) return { key: 'accepted', label: 'Quote accepted' }
  const phone = enquiryChannel(e).key === 'phone'
  if (e.enquiry_type === 'repair_quote') {
    if (phone) return { key: 'phone_quote', label: 'Phone quote' }
    if (/^personali[sz]ed$/i.test(e.quote_type || '') || !(Number(e.quoted_price) > 0)) return { key: 'personalised_quote', label: 'Personalised quote' }
    return { key: 'quote', label: 'Repair quote' }
  }
  if (phone) return { key: 'phone_message', label: 'Phone message' }
  if (e.enquiry_type === 'business' && /\b(callback|call request|customer call)\b/i.test(e.help_type || '')) return { key: 'call_request', label: 'Call request' }
  const types: Record<string, string> = { business: 'Message', web_services: 'Website project', home_services: 'Home service', remote_support: 'Remote support' }
  return { key: e.enquiry_type, label: types[e.enquiry_type] || 'Customer message' }
}

export function enquiryActionLabel(e: EnquiryInboxRecord): string {
  if (isEnquiryConverted(e)) return 'Booked in'
  if (e.status === 'rejected') return 'Dismissed'
  if (getEnquiryQueue(e) === 'history') return 'Dealt with'
  if (isEnquiryAccepted(e)) return 'Quote accepted'
  if (enquiryHasNewReply(e)) {
    try {
      const notes = JSON.parse(e.customer_notes || '[]')
      if (Array.isArray(notes) && notes.some(note => note?.type === 'customer_sms' && time(note.timestamp) === latestCustomerActivity(e))) return 'New text reply'
    } catch { /* Free-text notes are valid. */ }
    return 'Customer update'
  }
  if (getEnquiryQueue(e) === 'waiting') return hasEnquiryQuoteBeenSent(e) ? 'Quote sent' : 'Waiting for reply'
  if (isEnquiryFollowUp(e)) return 'Customer question'
  return enquiryCategory(e).label
}

export function enquiryNextStep(e: EnquiryInboxRecord): string {
  if (isEnquiryConverted(e)) return 'Booked in — continue in the repair job'
  if (e.status === 'rejected') return 'Dismissed — kept in history'
  if (e.staff_handled_at || getEnquiryQueue(e) === 'history') return 'Dealt with — no outstanding staff action'
  if (isEnquiryAccepted(e)) return 'Customer accepted — check stock and book in'
  if (enquiryHasNewReply(e)) return `${enquiryActionLabel(e)} — read and reply`
  if (time(e.staff_review_requested_at) > Math.max(time(e.responded_at), time(e.quote_sent_at))) return 'Returned to inbox — review this enquiry'
  if (isEnquiryFollowUp(e)) return 'Customer question or concern — follow up'
  if (getEnquiryQueue(e) === 'waiting') return 'Waiting for the customer — no reply needed now'
  if (isEnquiryQuoteNeeded(e)) return `${enquiryCategory(e).label} — prepare a price or arrange an inspection`
  if (e.enquiry_type === 'repair_quote' && e.quote_sent_method && e.quote_sent_method !== 'none') return 'Quote delivery unconfirmed — check and follow up'
  if (enquiryCategory(e).key === 'phone_message') return 'Phone message — read the caller’s request and respond'
  return e.enquiry_type === 'repair_quote' ? 'Repair quote — check the customer’s request' : `${enquiryCategory(e).label} — read and respond`
}

export function enquiryInboxPriority(e: EnquiryInboxRecord): number {
  if (isEnquiryAccepted(e)) return 0
  if (isEnquiryFollowUp(e)) return 1
  if (isEnquiryQuoteNeeded(e)) return 2
  return 3
}

export function compareEnquiries(a: EnquiryInboxRecord, b: EnquiryInboxRecord): number {
  const queueOrder = { inbox: 0, waiting: 1, history: 2 }
  const queueDifference = queueOrder[getEnquiryQueue(a)] - queueOrder[getEnquiryQueue(b)]
  if (queueDifference) return queueDifference
  const priority = getEnquiryQueue(a) === 'inbox' && getEnquiryQueue(b) === 'inbox'
    ? enquiryInboxPriority(a) - enquiryInboxPriority(b) : 0
  if (priority) return priority
  return Math.max(time(b.customer_activity_at), time(b.staff_handled_at), time(b.updated_at), time(b.created_at)) -
    Math.max(time(a.customer_activity_at), time(a.staff_handled_at), time(a.updated_at), time(a.created_at)) || a.id.localeCompare(b.id)
}
