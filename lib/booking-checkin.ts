export const CHECKIN_HEARTBEAT_MS = 15000
export const CHECKIN_STALE_MS = 45000
export const CHECKIN_VISIBLE_MS = 120000

export type CheckinStage = 'filling' | 'submitting' | 'complete'
export type CheckinSession = {
  session_id: string
  step: number
  total: number
  stage: CheckinStage
  job_id: string | null
  updated_at: string
}

export function isCheckinId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}

export function isCheckinTotal(value: unknown): value is 4 | 5 {
  return value === 4 || value === 5
}

export function isCheckinProgress(value: Record<string, unknown>) {
  return isCheckinId(value.sessionId) && isCheckinTotal(value.total) &&
    typeof value.sequence === 'number' && Number.isSafeInteger(value.sequence) && value.sequence > 0 &&
    typeof value.step === 'number' && Number.isInteger(value.step) && value.step >= 1 && value.step <= (value.total as number) &&
    (value.stage === 'filling' || value.stage === 'submitting') &&
    (value.stage !== 'submitting' || value.step === value.total)
}

export function checkinLabel(session: CheckinSession, now = Date.now()) {
  if (session.stage === 'complete') return 'Booking complete'
  if (now - Date.parse(session.updated_at) > CHECKIN_STALE_MS) return 'Connection interrupted'
  if (session.stage === 'submitting') return 'Saving booking…'
  const steps = session.total === 5
    ? ['Customer name', 'Phone number', 'Email address', 'Device passcode', 'Final review & agreement']
    : ['Customer name', 'Phone number', 'Email address', 'Final review & agreement']
  return steps[session.step - 1] || 'Customer check-in'
}

export function isTrustedPushEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      (url.hostname === 'fcm.googleapis.com' || url.hostname === 'web.push.apple.com' ||
        url.hostname.endsWith('.push.apple.com') ||
        url.hostname === 'updates.push.services.mozilla.com' || url.hostname.endsWith('.push.services.mozilla.com') ||
        url.hostname.endsWith('.notify.windows.com'))
  } catch { return false }
}
