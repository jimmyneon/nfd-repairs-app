import type { StockItem } from './stock'

type Candidate = Pick<StockItem, 'id' | 'name' | 'category' | 'device_make' | 'device_model' | 'barcodes'>
export type BarcodeSuggestion<T extends Candidate> = { item: T; reason: string; score: number }

const decoded = (value: string) => {
  try { return decodeURIComponent(value) } catch { return value }
}
function tokens(text: string): string[] {
  return decoded(text).toLowerCase()
    .replace(/(pro)(max)/g, '$1 $2')
    .replace(/([a-z])(\d)/g, '$1 $2').replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean)
}
function compact(value: string) { return decoded(value).toLowerCase().replace(/[^a-z0-9]/g, '') }
function payloadValues(raw: string): string[] {
  const result = new Set<string>([raw.trim(), decoded(raw).trim()])
  // Interpret the text locally; never follow or fetch links printed on boxes.
  for (const text of [...result]) {
    for (const part of text.split(/[\s?&=;"'<>]+/)) if (part) result.add(part)
    try {
      const url = new URL(text)
      for (const value of url.searchParams.values()) result.add(value)
      for (const segment of url.pathname.split('/')) if (segment) result.add(decoded(segment))
    } catch { /* plain supplier code */ }
  }
  return [...result]
}
const modelVariants = new Set(['pro','max','mini','plus','pl','pm','m','e','s','g','white','black','gold','silver'])
function modelKeys(text: string): Set<string> {
  const ts = tokens(text)
  const result = new Set<string>()
  // Entirely numeric product identifiers are opaque, not device models.
  if (!/[a-z]/i.test(text)) return result
  for (let i=0;i<ts.length;i++) {
    const t=ts[i]
    if (!/^(?:[5-9]|1[0-9]|x|xr|xs|se)$/.test(t)) continue
    let key=t
    if(t==='se' && /^(2020|2022)$/.test(ts[i+1]||'')) key+=ts[++i]
    let n=i+1
    while(n<ts.length && modelVariants.has(ts[n])) {
      const v=ts[n++]
      // '8G' is the supplier designation for a regular iPhone 8.
      if(v==='g') continue
      key+=v==='pl'?'plus':v==='pm'?'promax':v
    }
    result.add(key)
  }
  return result
}
function itemKeys(item: Candidate) {
  const fromName = item.name.replace(/\b(?:iphone|ipad|battery|screen|oled|lcd)\b/gi,' ')
  const keys = new Set<string>()
  for (const source of [item.device_model || '', fromName]) {
    for (const part of source.split('/')) {
      for (const key of modelKeys('model '+part)) keys.add(key)
    }
  }
  return keys
}
function grade(text: string) {
  const t=tokens(text)
  if(t.includes('oled') || /valueoled/i.test(text)) return 'oled'
  if(t.includes('lcd')) return 'lcd'
  return null
}
/** Only suggest; never silently attach a QR code to a specific part.
 * A supplier prefix or adjacent numeric SKU alone is not device evidence. */
export function suggestStockMatches<T extends Candidate>(raw: string, items: T[], category?: string): BarcodeSuggestion<T>[] {
  const values=payloadValues(raw)
  const full=decoded(raw)
  const models=modelKeys(full)
  const inferredGrade=grade(full)
  const textTokens=tokens(full)
  const kind=textTokens.some(t=>t==='bat'||t==='battery')?'battery':inferredGrade||textTokens.includes('screen')?'screen':null
  const candidates: BarcodeSuggestion<T>[]=[]
  for(const item of items) {
    if(category && category!=='all' && item.category!==category) continue
    if(kind && item.category!==kind) continue
    const aliases=item.barcodes||[]
    const embedded=aliases.find(alias=>values.some(value=>value.trim().toLowerCase()===alias.trim().toLowerCase()))
    if(embedded) { candidates.push({item,score:100,reason:'Matches a saved supplier code'}); continue }
    const normalized=aliases.find(alias=>compact(alias).length>=5 && values.some(value=>compact(value)===compact(alias)))
    if(normalized) { candidates.push({item,score:90,reason:'Same code with different formatting'}); continue }
    const keys=itemKeys(item)
    const model=[...models].find(k=>keys.has(k))
    if(!model) continue
    const itemGrade=grade(item.name)
    if(inferredGrade && itemGrade && inferredGrade!==itemGrade) continue
    // Similar supplier prefix strengthens a matching model but never
    // substitutes for it, and differing LCD/OLED options stay visible.
    const prefix=tokens(raw)[0]||''
    const similar=prefix.length>=3 && aliases.some(a=>tokens(a)[0]===prefix)
    candidates.push({item,score:60+(similar?12:0)+(inferredGrade&&inferredGrade===itemGrade?8:0),reason:similar?'Same model and similar supplier label':'Model appears in the code'})
  }
  return candidates.sort((a,b)=>b.score-a.score||a.item.name.localeCompare(b.item.name)).slice(0,6)
}
