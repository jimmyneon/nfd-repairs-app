import { describe, expect, it } from 'vitest'
import {
  FALLBACK_HOURS, describeUpcomingSpecial, effectiveWeek, hoursOn, hoursStatus,
  noticeActive, parseSpecialDates,
} from '@/lib/opening-hours'

// 2026-12-23 is a Wednesday. Times are London (GMT in December = UTC).
const at = (iso: string) => new Date(iso)
const specials = parseSpecialDates([
  { start: '2026-12-24', closed: false, open: '10:00', close: '13:00', label: 'Christmas Eve' },
  { start: '2026-12-25', end: '2027-01-01', closed: true, label: 'Christmas' },
], '2026-12-20')

describe('opening hours resolver', () => {
  it('special custom hours override the weekly pattern', () => {
    const d = hoursOn(FALLBACK_HOURS, specials, '2026-12-24')
    expect(d).toMatchObject({ isOpen: true, open: '10:00', close: '13:00', special: true, formatted: '10:00 AM - 1:00 PM' })
  })

  it('a closed range closes normally-open weekdays', () => {
    expect(hoursOn(FALLBACK_HOURS, specials, '2026-12-28').isOpen).toBe(false) // Monday
    expect(hoursOn(FALLBACK_HOURS, specials, '2027-01-02').isOpen).toBe(true) // Saturday after
  })

  it('open-now and next-open respect special dates across a long closure', () => {
    const s = hoursStatus(FALLBACK_HOURS, specials, at('2026-12-28T11:00:00Z'))
    expect(s.isOpen).toBe(false)
    expect(s.nextOpen).toMatchObject({ date: '2027-01-02', open: '10:00', when: 'Saturday 2 January' })
    const eve = hoursStatus(FALLBACK_HOURS, specials, at('2026-12-24T14:00:00Z'))
    expect(eve.isOpen).toBe(false) // shut at 1pm, not the usual 5pm
  })

  it('lists upcoming special dates as merged ranges', () => {
    const s = hoursStatus(FALLBACK_HOURS, specials, at('2026-12-23T09:00:00Z'))
    expect(describeUpcomingSpecial(s.upcomingSpecial)).toEqual([
      'Thursday 24 December: 10:00 AM - 1:00 PM (Christmas Eve)',
      'Friday 25 December – Friday 1 January: Closed (Christmas)',
    ])
  })

  it('effectiveWeek maps weekday names onto the coming dates', () => {
    const w = effectiveWeek(FALLBACK_HOURS, specials, at('2026-12-23T09:00:00Z'))
    expect(w.Monday.isOpen).toBe(false)
    expect(w.Thursday.close).toBe('13:00')
  })

  it('drops past and malformed rows; open with no times becomes closed', () => {
    const parsed = parseSpecialDates([
      { start: '2026-01-01', closed: true },
      { start: 'nonsense', closed: true },
      { start: '2026-12-31', closed: false },
    ], '2026-12-20')
    expect(parsed).toEqual([{ start: '2026-12-31', end: '2026-12-31', closed: true, open: null, close: null, label: null }])
  })

  it('holiday message only shows inside its window', () => {
    const notice = { active: true, note: 'Merry Christmas!', start_date: '2026-12-20', expiry_date: '2027-01-01' }
    expect(noticeActive(notice, '2026-12-19')).toBe(false)
    expect(noticeActive(notice, '2026-12-25')).toBe(true)
    expect(noticeActive(notice, '2027-01-02')).toBe(false)
  })
})
