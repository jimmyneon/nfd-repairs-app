import { describe, expect, it } from 'vitest'
import { alertDismissalId, buildRepairListAlerts, isAlertDismissalId } from '@/lib/repair-list-alerts'

const enquiry = { id: 'enquiry-1', enquiry_ref: 'ENQ-1', enquiry_type: 'repair_quote', status: 'approved', customer_name: 'Customer', device_make: 'Apple', device_model: 'iPhone 12', quoted_price: 50, created_at: '2026-11-01T12:00:00Z' }
const job: any = { id: 'job-1', job_ref: 'NFD-1', status: 'AWAITING_DEVICE', customer_name: 'Customer', device_make: 'Apple', device_model: 'iPhone 12', device_in_shop: false }
const build = (e: any = enquiry) => buildRepairListAlerts({ enquiries: [e], jobs: [], reminder: null })
describe('repair list event versions', () => {
  it('does not revive a dismissed quote for staff notes or background reminders', () => {
    const original = alertDismissalId(build()[0])
    expect(alertDismissalId(build({ ...enquiry, updated_at: '2026-11-30', staff_notes: 'Checked supplier', reminder_last_attempt_at: '2026-11-30' })[0])).toBe(original)
  })
  it.each([
    { customer_activity_at: '2026-11-30T12:00:00Z' },
    { staff_review_requested_at: '2026-11-30T12:00:00Z' },
    { status: 'pending', quoted_price: null },
    { quoted_price: 70 },
    { customer_notes: JSON.stringify([{ type: 'customer_sms', timestamp: '2026-11-30T12:00:00Z' }]) },
  ])('keeps genuinely changed customer events new: %o', patch => {
    expect(alertDismissalId(build({ ...enquiry, ...patch })[0])).not.toBe(alertDismissalId(build()[0]))
  })
  it.each([{ staff_handled_at: '2026-11-30' }, { converted_to_job: true }, { converted_job_id: 'job' }, { status: 'rejected' }])('omits dealt-with enquiries: %o', patch => {
    expect(build({ ...enquiry, ...patch })).toEqual([])
  })
  it('does not duplicate postal jobs as ordinary awaiting-device alerts', () => {
    const result = buildRepairListAlerts({ jobs: [{ ...job, source: 'hdmi_repair_uk' }], enquiries: [], reminder: null })
    expect(result).toHaveLength(1); expect(result[0].id).toBe('postal:job-1')
  })
  it('uses a separate event for a new customer arrival', () => {
    const buildArrival = (date: string) => buildRepairListAlerts({ jobs: [{ ...job, customer_arrived_at: date }], enquiries: [], reminder: null })
    const first = buildArrival(new Date().toISOString()), second = buildArrival(new Date(Date.now() - 1000).toISOString())
    expect(first).toHaveLength(1); expect(first[0].urgent).toBe(true)
    expect(alertDismissalId(first[0])).not.toBe(alertDismissalId(second[0]))
  })
  it('keeps each missing profitability day separate so dismissing yesterday does not hide tomorrow', () => {
    const result = buildRepairListAlerts({ jobs: [], enquiries: [], reminder: { show: true, missing_dates: ['2026-11-30', '2026-11-28'] } })
    expect(result.map(x => x.id)).toEqual(['profitability:2026-11-28', 'profitability:2026-11-30'])
  })
  it('does not mutate customer statuses or job data while building alerts', () => {
    const saved = JSON.stringify({ job, enquiry })
    buildRepairListAlerts({ jobs: [job], enquiries: [enquiry], reminder: null })
    expect(JSON.stringify({ job, enquiry })).toBe(saved)
  })
  it.each(['bad', '[]', JSON.stringify(['unsupported:id', 'v1']), JSON.stringify(['enquiry:id', '']), JSON.stringify(['enquiry:id', 'x'.repeat(1100)])])('rejects invalid dismissal records: %s', value => {
    expect(isAlertDismissalId(value)).toBe(false)
  })
  it('accepts all generated dismissal IDs', () => {
    const alerts = buildRepairListAlerts({ jobs: [job], enquiries: [enquiry], reminder: { show: true, missing_dates: ['2026-11-30'] } })
    expect(alerts.every(alert => isAlertDismissalId(alertDismissalId(alert)))).toBe(true)
    expect(alerts.every(alert => !/[",\\]/.test(alertDismissalId(alert)))).toBe(true)
  })
})
