import { describe, expect, it } from 'vitest'
import {
  EnquiryInboxRecord, compareEnquiries, enquiryHasNewReply, enquiryNextStep,
  getEnquiryQueue, isEnquiryAccepted, isEnquiryQuoteNeeded,
} from '@/lib/enquiry-inbox'

const enquiry = (overrides: Partial<EnquiryInboxRecord> = {}): EnquiryInboxRecord => ({
  id: 'one', enquiry_type: 'repair_quote', status: 'pending', created_at: '2026-11-28T10:00:00Z',
  ...overrides,
})

describe('enquiry work queues', () => {
  it.each([
    {}, { quoted_price: 80 }, { quote_sent_method: 'sms' },
    { quoted_price: 80, quote_sent_method: 'sms' },
    { status: 'approved', proceed_with_repair: true },
    { status: 'converted' },
    { enquiry_type: 'business' }, { enquiry_type: 'remote_support' },
    { hesitation_reason: 'need_more_info' },
  ])('keeps unhandled work visible: %o', overrides => {
    expect(getEnquiryQueue(enquiry(overrides))).toBe('inbox')
  })
  it.each([
    { quoted_price: 80, quote_sent_at: '2026-11-29T10:00:00Z' },
    { responded_at: '2026-11-29T10:00:00Z' },
    { status: 'more_info_requested' },
    { status: 'more_info_requested', hesitation_reason: 'need_more_info', responded_at: '2026-11-29T10:00:00Z' },
  ])('keeps quotes and staff replies awaiting a customer in waiting: %o', overrides => {
    expect(getEnquiryQueue(enquiry(overrides))).toBe('waiting')
  })
  it.each([
    { staff_handled_at: '2026-11-29T10:00:00Z' },
    { staff_handled_at: '2026-11-29T10:00:00Z', status: 'approved', proceed_with_repair: true },
    { status: 'rejected' }, { converted_to_job: true }, { converted_job_id: 'job' },
    { status: 'approved', enquiry_type: 'business' },
  ])('keeps handled, dismissed and booked records out of the first page: %o', overrides => {
    expect(getEnquiryQueue(enquiry(overrides))).toBe('history')
  })
  it('never interprets handling a quote as customer acceptance', () => {
    const quote = enquiry({ staff_handled_at: '2026-11-29T10:00:00Z' })
    expect(isEnquiryAccepted(quote)).toBe(false)
    expect(isEnquiryQuoteNeeded(quote)).toBe(false)
    expect(quote.status).toBe('pending')
  })
  it('returns a handled waiting quote for review without destroying quote delivery history', () => {
    const quote = enquiry({ quoted_price: 80, quote_sent_at: '2026-11-28T12:00:00Z', staff_review_requested_at: '2026-11-29T10:00:00Z' })
    expect(getEnquiryQueue(quote)).toBe('inbox')
    expect(enquiryNextStep(quote)).toContain('Returned to inbox')
    expect(getEnquiryQueue({ ...quote, quote_sent_at: '2026-11-30T10:00:00Z' })).toBe('waiting')
  })
  it('brings a new reply ahead of an earlier staff response, including historical SMS notes', () => {
    const quote = enquiry({ status: 'more_info_requested', responded_at: '2026-11-28T12:00:00Z', customer_notes: JSON.stringify([{ type: 'customer_sms', timestamp: '2026-11-29T10:00:00Z', message: 'Can you help?' }]) })
    expect(enquiryHasNewReply(quote)).toBe(true)
    expect(getEnquiryQueue(quote)).toBe('inbox')
    expect(getEnquiryQueue({ ...quote, responded_at: '2026-11-30T10:00:00Z' })).toBe('waiting')
  })
  it('does not treat a staff note or reminder timestamp as a new customer reply', () => {
    const quote = enquiry({ responded_at: '2026-11-28T12:00:00Z', updated_at: '2026-11-30T10:00:00Z', customer_notes: 'Some free-text notes' })
    expect(enquiryHasNewReply(quote)).toBe(false)
    expect(getEnquiryQueue(quote)).toBe('waiting')
  })
  it('puts accepted repairs and customer replies before routine reviews', () => {
    const accepted = enquiry({ id: 'accepted', proceed_with_repair: true })
    const reply = enquiry({ id: 'reply', customer_activity_at: '2026-11-30T10:00:00Z' })
    const priceNeeded = enquiry({ id: 'price' })
    const routine = enquiry({ id: 'routine', quoted_price: 80 })
    expect([routine, priceNeeded, reply, accepted].sort(compareEnquiries).map(e => e.id)).toEqual(['accepted', 'reply', 'price', 'routine'])
  })
})
