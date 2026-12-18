import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import {
  DAY_NAMES, FALLBACK_HOURS, hoursStatus, noticeActive, parseSpecialDates,
  type HolidayNotice, type SpecialDate, type WeeklyHours,
} from '@/lib/opening-hours'

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 200,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  })
}

const DEFAULT_MAPS_URL = 'https://maps.app.goo.gl/oVczouUePXkRbrKb7'

function buildResponse(weeklyHours: WeeklyHours, specials: SpecialDate[], notice: HolidayNotice, googleMapsUrl: string) {
  // Europe/London throughout — Vercel runs in UTC.
  const status = hoursStatus(weeklyHours, specials)
  const nextOpen = status.nextOpen
    ? `${status.nextOpen.when.charAt(0).toUpperCase()}${status.nextOpen.when.slice(1)} at ${status.nextOpen.open}`
    : null

  return {
    businessName: 'New Forest Device Repairs',
    currentStatus: { isOpen: status.isOpen, currentTime: status.currentTime, currentDay: status.currentDay },
    today: {
      day: status.today.day,
      date: status.today.date,
      hours: status.today.formatted,
      open: status.today.open || null,
      close: status.today.close || null,
      isOpen: status.today.isOpen,
      special: status.today.special,
      label: status.today.label,
    },
    nextOpen,
    nextOpenDate: status.nextOpen?.date ?? null,
    // The normal week — special dates are listed separately below.
    weeklySchedule: DAY_NAMES.map(day => ({
      day,
      isOpen: weeklyHours[day]?.isOpen ?? false,
      formatted: weeklyHours[day]?.formatted ?? 'Closed',
      open: weeklyHours[day]?.open ?? null,
      close: weeklyHours[day]?.close ?? null,
    })),
    // Dates in the next three weeks that differ from the normal week.
    specialDates: status.upcomingSpecial.map(d => ({
      date: d.date, day: d.day, isOpen: d.isOpen, hours: d.formatted,
      open: d.open ?? null, close: d.close ?? null, label: d.label,
    })),
    specialHours: { active: noticeActive(notice), note: notice?.note ?? null },
    googleMapsUrl,
  }
}

const parse = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : value)

export async function GET() {
  let weeklyHours: WeeklyHours = FALLBACK_HOURS
  let specials: SpecialDate[] = []
  let notice: HolidayNotice = null
  let googleMapsUrl = DEFAULT_MAPS_URL

  try {
    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )
    const { data: settings } = await supabase
      .from('admin_settings')
      .select('key, value')
      .in('key', ['opening_hours', 'google_maps_link', 'special_hours', 'special_dates'])

    for (const setting of settings ?? []) {
      if (!setting.value) continue
      try {
        if (setting.key === 'opening_hours') {
          const parsed = parse(setting.value)
          if (parsed && typeof parsed === 'object') weeklyHours = parsed
        } else if (setting.key === 'google_maps_link') {
          googleMapsUrl = typeof setting.value === 'string' ? setting.value : String(setting.value)
        } else if (setting.key === 'special_hours') {
          const parsed = parse(setting.value)
          if (parsed && typeof parsed === 'object') notice = parsed
        } else if (setting.key === 'special_dates') {
          specials = parseSpecialDates(setting.value)
        }
      } catch (e) {
        console.error(`[opening-hours] Failed to parse ${setting.key}:`, e)
      }
    }
  } catch (error) {
    console.error('Error in opening-hours API, using fallback:', error)
  }

  return NextResponse.json(buildResponse(weeklyHours, specials, notice, googleMapsUrl), {
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300',
    },
  })
}
