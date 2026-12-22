import { describe, expect, it } from 'vitest'
import { postalCustomerTrackingUrl } from '@/lib/postal-repair'

describe('postal customer tracking link', () => {
  it('keeps the signed PS5 customer URL intact', () => {
    const link = 'https://ps5hdmirepair.co.uk/track/booking.expiry.signature'
    expect(postalCustomerTrackingUrl(link)).toBe(link)
  })
  it('rejects missing, local, and lookalike tracking URLs', () => {
    for (const link of [null, '', 'https://nfdr.uk/t/123', 'https://ps5hdmirepair.co.uk.evil.test/track/token', 'https://ps5hdmirepair.co.uk/track/', 'http://ps5hdmirepair.co.uk/track/token']) expect(postalCustomerTrackingUrl(link)).toBeNull()
  })
})

import { postalWorkshopNextAction } from '@/lib/postal-repair'
describe('postal next steps', () => {
  it('starts the agreed repair directly after check-in and then confirms testing', () => {
    expect(postalWorkshopNextAction('RECEIVED')).toEqual({status:'DIAGNOSTIC',label:'Incoming inspection'})
    expect(postalWorkshopNextAction('DIAGNOSTIC')?.status).toBe('IN_REPAIR')
    expect(postalWorkshopNextAction('IN_REPAIR')?.status).toBe('READY_TO_COLLECT')
    expect(postalWorkshopNextAction('READY_TO_COLLECT')).toBeNull()
    expect(postalWorkshopNextAction('COLLECTED')).toBeNull()
  })
})
