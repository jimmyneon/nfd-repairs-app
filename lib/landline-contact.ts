// Consent belongs to a specific repair and the number supplied at booking.
export const LANDLINE_CONSENT_TEXT = 'I agree that Alex, New Forest Device Repairs’ AI receptionist, can call my home phone only to discuss diagnostic results or let me know my device is ready for collection.'

export function normaliseUkContactNumber(raw: string | null | undefined): string {
  const clean = (raw || '').replace(/[\s\-()]/g, '')
  return clean.startsWith('+44') ? '0' + clean.slice(3)
    : clean.startsWith('0044') ? '0' + clean.slice(4)
    : /^44\d{9,10}$/.test(clean) ? '0' + clean.slice(2)
    : clean
}
export function isUkLandline(raw: string | null | undefined): boolean {
  return /^(?:01\d{8,9}|0[23]\d{9})$/.test(normaliseUkContactNumber(raw))
}
export function isForeignContactNumber(raw: string): boolean {
  const clean = raw.replace(/[\s\-()]/g, '')
  return /^(?:\+|00)/.test(clean) && !/^(?:\+44|0044)/.test(clean)
}
export function bookingPhoneError(raw: string): string | undefined {
  if (!raw.trim()) return 'Please enter your mobile or home phone number'
  const phone = normaliseUkContactNumber(raw)
  if (isUkLandline(raw) || /^0\d{10}$/.test(phone) && !phone.startsWith('00')) return
  if (isForeignContactNumber(raw) && /^(?:\+|00)[1-9]\d{7,14}$/.test(raw.replace(/[\s\-()]/g, ''))) return
  return 'Please enter a valid phone number'
}
export function landlineConsentMessage(raw: string): string {
  return 'Landline contact consent recorded for ' + normaliseUkContactNumber(raw) + ': ' + LANDLINE_CONSENT_TEXT
}
export function isLandlineCallPurpose(purpose: unknown): boolean {
  return purpose === 'diagnostic_results' || purpose === 'collection_chase'
}
