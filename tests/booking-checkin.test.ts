import { describe, expect, it } from 'vitest'
import { checkinLabel, isCheckinProgress, isTrustedPushEndpoint, CHECKIN_STALE_MS, type CheckinSession } from '@/lib/booking-checkin'
const sessionId = '792dc57c-7be4-4f0e-9212-61fd9112a9b5'
const now = Date.parse('2026-12-30T18:00:00Z')
const session: CheckinSession = { session_id: sessionId, step: 4, total: 5, stage: 'filling', job_id: null, updated_at: new Date(now).toISOString() }
describe('private live booking check-in', () => {
  it('reports wizard stage with and without optional passcode', () => {
    expect(checkinLabel(session, now)).toBe('Device passcode')
    expect(checkinLabel({ ...session, total: 4 }, now)).toBe('Final review & agreement')
    expect(checkinLabel({ ...session, stage: 'submitting' }, now)).toBe('Saving booking…')
  })
  it('does not confuse a lost connection with a saved booking', () => {
    expect(checkinLabel(session, now + CHECKIN_STALE_MS + 1)).toBe('Connection interrupted')
    expect(checkinLabel({ ...session, stage: 'complete' }, now + CHECKIN_STALE_MS + 1)).toBe('Booking complete')
  })
  it('accepts only known progress stages and valid bounds', () => {
    const valid = { sessionId, sequence: 1, step: 2, total: 5, stage: 'filling' }
    expect(isCheckinProgress(valid)).toBe(true)
    for (const invalid of [{ stage: 'complete' }, { step: 6 }, { total: 6 }, { sequence: 0 }, { sessionId: 'other' }, { stage: 'submitting' }]) {
      expect(isCheckinProgress({ ...valid, ...invalid })).toBe(false)
    }
  })
  it('only sends push to known HTTPS browser push services', () => {
    expect(isTrustedPushEndpoint('https://fcm.googleapis.com/fcm/send/example')).toBe(true)
    expect(isTrustedPushEndpoint('https://web.push.apple.com/Qabc')).toBe(true)
    expect(isTrustedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/example')).toBe(true)
    for (const endpoint of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.test/x', 'https://127.0.0.1/x', 'https://web.push.apple.com:8080/x', 'https://evil@fcm.googleapis.com/x']) {
      expect(isTrustedPushEndpoint(endpoint)).toBe(false)
    }
  })
})
