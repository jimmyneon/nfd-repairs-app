import { enquiryCategory, type EnquiryInboxRecord } from '@/lib/enquiry-inbox'

// Colour identifies the enquiry type, even when its status changes to waiting
// or dealt with. The text label continues to communicate the current action.
const COLOURS: Record<string, { background: string; hover: string }> = {
  accepted: { background: 'bg-green-700', hover: 'hover:bg-green-800' },
  phone_message: { background: 'bg-blue-700', hover: 'hover:bg-blue-800' },
  phone_quote: { background: 'bg-cyan-700', hover: 'hover:bg-cyan-800' },
  personalised_quote: { background: 'bg-purple-700', hover: 'hover:bg-purple-800' },
  quote: { background: 'bg-indigo-700', hover: 'hover:bg-indigo-800' },
  call_request: { background: 'bg-orange-700', hover: 'hover:bg-orange-800' },
  business: { background: 'bg-slate-600', hover: 'hover:bg-slate-700' },
  web_services: { background: 'bg-fuchsia-700', hover: 'hover:bg-fuchsia-800' },
  home_services: { background: 'bg-amber-700', hover: 'hover:bg-amber-800' },
  remote_support: { background: 'bg-rose-700', hover: 'hover:bg-rose-800' },
}

export function enquiryTypeColour(enquiry: EnquiryInboxRecord) {
  return COLOURS[enquiryCategory(enquiry).key] || COLOURS.business
}
