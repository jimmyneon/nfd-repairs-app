import { describe, expect, it } from 'vitest'
import { EnquiryInboxRecord, enquiryActionLabel, enquiryCategory, enquiryChannel, enquiryNextStep, enquirySubmissionSource, getEnquiryQueue, isEnquiryQuoteNeeded } from '@/lib/enquiry-inbox'

const record = (extra: Partial<EnquiryInboxRecord> = {}): EnquiryInboxRecord => ({ id: 'one', enquiry_type: 'business', status: 'pending', created_at: '2026-11-30T10:00:00Z', ...extra })

describe('enquiry channels and work categories', () => {
  it('uses a staff-corrected channel without rewriting quote intent', () => {
    const corrected = record({ intake_channel: 'phone', quote_source: 'reserve_for_payday' })
    expect(enquiryChannel(corrected).key).toBe('phone')
    expect(enquiryCategory(corrected).key).toBe('phone_message')
    expect(corrected.quote_source).toBe('reserve_for_payday')
    expect(enquiryChannel(record({ intake_channel: 'unknown', additional_info: 'Caller wants a quote' })).key).toBe('unknown')
  })
  it('names legacy callback requests without guessing where they came from', () => {
    const callback = record({ help_type: 'Callback request for MacBook repair' })
    expect(enquiryCategory(callback).label).toBe('Call request')
    expect(enquiryChannel(callback).key).toBe('unknown')
  })
  it.each(['ai-desk-phone', 'ai-desk-quote-request', 'ai-desk'])('recognises explicit phone source %s', quote_source => {
    expect(enquiryChannel(record({ quote_source })).key).toBe('phone')
    expect(enquiryCategory(record({ quote_source })).key).toBe('phone_message')
  })
  it('keeps phone messages separate from requests for a repair price', () => {
    const message = record({ quote_source: 'ai-desk-phone', help_type: 'Repair status query' })
    const quote = { ...message, enquiry_type: 'repair_quote' }
    expect(enquiryActionLabel(message)).toBe('Phone message')
    expect(isEnquiryQuoteNeeded(message)).toBe(false)
    expect(enquiryNextStep(message)).toContain('caller’s request')
    expect(enquiryActionLabel(quote)).toBe('Phone quote')
    expect(enquiryNextStep(quote)).toContain('prepare a price')
  })
  it.each(['personalised', 'personalized'])('normalises %s while preserving the website channel', quote_type => {
    const quote = record({ enquiry_type: 'repair_quote', quote_source: 'instant_quote_form', quote_type })
    expect(enquiryCategory(quote)).toEqual({ key: 'personalised_quote', label: 'Personalised quote' })
    expect(enquiryChannel(quote).key).toBe('website')
  })
  it('recognises acceptance regardless of channel and keeps handled acceptance in history', () => {
    const accepted = record({ enquiry_type: 'repair_quote', quote_source: 'ai-desk-phone', proceed_with_repair: true })
    expect(enquiryActionLabel(accepted)).toBe('Quote accepted')
    expect(enquiryChannel(accepted).key).toBe('phone')
    const handled = { ...accepted, staff_handled_at: '2026-11-30T12:00:00Z' }
    expect(enquiryActionLabel(handled)).toBe('Dealt with')
    expect(getEnquiryQueue(handled)).toBe('history')
    expect(enquiryCategory(handled).key).toBe('accepted')
  })
  it('does not interpret an online price or preferred SMS contact as acceptance or origin', () => {
    const quote = record({ enquiry_type: 'repair_quote', quote_source: 'instant_quote_form', quoted_price: 80 })
    expect(enquiryCategory(quote).key).toBe('quote')
    expect(enquiryChannel({ ...quote, preferred_contact_method: 'sms' } as any).key).toBe('website')
  })
  it('infers old calls only from explicit original caller wording and identifies that inference', () => {
    expect(enquiryChannel(record({ additional_info: 'Caller wants to check the status of a repair.' }))).toMatchObject({ key: 'phone', inferred: true })
    expect(enquiryChannel(record({ help_type: 'iPhone battery', additional_info: 'Please send a quote by phone.' })).key).toBe('unknown')
    expect(enquiryChannel({ ...record(), staff_notes: '[AI Call] Outcome: completed' } as any).key).toBe('unknown')
    expect(enquiryChannel(record({ quote_source: 'instant_quote_form', additional_info: 'Caller followed up later.' })).key).toBe('website')
  })
  it('retains an unknown source rather than inventing a website or telephone origin', () => {
    expect(enquiryChannel(record()).key).toBe('unknown')
    expect(enquiryChannel(record({ quote_source: 'future-import' })).key).toBe('unknown')
    expect(enquiryCategory(record()).label).toBe('Message')
  })
  it('shows a new text reply as the action while retaining original website origin', () => {
    const reply = record({ enquiry_type: 'repair_quote', quote_source: 'instant_quote_form', quoted_price: 80, quote_sent_at: '2026-11-30T11:00:00Z', customer_notes: JSON.stringify([{ type: 'customer_sms', timestamp: '2026-11-30T12:00:00Z' }]) })
    expect(enquiryActionLabel(reply)).toBe('New text reply')
    expect(enquiryChannel(reply).key).toBe('website')
    expect(enquiryActionLabel({ ...reply, responded_at: '2026-11-30T13:00:00Z' })).toBe('Quote sent')
  })
  it('does not label a newer non-SMS update as a text reply', () => {
    expect(enquiryActionLabel(record({ customer_activity_at: '2026-11-30T13:00:00Z', customer_notes: JSON.stringify([{ type: 'customer_sms', timestamp: '2026-11-30T12:00:00Z' }]) }))).toBe('Customer update')
  })
  it('saves the channel for new AI Desk messages even when they are stored as business enquiries', () => {
    expect(enquirySubmissionSource(null, 'ai-desk')).toBe('ai-desk-phone')
    expect(enquirySubmissionSource('instant_quote_form', 'ai-desk')).toBe('ai-desk-phone')
    expect(enquirySubmissionSource('ai-desk-quote-request', 'ai-desk')).toBe('ai-desk-quote-request')
    expect(enquirySubmissionSource('instant_quote_form')).toBe('instant_quote_form')
    expect(enquirySubmissionSource()).toBeNull()
  })
})
