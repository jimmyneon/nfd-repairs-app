// Advanced diagnostics is a sub-stage, never a replacement for the existing job status.
export const DIAGNOSTIC_STAGES = {
  fault_identification: 'Fault identification',
  component_investigation: 'Component-level investigation',
  awaiting_components: 'Awaiting specialist components',
  component_testing: 'Component replacement and testing',
  further_investigation: 'Further investigation required',
  viability_review: 'Repair viability assessment',
} as const

export type DiagnosticStage = keyof typeof DIAGNOSTIC_STAGES
export type DiagnosticState = {
  status: string
  status_changed_at?: string | null
  tracking_visit_started_at?: string | null
  repair_agreed_at?: string | null
  advanced_diagnostic_started_at?: string | null
  advanced_diagnostic_stage?: DiagnosticStage | null
  advanced_diagnostic_review_by?: string | null
  diagnostic_stop_requested_at?: string | null
}
export function isDiagnosticStage(value: unknown): value is DiagnosticStage {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(DIAGNOSTIC_STAGES, value)
}
export function isActiveDiagnostic(job: DiagnosticState) {
  const agreement = job.repair_agreed_at
  const agreed = !!agreement && (!job.tracking_visit_started_at || Date.parse(agreement) >= Date.parse(job.tracking_visit_started_at))
  return job.status === 'DIAGNOSTIC' && !agreed
}
export function diagnosticReview(job: DiagnosticState, now = Date.now()) {
  if (!isActiveDiagnostic(job) || !job.advanced_diagnostic_started_at) return null
  const started = new Date(job.advanced_diagnostic_started_at)
  if (!Number.isFinite(started.getTime())) return null
  const dateKey = (value: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(value)
  const calendarDate = (value: Date) => {
    const parts = dateKey(value)
    const part = (type: string) => Number(parts.find(p => p.type === type)?.value)
    return Date.UTC(part('year'), part('month') - 1, part('day'))
  }
  const start = calendarDate(started)
  const day = 86400000
  const earliest = new Date(start + 21 * day)
  const originalLatest = new Date(start + 28 * day)
  const extension = job.advanced_diagnostic_review_by ? new Date(job.advanced_diagnostic_review_by + 'T00:00:00Z') : null
  const extended = !!extension && extension.getTime() > originalLatest.getTime()
  const latest = extended ? extension! : originalLatest
  const today = calendarDate(new Date(now))
  return {
    earliest, latest, extended,
    state: today >= latest.getTime() ? 'decision_due' as const : !extended && today >= earliest.getTime() ? 'review_due' as const : 'in_progress' as const,
  }
}
export function formatDiagnosticDate(date: Date) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'short', year: 'numeric' }).format(date)
}
