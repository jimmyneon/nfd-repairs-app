// Staff-only device preferences. New categories are enabled by default except routine updates.
export const STAFF_PUSH_CATEGORIES = [
  { key: 'bookings', label: 'New jobs & customer check-in', defaultEnabled: true },
  { key: 'quotes', label: 'Quotes & enquiries needing action', defaultEnabled: true },
  { key: 'incoming_calls', label: 'Incoming calls & missed callers', defaultEnabled: true },
  { key: 'call_summaries', label: 'AI receptionist call summaries', defaultEnabled: true },
  { key: 'messages', label: 'Customer SMS replies', defaultEnabled: true },
  { key: 'payments', label: 'Payments & deposits', defaultEnabled: true },
  { key: 'warranty', label: 'Warranty & repair problems', defaultEnabled: true },
  { key: 'arrivals', label: 'Customer collection arrivals', defaultEnabled: true },
  { key: 'postal', label: 'Postal repair alerts', defaultEnabled: true },
  { key: 'routine', label: 'Routine job & status updates', defaultEnabled: false },
] as const
export type StaffPushCategory = typeof STAFF_PUSH_CATEGORIES[number]['key']
export type StaffPushPreferences = Record<StaffPushCategory, boolean>

export function staffPushCategory(type: string): StaffPushCategory {
  switch (type) {
    case 'NEW_JOB': case 'BOOKING_CHECKIN_COMPLETE': case 'INTAKE_COMPLETED': return 'bookings'
    case 'ACTION_REQUIRED': case 'NEW_ENQUIRY': case 'QUOTE_ACTION': case 'QUOTE_OPTIONS_UPDATED': case 'QUOTE_APPROVED': case 'QUOTE_ACCEPTED': case 'ENQUIRY_ACCEPTED': case 'CUSTOMER_PROCEED': case 'PERSONALISED_QUOTE': case 'REMOTE_SUPPORT': return 'quotes'
    case 'CALL_INCOMING': case 'CALL_UNAVAILABLE': case 'CALL_ENQUIRY': case 'CALLBACK_REMINDER': case 'REPEAT_CALLER': return 'incoming_calls'
    case 'CALL_SUMMARY': return 'call_summaries'
    case 'CUSTOMER_REPLY': case 'ORPHAN_SMS': case 'QUOTE_REPLY': return 'messages'
    case 'PAYMENT': case 'DEPOSIT_PAID': return 'payments'
    case 'WARRANTY_CLAIM': case 'WARRANTY_REPLY': return 'warranty'
    case 'PARTS_ARRIVED': case 'CUSTOMER_ARRIVED': return 'arrivals'
    case 'HDMI_ALERT': return 'postal'
    default: return 'routine'
  }
}
export function normaliseStaffPushPreferences(value: unknown): StaffPushPreferences {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  return Object.fromEntries(STAFF_PUSH_CATEGORIES.map(({ key, defaultEnabled }) => [key, typeof input[key] === 'boolean' ? input[key] : defaultEnabled])) as StaffPushPreferences
}
export function isStaffPushCategory(value: unknown): value is StaffPushCategory {
  return STAFF_PUSH_CATEGORIES.some(category => category.key === value)
}
