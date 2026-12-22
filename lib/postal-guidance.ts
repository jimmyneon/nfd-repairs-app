export const INSPECTION_CHOICES = {
  packaging: {label:'Packaging on arrival', choices:['Good','Inadequate','Damaged']},
  condition: {label:'Console exterior', choices:['Good','Light marks','Heavy marks or damage']},
  port: {label:'HDMI port', choices:['Visibly damaged','Loose','No visible damage','Not inspected']},
  dust: {label:'Dust / contamination', choices:['Light','Moderate','Heavy','Not inspected']},
  power: {label:'Power on', choices:['Powers on','No power','Not tested']},
  accessories: {label:'Contents', choices:['Console only','Console and cables','Other accessories']},
} as const
export type InspectionChecklist = Record<keyof typeof INSPECTION_CHOICES,string> & { notes:string; serialUnavailable:boolean }
export function validateIncomingInspection(input: any) {
  const serial=typeof input?.serial==='string'?input.serial.trim().slice(0,120):''
  const choices=input?.checklist
  if (!choices || (!serial && choices.serialUnavailable!==true)) return null
  const checklist:any={}
  for(const [key,field] of Object.entries(INSPECTION_CHOICES)) {
    if(!(field.choices as readonly string[]).includes(choices[key])) return null
    checklist[key]=choices[key]
  }
  checklist.notes=typeof choices.notes==='string'?choices.notes.trim().slice(0,2000):''
  checklist.serialUnavailable=!serial && choices.serialUnavailable===true
  if(checklist.serialUnavailable && !checklist.notes) return null
  const reportText=['Serial number: '+(serial || 'Unavailable — see notes'),...Object.entries(INSPECTION_CHOICES).map(([key,field])=>field.label+': '+checklist[key]),...(checklist.notes?['Additional findings: '+checklist.notes]:[])].join('\n')
  return {serial:serial||null,checklist:checklist as InspectionChecklist,reportText}
}
