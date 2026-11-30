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
  { id: 'iphone-screen', label: 'iPhone screen', device_type: 'phone', device_make: 'Apple', device_model: '', issue: 'Screen Replacement' },
  { id: 'iphone-battery', label: 'iPhone battery', device_type: 'phone', device_make: 'Apple', device_model: '', issue: 'Battery Replacement' },
  { id: 'phone-virus', label: 'Phone virus / adware removal', device_type: 'phone', device_make: '', device_model: '', issue: 'Virus Removal' },
  { id: 'laptop-diagnostics', label: 'Laptop diagnostics', device_type: 'laptop', device_make: '', device_model: '', issue: 'Diagnostics' },
  { id: 'ipad-screen', label: 'iPad screen', device_type: 'tablet', device_make: 'Apple', device_model: '', issue: 'Screen Replacement' },
  { id: 'ps5-hdmi', label: 'PS5 HDMI port replacement', device_type: 'console', device_make: 'Sony PlayStation', device_model: 'PS5', issue: 'HDMI Port Repair' },
  { id: 'ps5-service', label: 'PS5 cleaning / thermal service', device_type: 'console', device_make: 'Sony PlayStation', device_model: 'PS5', issue: 'Cleaning / Thermal Service' },
  { id: 'charging-port', label: 'Phone charging port service', device_type: 'phone', device_make: '', device_model: '', issue: 'Charging Port Service' },
  { id: 'iphone-back-glass', label: 'iPhone back glass', device_type: 'phone', device_make: 'Apple', device_model: '', issue: 'Back Glass Replacement' },
  { id: 'ipad-battery', label: 'iPad battery', device_type: 'tablet', device_make: 'Apple', device_model: '', issue: 'Battery Replacement' },
]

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
