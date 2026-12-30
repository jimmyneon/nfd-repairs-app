export type RepairCategory = 'phone' | 'tablet' | 'computer' | 'console' | 'watch' | 'other'

export function repairCategory(type?: string | null, make?: string | null, model?: string | null): RepairCategory {
  const category = (type || '').trim().toLowerCase()
  if (/^(phone|phones|mobile phone|mobile phones)$/.test(category)) return 'phone'
  if (/^(tablet|tablets|ipad|ipads)$/.test(category)) return 'tablet'
  if (/^(laptop|laptops|desktop|desktops|computer|computers|pc|mac)$/.test(category)) return 'computer'
  if (/^(console|consoles|gaming|gaming & controllers|controller|controllers)$/.test(category)) return 'console'
  if (/^(watch|watches|smartwatch|smartwatches)$/.test(category)) return 'watch'

  const device = `${make || ''} ${model || ''}`.toLowerCase()
  if (/playstation|\bps[345]\b|xbox|nintendo|switch|console|controller|dualshock|dualsense/.test(device)) return 'console'
  if (/ipad|tablet|galaxy tab|\btab\s|surface pro|surface go/.test(device)) return 'tablet'
  if (/watch|fitbit/.test(device)) return 'watch'
  if (/macbook|imac|mac mini|mac pro|laptop|notebook|chromebook|desktop|galaxy book|surface laptop|thinkpad|ideapad|dell|\bhp\b|acer|lenovo|asus/.test(device)) return 'computer'
  if (/iphone|phone|pixel|oneplus|motorola|nokia|samsung|huawei|xiaomi|oppo/.test(device)) return 'phone'
  return 'other'
}

export const REPAIR_SERVICES = [
  { id: 'phone', label: 'Phones', detail: 'Screens & batteries' },
  { id: 'computer', label: 'Laptops, PCs & Macs', detail: 'Repairs & upgrades' },
  { id: 'console', label: 'Games consoles', detail: 'HDMI & overheating' },
  { id: 'tablet', label: 'iPads & tablets', detail: 'Screens & charging' },
] as const

export function relatedRepairs(category: RepairCategory) {
  return REPAIR_SERVICES.filter(service => service.id !== category).slice(0, 3)
}
