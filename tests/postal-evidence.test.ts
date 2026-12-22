import {describe, expect, it} from 'vitest'
import {isPostalRepair,postalEvidenceCanContinue} from '@/lib/postal-repair'
const missing = {inspectionPhoto:false, inspectionReport:false, testPhotos:0, selectedTestPhotos:0}
describe('postal evidence gate', () => {
  it('is only for the PS5 postal source', () => {
    expect(isPostalRepair({source:'hdmi_repair_uk'})).toBe(true)
    for (const source of [null, 'walk_in', 'nfdr', 'website']) expect(isPostalRepair({source})).toBe(false)
  })
  it('requires both saved inspection items', () => {
    expect(postalEvidenceCanContinue('DIAGNOSTIC',null)).toBe(false)
    expect(postalEvidenceCanContinue('DIAGNOSTIC',{...missing,inspectionPhoto:true})).toBe(false)
    expect(postalEvidenceCanContinue('DIAGNOSTIC',{...missing,inspectionReport:true})).toBe(false)
    expect(postalEvidenceCanContinue('DIAGNOSTIC',{...missing,inspectionPhoto:true,inspectionReport:true})).toBe(true)
  })
  it('requires precisely one selected proof photo for successful completion', () => {
    expect(postalEvidenceCanContinue('IN_REPAIR',{...missing,testPhotos:2})).toBe(false)
    expect(postalEvidenceCanContinue('IN_REPAIR',{...missing,testPhotos:2, selectedTestPhotos:2})).toBe(false)
    expect(postalEvidenceCanContinue('IN_REPAIR',{...missing,testPhotos:2, selectedTestPhotos:1})).toBe(true)
    expect(postalEvidenceCanContinue('RECEIVED',null)).toBe(true)
  })
})
