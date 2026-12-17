import { describe, expect, it } from 'vitest'
import { bookingPhoneError, isUkLandline, isLandlineCallPurpose, landlineConsentMessage } from '../lib/landline-contact'

describe('home phone booking contact', () => {
  it.each(['01590 123456', '+44 1590 123456', '0044 1590 123456', '441590123456', '020 1234 5678'])('recognises %s', number => {
    expect(isUkLandline(number)).toBe(true)
    expect(bookingPhoneError(number)).toBeUndefined()
  })
  it.each(['07123456789', '+447123456789', '+34912345678', '01590', 'hello'])('does not treat %s as a valid UK landline', number => {
    expect(isUkLandline(number)).toBe(false)
  })
  it('requires a valid number and recognises international numbers', () => {
    expect(bookingPhoneError('01590')).toBeTruthy()
    expect(bookingPhoneError('not a number')).toBeTruthy()
    expect(bookingPhoneError('+34912345678')).toBeUndefined()
  })
  it('binds consent to the same number regardless of formatting', () => {
    expect(landlineConsentMessage('01590 123456')).toBe(landlineConsentMessage('+441590123456'))
    expect(landlineConsentMessage('01590 123456')).not.toBe(landlineConsentMessage('01590 654321'))
  })
  it('allows only diagnostic and collection purposes', () => {
    expect(isLandlineCallPurpose('diagnostic_results')).toBe(true)
    expect(isLandlineCallPurpose('collection_chase')).toBe(true)
    for (const purpose of ['personalised_quote', 'quote_followup', 'marketing', undefined]) {
      expect(isLandlineCallPurpose(purpose)).toBe(false)
    }
  })
})
