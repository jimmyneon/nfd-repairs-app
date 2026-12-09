export type TrackingActivityEntry = {
  id: string
  kind: 'visit' | 'update'
  timestamp: string
  title: string
  detail: string | null
}

export type TrackingActivityData = {
  entries: TrackingActivityEntry[]
  totalVisits: number
  visitsLast24h: number
  viewsSinceUpdate: number
  lastVisitAt: string | null
  lastUpdateAt: string
}

/** Best-effort descriptions from the existing user agent; no fingerprinting. */
export function describeTrackingVisitor(userAgent: string | null | undefined): string {
  const ua = userAgent || ''
  if (!ua) return 'Device details unavailable'
  if (/bot|crawler|spider|preview|slurp|facebookexternalhit/i.test(ua)) return 'Likely automated link preview or crawler'

  const device = /ipad|tablet|android(?!.*mobile)/i.test(ua) ? 'Tablet'
    : /mobile|iphone|ipod/i.test(ua) ? 'Phone'
    : /windows|macintosh|linux|cros/i.test(ua) ? 'Computer' : 'Unknown device'
  const os = /iphone|ipad|ipod/i.test(ua) ? 'iOS'
    : /android/i.test(ua) ? 'Android'
    : /cros/i.test(ua) ? 'ChromeOS'
    : /windows/i.test(ua) ? 'Windows'
    : /macintosh/i.test(ua) ? 'macOS'
    : /linux/i.test(ua) ? 'Linux' : null
  const browser = /edg(?:e|a|ios)?\//i.test(ua) ? 'Edge'
    : /samsungbrowser\//i.test(ua) ? 'Samsung Internet'
    : /opr\/|opera/i.test(ua) ? 'Opera'
    : /firefox\/|fxios\//i.test(ua) ? 'Firefox'
    : /chrome\/|crios\//i.test(ua) ? 'Chrome'
    : /safari\//i.test(ua) ? 'Safari' : null
  return [device, os, browser].filter(Boolean).join(' · ')
}

export function buildTrackingActivity(
  views: { id: string; viewed_at: string; user_agent?: string | null }[],
  events: { id: string; created_at: string; message: string }[],
  lastUpdateAt: string,
  currentStatus: string,
): TrackingActivityEntry[] {
  const entries: TrackingActivityEntry[] = views.map(view => ({
    id: `visit-${view.id}`, kind: 'visit', timestamp: view.viewed_at,
    title: 'Tracking link viewed', detail: describeTrackingVisitor(view.user_agent),
  }))
  for (const event of events) {
    entries.push({ id: `update-${event.id}`, kind: 'update', timestamp: event.created_at,
      title: 'Repair status updated', detail: event.message })
  }
  // Some older jobs have a status timestamp without a matching job_event.
  if (!events.some(event => Math.abs(Date.parse(event.created_at) - Date.parse(lastUpdateAt)) < 1000)) {
    entries.push({ id: 'current-status', kind: 'update', timestamp: lastUpdateAt,
      title: 'Repair status updated', detail: currentStatus })
  }
  return entries.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
}
