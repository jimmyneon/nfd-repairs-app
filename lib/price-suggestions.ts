export interface RepairPriceQuery {
  deviceType: string
  make: string
  model: string
  issue: string
}

export interface PriceOption {
  id: string
  label: string
  price: number | null
  detail: string
  priceType?: string
  count?: number
  lastUsed?: string
}

export interface PriceSuggestions {
  website: PriceOption[]
  history: PriceOption[]
  websiteUnavailable: boolean
  historyUnavailable: boolean
}

const words = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ')
const brand = (value: string) => {
  const v = words(value)
  if (/^(apple|iphone|ipad)$/.test(v)) return 'apple'
  if (/^sony(?: playstation| xperia)?$/.test(v)) return 'sony'
  if (/^microsoft(?: xbox)?$/.test(v)) return 'microsoft'
  if (/^samsung(?: galaxy(?: tab)?)?$/.test(v)) return 'samsung'
  if (/^motorola(?: moto)?$/.test(v)) return 'motorola'
  if (/^(nokia|hmd|nokia hmd)$/.test(v)) return 'nokia'
  if (/^xiaomi(?: redmi)?$/.test(v)) return 'xiaomi'
  if (/^nintendo(?: switch)?$/.test(v)) return 'nintendo'
  if (/^amazon(?: fire)?$/.test(v)) return 'amazon'
  if (/^lenovo(?: tab)?$/.test(v)) return 'lenovo'
  if (/^(unknown|unspecified|other)$/.test(v)) return ''
  return v
}

export function normalisePriceModel(value: string, make: string): string {
  let v = words(value.replace(/\+/g, ' plus ')).replace(/^apple /, '').replace(/\bps\s*([345])\b/g, 'playstation $1')
  v = v.replace(/\b(\d+)(st|nd|rd|th) generation\b/g, '$1')
  const b = brand(make)
  for (const prefix of [b, b === 'samsung' ? 'galaxy' : '', b === 'motorola' ? 'moto' : '', b === 'lenovo' ? 'tab' : ''].filter(Boolean)) {
    if (v.startsWith(prefix + ' ')) v = v.slice(prefix.length + 1)
  }
  return v
}

const deviceGroup = (value: string) => {
  const v = words(value)
  if (['phone', 'phones', 'mobile phone'].includes(v)) return 'phone'
  if (['tablet', 'tablets'].includes(v)) return 'tablet'
  if (['console', 'consoles', 'gaming console'].includes(v)) return 'console'
  if (['computer', 'computers', 'laptop', 'desktop'].includes(v)) return 'computer'
  if (['watch', 'wearable'].includes(v)) return 'watch'
  return v
}

export function samePriceDevice(query: RepairPriceQuery, make: string, model: string, type = ''): boolean {
  if (!model || !query.make || !query.model || /^(iphone|ipad)$/i.test(query.model.trim())) return false
  if (type && deviceGroup(type) !== deviceGroup(query.deviceType)) return false
  const a = brand(query.make), b = brand(make)
  if (b && a !== b) return false
  // Old imports sometimes omit the make; only use those with an unambiguous model prefix.
  if (!b && !/^(iphone|ipad|macbook|imac|ps[345]|playstation|xbox)\b/i.test(model.trim())) return false
  return normalisePriceModel(query.model, query.make) === normalisePriceModel(model, query.make)
}

