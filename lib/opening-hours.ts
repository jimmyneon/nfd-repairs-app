/**
 * Opening hours — one resolver for every surface (public API / AI Desk,
 * SMS auto-replies, missed-call texts).
 *
 * Weekly hours are the default; `special_dates` (admin_settings) override
 * them for specific dates, Google Business Profile style: a date or range,
 * either closed or with its own hours. All dates are Europe/London
 * calendar dates as 'YYYY-MM-DD'.
 */

export type DayHours = {
  isOpen: boolean
  formatted: string
  open?: string | null
  close?: string | null
}

export type WeeklyHours = Record<string, DayHours>

export type SpecialDate = {
  start: string
  end?: string | null
  closed: boolean
  open?: string | null
  close?: string | null
  label?: string | null
}

export type ResolvedDay = DayHours & {
  date: string
  day: string
  special: boolean
  label: string | null
}

export type HolidayNotice = {
  active?: boolean
  note?: string | null
  start_date?: string | null
  expiry_date?: string | null
} | null

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export const FALLBACK_HOURS: WeeklyHours = {
  Sunday:    { isOpen: false, formatted: 'Closed' },
  Monday:    { isOpen: true,  formatted: '10:00 AM - 5:00 PM', open: '10:00', close: '17:00' },
  Tuesday:   { isOpen: false, formatted: 'Closed' },
  Wednesday: { isOpen: true,  formatted: '10:00 AM - 5:00 PM', open: '10:00', close: '17:00' },
  Thursday:  { isOpen: true,  formatted: '10:00 AM - 5:00 PM', open: '10:00', close: '17:00' },
  Friday:    { isOpen: true,  formatted: '10:00 AM - 5:00 PM', open: '10:00', close: '17:00' },
  Saturday:  { isOpen: true,  formatted: '10:00 AM - 3:00 PM', open: '10:00', close: '15:00' },
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

/** Today's London calendar date, weekday and minutes past midnight. */
export function londonNow(now = new Date()): { date: string; dayIdx: number; minutes: number; time: string } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now)
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? '00'
  const date = `${get('year')}-${get('month')}-${get('day')}`
  const hour = Number(get('hour'))
  const minute = Number(get('minute'))
  return {
    date,
    dayIdx: dayIndexOf(date),
    minutes: hour * 60 + minute,
    time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  }
}

/** Calendar arithmetic on 'YYYY-MM-DD' — timezone-free (UTC noon anchor). */
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export function dayIndexOf(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay()
}

