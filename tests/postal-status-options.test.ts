import { describe, it, expect } from 'vitest'
import { POSTAL_MANUAL_STATUSES } from '@/lib/postal-repair'
import { jobStatusLabel } from '@/lib/constants'

describe('Postal repair manual statuses', () => {
  it('includes check-in, repair and testing but leaves postage, refunds and collection out', () => {
    expect(POSTAL_MANUAL_STATUSES).toContain('RECEIVED')
    expect(POSTAL_MANUAL_STATUSES).toContain('IN_REPAIR')
    expect(POSTAL_MANUAL_STATUSES).toContain('READY_TO_COLLECT')
    for (const status of ['COLLECTED','COMPLETED','CANCELLED','IN_STORAGE','AWAITING_DEPOSIT','DROPPED_OFF','AWAITING_WORKSHOP']) {
      expect(POSTAL_MANUAL_STATUSES).not.toContain(status)
    }
  })
  it('uses postal labels without changing walk-in labels', () => {
    expect(jobStatusLabel('READY_TO_COLLECT','hdmi_repair_uk')).toContain('return')
    expect(jobStatusLabel('READY_TO_COLLECT',null)).toBe('Ready to Collect')
  })
})
