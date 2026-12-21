import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isWithinShopSendingHours } from '@/lib/resilience'
import { isQuoteFollowupDue, isShopOpenOnDate } from '@/lib/quote-followup'
import { FALLBACK_HOURS, parseSpecialDates } from '@/lib/opening-hours'

describe('scheduled customer SMS hours', () => {
  it.each([true, false, null])('honours the live database result %s', async data => {
    const rpc = vi.fn().mockResolvedValue({ data, error: null })
    expect(await isWithinShopSendingHours({ rpc } as unknown as SupabaseClient)).toBe(data === true)
    expect(rpc).toHaveBeenCalledWith('automatic_sms_allowed')
  })
  it('fails closed when the database returns an error or is unreachable', async () => {
    const rpc = vi.fn().mockResolvedValueOnce({ data: true, error: { message: 'unavailable' } })
      .mockRejectedValueOnce(new Error('offline'))
    const db = { rpc } as unknown as SupabaseClient
    expect(await isWithinShopSendingHours(db)).toBe(false)
    expect(await isWithinShopSendingHours(db)).toBe(false)
  })
  it('honours Christmas date ranges when counting quote trading days', () => {
    const specials = parseSpecialDates([
      { start: '2026-12-25', end: '2026-12-26', closed: true },
      { start: '2026-12-29', closed: false, open: '10:00', close: '12:00' },
    ], '2026-12-24')
    const enquiry = { enquiry_type: 'repair_quote', status: 'pending', customer_name: 'Example Customer',
      customer_phone: '07700900001', quoted_price: 50, quote_sent_method: 'sms', quote_sent_at: '2026-12-24T12:00:00Z' }
    expect(isShopOpenOnDate(FALLBACK_HOURS, new Date('2026-12-25T10:00:00Z'), specials)).toBe(false)
    expect(isQuoteFollowupDue(enquiry, FALLBACK_HOURS, new Date('2026-12-28T10:30:00Z'), specials)).toBe(false)
    expect(isQuoteFollowupDue(enquiry, FALLBACK_HOURS, new Date('2026-12-29T10:30:00Z'), specials)).toBe(true)
  })
})
