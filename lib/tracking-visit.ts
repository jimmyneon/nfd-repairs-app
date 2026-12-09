export type TrackingEvent = { created_at: string; status: string | null }
/** Historical reports stay accessible; only current-visit status events drive progress. */
export function currentVisitEvents(
  events: TrackingEvent[],
  startedAt?: string | null,
) {
  if (!startedAt) return events
  const start = Date.parse(startedAt)
  return Number.isFinite(start)
    ? events.filter((event) => Date.parse(event.created_at) >= start)
    : events
}
export function approvalInCurrentVisit(
  approvedAt?: string | null,
  startedAt?: string | null,
) {
  return (
    !!approvedAt &&
    (!startedAt || Date.parse(approvedAt) >= Date.parse(startedAt))
  )
}
