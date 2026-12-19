import { describe, expect, it } from 'vitest'
import { countTradingDaysAfter, isAwaitingDeviceFollowupDue, parseOpeningHours } from '../lib/awaiting-device-followup'

const hours = parseOpeningHours(JSON.stringify({
  Sunday: { isOpen: false },
  Monday: { isOpen: true },
  Tuesday: { isOpen: false },
  Wednesday: { isOpen: true },
  Thursday: { isOpen: true },
  Friday: { isOpen: true },
  Saturday: { isOpen: true },
}))

describe('awaiting-device follow-up timing', () => {
  it('counts only trading days after the customer entered the waiting state', () => {
    const anchor = '2026-09-28T10:00:00+01:00' // Monday
    expect(countTradingDaysAfter(anchor, new Date('2026-09-30T10:15:00+01:00'), hours)).toBe(1)
    expect(countTradingDaysAfter(anchor, new Date('2026-10-01T10:15:00+01:00'), hours)).toBe(2)
  })

  it('handles weekends and closed Tuesdays', () => {
    const anchor = '2026-09-25T16:00:00+01:00' // Friday
    expect(countTradingDaysAfter(anchor, new Date('2026-09-28T10:15:00+01:00'), hours)).toBe(2) // Sat + Mon
  })

  it('only follows up once for accepted quote-origin jobs still waiting for the device', () => {
    const base = {
      status: 'AWAITING_DEVICE',
      source: 'enquiry_conversion',
      device_in_shop: false,
      status_changed_at: '2026-09-28T10:00:00+01:00',
      created_at: '2026-09-28T10:00:00+01:00',
      awaiting_device_followup_at: null,
    }

    expect(isAwaitingDeviceFollowupDue(base, hours, new Date('2026-10-01T10:15:00+01:00'))).toBe(false)
    expect(isAwaitingDeviceFollowupDue(base, hours, new Date('2026-10-03T10:15:00+01:00'))).toBe(false)
    expect(isAwaitingDeviceFollowupDue(base, hours, new Date('2026-10-05T10:15:00+01:00'))).toBe(true)
    expect(isAwaitingDeviceFollowupDue({ ...base, device_in_shop: true }, hours, new Date('2026-10-05T10:15:00+01:00'))).toBe(false)
    expect(isAwaitingDeviceFollowupDue({ ...base, awaiting_device_followup_at: '2026-10-01T09:00:00Z' }, hours, new Date('2026-10-05T10:15:00+01:00'))).toBe(false)
    expect(isAwaitingDeviceFollowupDue({ ...base, source: 'staff_manual' }, hours, new Date('2026-10-05T10:15:00+01:00'))).toBe(false)
  })

  it('does not revive abandoned records older than the recovery window', () => {
    expect(isAwaitingDeviceFollowupDue({
      status: 'QUOTE_APPROVED',
      source: 'sms_acceptance',
      device_in_shop: false,
      created_at: '2026-08-01T10:00:00+01:00',
      status_changed_at: '2026-08-01T10:00:00+01:00',
      awaiting_device_followup_at: null,
    }, hours, new Date('2026-10-05T10:15:00+01:00'))).toBe(false)
  })
})

describe('engagement-aware reminders', () => {
  const booking = {
    status: 'AWAITING_DEVICE',
    source: 'enquiry_conversion',
    device_in_shop: false,
    created_at: '2026-12-17T17:56:00Z',
    status_changed_at: '2026-12-17T17:56:00Z',
  }
  it('waits 14 full days after a meaningful interaction and does not chase Matt on Saturday', () => {
    const engaged = { ...booking, last_engagement_at: '2026-12-18T14:13:00Z' }
    expect(isAwaitingDeviceFollowupDue(engaged, hours, new Date('2026-12-19T10:49:00Z'))).toBe(false)
    expect(isAwaitingDeviceFollowupDue(engaged, hours, new Date('2027-01-01T14:12:00Z'))).toBe(false)
    expect(isAwaitingDeviceFollowupDue(engaged, hours, new Date('2027-01-01T14:13:00Z'))).toBe(true)
  })
  it('uses the later of the ready-for-dropoff timestamp and engagement', () => {
    const job = { ...booking, status_changed_at: '2026-12-21T11:00:00Z', last_engagement_at: '2026-12-18T14:13:00Z' }
    expect(isAwaitingDeviceFollowupDue(job, hours, new Date('2027-01-02T12:00:00Z'))).toBe(false)
    expect(isAwaitingDeviceFollowupDue(job, hours, new Date('2027-01-04T11:00:00Z'))).toBe(true)
  })
  it('does not chase before or on the agreed drop-off date, or while explicitly paused', () => {
    const now = new Date('2026-12-28T12:00:00Z')
    expect(isAwaitingDeviceFollowupDue({ ...booking, planned_dropoff_date: '2026-12-29' }, hours, now)).toBe(false)
    expect(isAwaitingDeviceFollowupDue({ ...booking, planned_dropoff_date: '2026-12-28' }, hours, now)).toBe(false)
    expect(isAwaitingDeviceFollowupDue({ ...booking, booking_keep_open_at: '2026-12-19T12:00:00Z' }, hours, now)).toBe(false)
    expect(isAwaitingDeviceFollowupDue({ ...booking, has_dropoff_note: true }, hours, now)).toBe(false)
    expect(isAwaitingDeviceFollowupDue({ ...booking, planned_dropoff_date: '2026-12-27' }, hours, now)).toBe(true)
  })
  it('excludes special holiday closures from the five trading days', () => {
    const specials = [{ start: '2026-12-25', end: '2026-12-26', closed: true }]
    expect(isAwaitingDeviceFollowupDue(booking, hours, new Date('2026-12-24T12:00:00Z'), specials)).toBe(true)
    const laterBooking = { ...booking, created_at: '2026-12-23T12:00:00Z', status_changed_at: '2026-12-23T12:00:00Z' }
    expect(isAwaitingDeviceFollowupDue(laterBooking, hours, new Date('2026-12-28T12:00:00Z'), specials)).toBe(false)
  })
})
