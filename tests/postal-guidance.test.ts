import {describe,it,expect} from 'vitest'
import {validateIncomingInspection,INSPECTION_CHOICES} from '@/lib/postal-guidance'
const checklist=Object.fromEntries(Object.entries(INSPECTION_CHOICES).map(([k,v])=>[k,v.choices[0]]))
describe('guided postal inspection',()=>{
 it('generates a report from serial and taps without requiring typing',()=>{const r=validateIncomingInspection({serial:'S01-ABC',checklist});expect(r?.reportText).toContain('S01-ABC');expect(r?.reportText).toContain('Packaging on arrival: Good')})
 it('requires condition choices and serial or documented exception',()=>{expect(validateIncomingInspection({serial:'',checklist})).toBeNull();expect(validateIncomingInspection({serial:'ABC',checklist:{}})).toBeNull();expect(validateIncomingInspection({serial:'',checklist:{...checklist,serialUnavailable:true,notes:'Serial label damaged'}})).not.toBeNull()})
})