/** Deliberately conservative: combined repairs and supplied parts are not comparable prices. */
export function priceRepairKind(value: string): string | null {
  const v = words(value)
  if (!v || /\b(supplied|warranty|refund|discount|customer own|no fix|no repair)\b/.test(v)) return null
  const kinds: string[] = []
  if (/\b(screen|display|digitiser|digitizer)\b/.test(v)) kinds.push('screen')
  if (/\bbattery\b/.test(v)) kinds.push('battery')
  if (/\bhdmi\b/.test(v)) kinds.push('hdmi')
  if (/\bback glass\b/.test(v)) kinds.push('back-glass')
  if (/\b(rear housing|back housing)\b/.test(v)) kinds.push('housing')
  if (/\b(charging|charge|charger|usb c|usb) port\b/.test(v) || /^port (service|clean|cleaning)$/.test(v)) kinds.push(/\b(service|clean|cleaning)\b/.test(v) ? 'port-service' : 'port-replacement')
  if (/\b(virus|malware|adware)\b/.test(v)) kinds.push('virus')
  if (/\b(thermal|overheating|internal maintenance|cleaning)\b/.test(v) && !kinds.some(k => k.startsWith('port-'))) kinds.push('thermal')
  if (/\b(data transfer|device setup|setup data transfer)\b/.test(v)) kinds.push('setup')
  if (/\b(liquid|water damage)\b/.test(v)) kinds.push('liquid')
  if (/\b(no power|motherboard|logic board)\b/.test(v)) kinds.push('board')
  for (const component of ['camera', 'microphone', 'speaker', 'keyboard', 'trackpad']) {
    if (new RegExp(`\\b${component}\\b`).test(v)) kinds.push(component)
  }
  if (/\b(reinstall|software|account help)\b/.test(v)) kinds.push(/\breinstall\b/.test(v) ? 'reinstall' : 'software')
  if (/\b(diagnostic|diagnostics|diagnosis|fault diagnosis)\b/.test(v)) kinds.push('diagnostics')
  if (/\bnot charging\b/.test(v) && !kinds.length) kinds.push('not-charging')
  if (kinds.length > 1) return null
  if (['camera', 'microphone', 'speaker', 'keyboard', 'trackpad'].includes(kinds[0])) return `exact:${v}`
  return kinds[0] || `exact:${v}`
}

export function websitePriceOptions(query: RepairPriceQuery, quotes: any[]): PriceOption[] {
  const kind = priceRepairKind(query.issue)
  if (!kind) return []
  const seen = new Set<string>()
  return quotes.filter(q => q && q.enabled !== false && samePriceDevice(query, q.brand || '', q.model || '', q.deviceType || '') && priceRepairKind(q.repair || '') === kind)
    .flatMap(q => {
      const numeric = Number(q.customerPriceGbp)
      const price = q.customerPriceGbp != null && Number.isFinite(numeric) && numeric > 0 && ['fixed', 'diagnostic'].includes(q.priceType) ? numeric : null
      if (price === null && q.priceType !== 'quote') return []
      const label = [q.repair, q.partOption].filter(Boolean).join(' · ')
      const key = `${label}:${price}`
      if (seen.has(key)) return []
      seen.add(key)
      return [{ id: q.quoteKey || key, label, price, priceType: q.priceType, detail: q.priceType === 'diagnostic' ? 'Initial diagnosis only — any repair is quoted separately.' : (q.customerExplanation || 'Published website price') }]
    }).sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity)).slice(0, 8)
}

export function historicalPriceOptions(query: RepairPriceQuery, jobs: any[], now = Date.now()): PriceOption[] {
  const kind = priceRepairKind(query.issue)
  if (!kind) return []
  const groups = new Map<string, PriceOption>()
  const cutoff = now - 180 * 86400000
  for (const job of [...jobs].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))) {
    const price = Number(job.price_total)
    const used = Date.parse(job.created_at)
    const additional = job.additional_issues
    const hasAdditional = Array.isArray(additional) ? additional.length > 0 : additional && Object.keys(additional).length > 0
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(used) || used < cutoff || used > now || job.is_warranty || hasAdditional || /test|probe/i.test(job.customer_name || '') || !['COMPLETED', 'COLLECTED'].includes(job.status) || (job.repair_outcome && job.repair_outcome !== 'repaired')) continue
    if (!samePriceDevice(query, job.device_make || '', job.device_model || '', job.device_type || '') || priceRepairKind(job.issue || '') !== kind) continue
    const quality = words(job.issue).match(/\b(budget|lcd|oled|genuine|original|premium|aftermarket|soft|hard)\b/g)?.join(' ') || 'unspecified'
    const key = `${kind}:${quality}:${price}`
    const previous = groups.get(key)
    if (previous) previous.count!++
    else groups.set(key, { id: key, label: job.issue.trim(), price, count: 1, lastUsed: job.created_at, detail: 'Previous job price; part quality may differ.' })
  }
  return [...groups.values()].slice(0, 4)
}
