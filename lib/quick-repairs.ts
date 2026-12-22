export interface QuickRepair {
  id: string
  label: string
  device_type: string
  device_make: string
  device_model: string
  issue: string
}

// Common repair families from the preceding 180 days of non-cancelled jobs,
// reviewed 30 November 2026. Model-dependent prices are deliberately not copied
// from historical jobs: staff enter the actual model and current agreed price.
export const QUICK_REPAIRS: readonly QuickRepair[] = [
  { id: 'iphone-screen', label: 'iPhone screen', device_type: 'phone', device_make: 'Apple', device_model: 'iPhone ', issue: 'Screen Replacement' },
  { id: 'iphone-battery', label: 'iPhone battery', device_type: 'phone', device_make: 'Apple', device_model: 'iPhone ', issue: 'Battery Replacement' },
  { id: 'computer-diagnostics', label: 'Computer diagnostics', device_type: '', device_make: '', device_model: '', issue: 'Diagnostics' },
  { id: 'phone-virus', label: 'Phone / tablet virus removal', device_type: '', device_make: '', device_model: '', issue: 'Virus Removal' },
  { id: 'computer-software', label: 'Computer software / account help', device_type: '', device_make: '', device_model: '', issue: 'Software Malfunction' },
  { id: 'android-screen', label: 'Android phone screen', device_type: 'phone', device_make: '', device_model: '', issue: 'Screen Replacement' },
  { id: 'ipad-screen', label: 'iPad screen', device_type: 'tablet', device_make: 'Apple', device_model: 'iPad ', issue: 'Screen Replacement' },
  { id: 'ps5-hdmi', label: 'PS5 HDMI port replacement', device_type: 'console', device_make: 'Sony PlayStation', device_model: 'PS5', issue: 'HDMI Port Repair' },
  { id: 'ps5-service', label: 'PS5 cleaning / thermal service', device_type: 'console', device_make: 'Sony PlayStation', device_model: 'PS5', issue: 'Cleaning / Thermal Service' },
  { id: 'charging-port', label: 'Phone charging port service', device_type: 'phone', device_make: '', device_model: '', issue: 'Charging Port Service' },
  // Further frequent repairs, plus the requested iPad battery shortcut, are
  // tucked behind More repairs to keep the first selection quick.
  { id: 'computer-screen', label: 'Computer screen', device_type: 'laptop', device_make: '', device_model: '', issue: 'Screen Replacement' },
  { id: 'iphone-back-glass', label: 'iPhone back glass', device_type: 'phone', device_make: 'Apple', device_model: 'iPhone ', issue: 'Back Glass Replacement' },
  { id: 'device-setup', label: 'Setup / data transfer', device_type: '', device_make: '', device_model: '', issue: 'Setup / Data Transfer' },
  { id: 'android-battery', label: 'Android phone battery', device_type: 'phone', device_make: '', device_model: '', issue: 'Battery Replacement' },
  { id: 'ipad-diagnostics', label: 'iPad diagnostics / no power', device_type: 'tablet', device_make: 'Apple', device_model: 'iPad ', issue: 'Diagnostics' },
  { id: 'ipad-charging', label: 'iPad not charging', device_type: 'tablet', device_make: 'Apple', device_model: 'iPad ', issue: 'Not Charging' },
  { id: 'laptop-charging', label: 'Laptop not charging', device_type: 'laptop', device_make: '', device_model: '', issue: 'Not Charging' },
  { id: 'laptop-battery', label: 'Laptop battery', device_type: 'laptop', device_make: '', device_model: '', issue: 'Battery Replacement' },
  { id: 'computer-virus', label: 'Computer virus removal', device_type: '', device_make: '', device_model: '', issue: 'Virus Removal' },
  { id: 'ipad-battery', label: 'iPad battery', device_type: 'tablet', device_make: 'Apple', device_model: 'iPad ', issue: 'Battery Replacement' },
]

export const QUICK_REPAIR_MAIN_COUNT = 10

export function isIncompleteIntakeModel(value: string): boolean {
  return !value.trim() || /^(iphone|ipad)\s*$/i.test(value.trim())
}

// Also handle selecting the whole field and typing just "12", without ever
// doubling a prefix when staff enter the full model themselves.
export function normaliseIntakeModel(deviceType: string, make: string, value: string): string {
  if (/^\s*\d/.test(value) && /^(apple|iphone)$/i.test(make.trim())) {
    if (deviceType === 'phone') return `iPhone ${value.trimStart()}`
    if (deviceType === 'tablet') return `iPad ${value.trimStart()}`
  }
  return value
}

/** Replace repair details without carrying over a different quote's price/link. */
export function applyQuickRepair<T extends {
  device_type: string; device_make: string; device_model: string; issue: string;
  price_total: string; linked_quote_id: string | null;
}>(current: T, repair: QuickRepair): T {
  return {
    ...current,
    device_type: repair.device_type,
    device_make: repair.device_make,
    device_model: repair.device_model,
    issue: repair.issue,
    price_total: '',
    linked_quote_id: null,
  }
}

// Discounted cooling service while the console is already open for HDMI repair.
export const PS5_HDMI_COOLING_SERVICE = {
  issue: 'Cleaning / Thermal Service',
  repair: 'ps5_hdmi_cooling_service',
  display_name: 'PS5 cooling system service',
  description: 'Internal dust and heatsink cleaning, liquid metal inspection, redistribution and replenishment where needed.',
  price: 25,
} as const

export function isPs5HdmiRepair(form: { device_type: string; device_model: string; issue: string }): boolean {
  return form.device_type === 'console' && /\b(?:ps\s*5|playstation\s*5)\b/i.test(form.device_model) && /\bhdmi\b.*\b(?:port|repair|replacement)\b/i.test(form.issue)
}

export function ps5HdmiCombinedPrice(base: string): string {
  return String((Math.round(Number(base) * 100) + PS5_HDMI_COOLING_SERVICE.price * 100) / 100)
}