/** '17:00' → '5:00 PM' — matches the weekly-hours formatting. */
export function formatTime(t: string): string {
  const [h, m] = t.split(':').map(Number)
  const suffix = h >= 12 ? 'PM' : 'AM'
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${suffix}`
}

/** 'Friday 2 January' */
export function formatLongDate(date: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long',
  }).format(new Date(`${date}T12:00:00Z`))
}

/** Validate stored special dates; drops malformed rows and ones fully in the past. */
export function parseSpecialDates(raw: unknown, today = londonNow().date): SpecialDate[] {
  const value = typeof raw === 'string' ? safeJson(raw) : raw
  if (!Array.isArray(value)) return []
  return value.flatMap((row): SpecialDate[] => {
    if (!row || typeof row !== 'object') return []
    const r = row as Record<string, unknown>
    const start = typeof r.start === 'string' && DATE_RE.test(r.start) ? r.start : null
    if (!start) return []
    const end = typeof r.end === 'string' && DATE_RE.test(r.end) && r.end >= start ? r.end : start
    if (end < today) return []
    const open = typeof r.open === 'string' && TIME_RE.test(r.open) ? r.open : null
    const close = typeof r.close === 'string' && TIME_RE.test(r.close) ? r.close : null
    // "Open" with missing/invalid times can't be honoured — treat as closed
    // rather than guess hours we'd then tell customers.
    const closed = r.closed === true || !open || !close || close <= open
    const label = typeof r.label === 'string' && r.label.trim() ? r.label.trim().slice(0, 60) : null
    return [{ start, end, closed, open: closed ? null : open, close: closed ? null : close, label }]
  }).sort((a, b) => a.start.localeCompare(b.start))
}

export function specialFor(specials: SpecialDate[], date: string): SpecialDate | null {
  return specials.find(s => date >= s.start && date <= (s.end || s.start)) ?? null
}

/** Effective hours for one calendar date — special dates win over the weekly pattern. */
export function hoursOn(weekly: WeeklyHours, specials: SpecialDate[], date: string): ResolvedDay {
  const day = DAY_NAMES[dayIndexOf(date)]
  const special = specialFor(specials, date)
  if (special) {
    if (special.closed || !special.open || !special.close) {
      return { date, day, special: true, label: special.label ?? null, isOpen: false, formatted: 'Closed', open: null, close: null }
    }
    return {
      date, day, special: true, label: special.label ?? null, isOpen: true,
      formatted: `${formatTime(special.open)} - ${formatTime(special.close)}`,
      open: special.open, close: special.close,
    }
  }
  const base = weekly[day] || FALLBACK_HOURS[day]
  return {
    date, day, special: false, label: null,
    isOpen: Boolean(base?.isOpen),
    formatted: base?.formatted ?? 'Closed',
    open: base?.open ?? null,
    close: base?.close ?? null,
  }
}

function toMinutes(t?: string | null): number | null {
  if (!t) return null
  const [h, m] = String(t).split(':').map(Number)
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null
}

export type NextOpen = {
  date: string
  day: string
  open: string
  /** 'today' | 'tomorrow' | 'Friday' (within a week) | 'Friday 2 January' */
  when: string
}

export type HoursStatus = {
  currentDay: string
  currentTime: string
  isOpen: boolean
  today: ResolvedDay
  nextOpen: NextOpen | null
  /** Special dates in the next three weeks, one entry per date. */
  upcomingSpecial: ResolvedDay[]
}

const LOOKAHEAD_DAYS = 45
const UPCOMING_DAYS = 21

export function hoursStatus(weekly: WeeklyHours, specials: SpecialDate[], now = new Date()): HoursStatus {
  const { date, minutes, time } = londonNow(now)
  const today = hoursOn(weekly, specials, date)
  const open = toMinutes(today.open)
  const close = toMinutes(today.close)
  const isOpen = today.isOpen && open !== null && close !== null && minutes >= open && minutes < close

  let nextOpen: NextOpen | null = null
  if (!isOpen) {
    // After a holiday closure, "back Saturday" is vague — name the date.
    let crossedSpecial = false
    for (let i = 0; i <= LOOKAHEAD_DAYS; i++) {
      const d = hoursOn(weekly, specials, addDays(date, i))
      const o = toMinutes(d.open)
      if (!d.isOpen || o === null || !d.open) {
        if (d.special) crossedSpecial = true
        continue
      }
      if (i === 0 && minutes >= o) continue
      nextOpen = {
        date: d.date,
        day: d.day,
        open: d.open,
        when: i === 0 ? 'today' : i === 1 ? 'tomorrow' : i < 7 && !crossedSpecial ? d.day : formatLongDate(d.date),
      }
      break
    }
  }

  const upcomingSpecial: ResolvedDay[] = []
  for (let i = 0; i < UPCOMING_DAYS; i++) {
    const d = hoursOn(weekly, specials, addDays(date, i))
    if (d.special) upcomingSpecial.push(d)
  }

  return { currentDay: today.day, currentTime: time, isOpen, today, nextOpen, upcomingSpecial }
}

/**
 * Weekday-keyed view of the next 7 days with special dates applied — lets
 * weekday-based logic ("can I come Thursday?") stay date-correct, since
 * each weekday name maps to exactly one date in the coming week.
 */
export function effectiveWeek(weekly: WeeklyHours, specials: SpecialDate[], now = new Date()): WeeklyHours {
  const { date } = londonNow(now)
  const out: WeeklyHours = {}
  for (let i = 0; i < 7; i++) {
    const d = hoursOn(weekly, specials, addDays(date, i))
    out[d.day] = { isOpen: d.isOpen, formatted: d.formatted, open: d.open, close: d.close }
  }
  return out
}

/** Holiday message is shown only inside its optional start/expiry window. */
export function noticeActive(notice: HolidayNotice, today = londonNow().date): boolean {
  if (!notice?.active || !notice.note?.trim()) return false
  if (notice.start_date && DATE_RE.test(notice.start_date) && today < notice.start_date) return false
  if (notice.expiry_date && DATE_RE.test(notice.expiry_date) && today > notice.expiry_date) return false
  return true
}

/** One-line summary of upcoming special dates, e.g. for SMS replies. */
export function describeUpcomingSpecial(days: ResolvedDay[]): string[] {
  const lines: string[] = []
  let i = 0
  while (i < days.length) {
    let j = i
    // Merge consecutive dates with identical hours and label into a range.
    while (
      j + 1 < days.length &&
      days[j + 1].date === addDays(days[j].date, 1) &&
      days[j + 1].formatted === days[i].formatted &&
      days[j + 1].label === days[i].label
    ) j++
    const range = i === j
      ? formatLongDate(days[i].date)
      : `${formatLongDate(days[i].date)} – ${formatLongDate(days[j].date)}`
    const hours = days[i].isOpen ? days[i].formatted : 'Closed'
    lines.push(`${range}: ${hours}${days[i].label ? ` (${days[i].label})` : ''}`)
    i = j + 1
  }
  return lines
}

function safeJson(s: string): unknown {
  try { return JSON.parse(s) } catch { return null }
}

export type HoursConfig = {
  weeklyHours: WeeklyHours
  specials: SpecialDate[]
  notice: HolidayNotice
  googleMapsUrl: string | null
}

type SettingsClient = {
  from: (table: 'admin_settings') => {
    select: (cols: string) => {
      in: (col: string, keys: string[]) => PromiseLike<{ data: { key: string; value: unknown }[] | null }>
    }
  }
}

/** Load weekly hours, special dates and the holiday notice from admin_settings. */
export async function loadHoursConfig(supabase: unknown, logTag = 'opening-hours'): Promise<HoursConfig> {
  const config: HoursConfig = { weeklyHours: FALLBACK_HOURS, specials: [], notice: null, googleMapsUrl: null }
  try {
    const { data } = await (supabase as SettingsClient)
      .from('admin_settings')
      .select('key, value')
      .in('key', ['opening_hours', 'google_maps_link', 'special_hours', 'special_dates'])
    for (const s of data ?? []) {
      if (!s.value) continue
      const value = typeof s.value === 'string' && s.key !== 'google_maps_link' ? safeJson(s.value) : s.value
      if (s.key === 'opening_hours' && value && typeof value === 'object') config.weeklyHours = value as WeeklyHours
      else if (s.key === 'special_hours' && value && typeof value === 'object') config.notice = value as HolidayNotice
      else if (s.key === 'special_dates') config.specials = parseSpecialDates(value)
      else if (s.key === 'google_maps_link') config.googleMapsUrl = String(s.value)
    }
  } catch (e) {
    console.error(`[${logTag}] Failed to load opening hours, using fallback:`, e)
  }
  return config
}
