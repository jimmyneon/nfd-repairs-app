import { screenMatch, batteryMatch, screenHolds, availability } from './screen-availability'
import { partsForJob, matchJobPart, jobScreenGrade } from '@/lib/stock-jobs'

// Normalise device + repair names for catalogue matching. "PS4 Pro" and
// "PlayStation 4 Pro" must land on the same row.
export function normCatalogueName(value: unknown): string {
  return String(value || '')
    .toLowerCase()
    .replace(/\bps(\d)\b/g, 'playstation$1')
    .replace(/[^a-z0-9]/g, '')
}

export type CatalogueMatch = {
  verifiedPrice: number | null
  displayPrice: string | null
  partOption: string | null
  alwaysInStock?: boolean
  noPartRequired: boolean
  deviceMake: string | null
  deviceModel: string | null
  estimatedTime: string | null
  warranty: string | null
  quoteKey: string | null
}

const EMPTY_CATALOGUE_MATCH: CatalogueMatch = {
  verifiedPrice: null, displayPrice: null, partOption: null,
  noPartRequired: false, deviceMake: null, deviceModel: null,
  estimatedTime: null, warranty: null, quoteKey: null,
}

// Server-side catalogue verification: look up the real row by quote_key, or
// when a caller (e.g. AI Desk) only sends repair + model names, recover the
// row by exact normalised match on both. Returns null fields when ambiguous
// so a client-sent price is never trusted and a wrong row is never picked.
export async function lookupCatalogueQuote(input: {
  quoteKey?: string | null
  repairType?: string | null
  deviceModel?: string | null
  partOption?: string | null
}): Promise<CatalogueMatch> {
  try {
    const res = await fetch('https://newforestdevicerepairs.co.uk/data/quote-catalogue.json', {
      headers: { 'Cache-Control': 'no-store' },
    })
    if (!res.ok) return EMPTY_CATALOGUE_MATCH
    const catalogue = await res.json()
    const quotes: any[] = catalogue.quotes || []
    let match = input.quoteKey
      ? quotes.find((q: any) => q.quoteKey === input.quoteKey)
      : null

    if (!match && input.repairType && input.deviceModel) {
      const repairKey = normCatalogueName(input.repairType)
      const modelKey = normCatalogueName(input.deviceModel)
      const candidates = quotes.filter((q: any) =>
        q.enabled !== false &&
        normCatalogueName(q.repair) === repairKey &&
        normCatalogueName(q.model) === modelKey
      )
      // Several part options for the same repair+model is normal — pick the
      // one the caller chose. Several different prices with no option given
      // is ambiguous: don't guess.
      if (candidates.length) {
        match = (input.partOption && candidates.find((q: any) =>
          normCatalogueName(q.partOption) === normCatalogueName(input.partOption)))
          || candidates.find((q: any) => q.customerPriceGbp != null)
          || candidates[0]
        const priced = candidates.filter((q: any) => q.customerPriceGbp != null)
        const distinctPrices = new Set(priced.map((q: any) => q.customerPriceGbp))
        if (distinctPrices.size > 1 && !input.partOption) return EMPTY_CATALOGUE_MATCH
      }
    }
    if (!match) return EMPTY_CATALOGUE_MATCH
    return {
      verifiedPrice: match.customerPriceGbp ?? null,
      displayPrice: match.displayPrice ?? null,
      partOption: match.partOption ?? null,
      // Service jobs (servicing, diagnostics, software work, labour) have
      // nothing to stock-check — the customer can simply bring the device in.
      noPartRequired: match.noPartRequired === true,
      // Only standard console port replacements are kept permanently in stock.
      // Check the request too, since a quote key takes precedence over names.
      alwaysInStock: match.enabled !== false && match.priceType === 'fixed' &&
        match.deviceType === 'Console' && match.partOption === 'Standard' &&
        normCatalogueName(match.repair) === 'hdmiportreplacement' &&
        normCatalogueName(input.repairType) === normCatalogueName(match.repair) &&
        normCatalogueName(input.deviceModel) === normCatalogueName(match.model),
      deviceMake: match.brand ?? null,
      deviceModel: match.model ?? null,
      estimatedTime: match.estimatedTime ?? null,
      warranty: match.warranty ?? null,
      quoteKey: match.quoteKey ?? null,
    }
  } catch {
    return EMPTY_CATALOGUE_MATCH
  }
}

export type AutoBooked = {
  kind: 'no_parts' | 'in_stock' | 'parts_needed'
  jobRef?: string
  trackingUrl?: string
  smsSent?: boolean
  emailSent?: boolean
}

/**
 * Convert a proceed/approved enquiry into a job through the same route staff
 * use, picking the stock status automatically:
 *   - part_status set by staff on a personalised quote — honoured as-is.
 *   - no_parts   — service repairs (noPartRequired in the catalogue):
 *                  customer texted "just pop in anytime".
 *   - in_stock   — standard console HDMI ports or a verified shelf
 *                  part: customer texted "parts in stock, pop in".
 *   - parts_needed — shelf shows the part at zero: the standard deposit
 *                  request text goes out automatically.
 * Genuine/OEM options, mixed requests (extra repairs) and unmatched stock
 * stay on the manual "check stock & convert" path — null is returned.
 */
export async function autoBookEnquiry(opts: {
  supabase: any
  appUrl: string
  enquiryId: string
  additionalRepairs?: any
  partStatus?: string | null
  catalogueMatch?: CatalogueMatch | null
  priceVerified?: boolean
  quotedPrice?: number | null
  partOptionText?: string | null
  quoteKey?: string | null
  deviceMake?: string | null
  deviceModel?: string | null
  repairType?: string | null
  notePrefix?: string
}): Promise<AutoBooked | null> {
  const { supabase, appUrl, enquiryId } = opts
  const notePrefix = opts.notePrefix || 'Auto-booked on accept'

  if (Array.isArray(opts.additionalRepairs) && opts.additionalRepairs.length > 0) return null

  // Provenance notes belong on the enquiry record — convert-to-job's
  // staff_notes param is appended to the CUSTOMER text, not stored, so it
  // must never carry internal notes.
  const noteOnEnquiry = async (text: string) => {
    try {
      const { data: row } = await supabase.from('enquiries').select('staff_notes').eq('id', enquiryId).maybeSingle()
      await supabase.from('enquiries').update({
        staff_notes: [row?.staff_notes, text].filter(Boolean).join('\n'),
        updated_at: new Date().toISOString(),
      }).eq('id', enquiryId)
    } catch (e) { console.error('[autobook] failed to note on enquiry:', e) }
  }

  const tryAutoConvert = async (stockStatus: AutoBooked['kind'], note: string, screenId?: string): Promise<AutoBooked | null> => {
    try {
      const convRes = await fetch(`${appUrl}/api/enquiries/convert-to-job`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.CRON_SECRET}`,
        },
        body: JSON.stringify({ enquiry_id: enquiryId, stock_status: stockStatus, screen_id: screenId }),
        signal: AbortSignal.timeout(20_000),
      })
      const convData = await convRes.json().catch(() => ({})) as any
      if (convRes.ok && (convData?.job_ref || convData?.already_converted)) {
        await noteOnEnquiry(note)
        return {
          kind: stockStatus,
          jobRef: convData.job_ref,
          trackingUrl: convData.tracking_url,
          smsSent: convData.sms_sent,
          emailSent: convData.email_sent,
        }
      }
      console.error(`[autobook] conversion (${stockStatus}) failed:`, convRes.status, convData)
      await noteOnEnquiry(`[auto] Should have converted with ${stockStatus} but conversion failed (${convData?.error || convRes.status}) — convert manually.`)
    } catch (e) {
      console.error(`[autobook] conversion (${stockStatus}) threw:`, e)
    }
    return null
  }

  // Staff already made the stock call when sending the personalised quote.
  if (opts.partStatus === 'no_parts' || opts.partStatus === 'in_stock' || opts.partStatus === 'parts_needed') {
    return tryAutoConvert(opts.partStatus, `${notePrefix} — parts status set on the quote.`)
  }

  if (opts.catalogueMatch?.noPartRequired === true && opts.priceVerified && opts.quotedPrice != null) {
    return tryAutoConvert('no_parts', `${notePrefix} — service repair, no part to order.`)
  }

  // Genuine/OEM part options aren't a shelf item — the stock list doesn't
  // grade parts as genuine vs aftermarket, so an "in stock" match would
  // promise the wrong part. Staff source these before converting.
  const partOptionText = `${opts.partOptionText || ''} ${opts.catalogueMatch?.partOption || ''} ${(opts.quoteKey || '').split('__').pop() || ''}`
  if (/\b(genuine|original|oem)\b/i.test(partOptionText)) {
    await noteOnEnquiry('Customer chose a genuine/OEM part — source it before converting this to a job.')
    return null
  }

  if (opts.catalogueMatch?.alwaysInStock && opts.priceVerified && opts.quotedPrice != null) {
    return tryAutoConvert('in_stock', `${notePrefix} — console HDMI ports always in stock.`)
  }

  // Check live shelf quantities for iPhone/iPad screens and batteries.
  try {
    const parts = partsForJob({
      device_make: opts.deviceMake,
      device_model: opts.deviceModel,
      issue: opts.repairType,
    })
    if (parts.length === 0) return null
    const { data: stockRows } = await supabase
      .from('stock_items')
      .select('id, name, category, device_make, device_model, quantity, on_order')
    const grade = jobScreenGrade({ issue: opts.repairType }, opts.partOptionText)
    if (parts.length === 1 && parts[0].make === 'iPhone' && parts[0].category === 'screen') {
      if (!grade || !opts.priceVerified || !opts.deviceModel || !stockRows) return null
      if (!opts.catalogueMatch || opts.catalogueMatch.deviceModel !== opts.deviceModel || !/^(Budget LCD|Quality LCD|Premium OLED)$/.test(opts.catalogueMatch?.partOption || '')) return null
      const item = screenMatch(stockRows, opts.deviceModel, grade)
      if (!item) return null
      const status = availability(item, await screenHolds(supabase))
      if (status === 'check') {
        await noteOnEnquiry('Check existing screen reservations or incoming stock before confirming.')
        return null
      }
      return status === 'available'
        ? tryAutoConvert('in_stock', notePrefix + ' — screen held for drop-off for 72 hours.', item.id)
        : tryAutoConvert('parts_needed', notePrefix + ' — screen needs ordering.')
    }
    // Use the same battery availability rule as the website. If stock is
    // ambiguous or a delivery is incoming, staff confirm before promising it
    // or requesting a deposit. Only a verified standard battery can autobook.
    if (parts.length === 1 && parts[0].make === 'iPhone' && parts[0].category === 'battery') {
      if (!opts.priceVerified || !opts.deviceModel || !stockRows ||
          opts.catalogueMatch?.partOption !== 'High-quality aftermarket battery' ||
          normCatalogueName(opts.catalogueMatch?.deviceModel) !== normCatalogueName(opts.deviceModel)) return null
      const status = availability(batteryMatch(stockRows, opts.deviceModel), {})
      if (status === 'check') {
        await noteOnEnquiry('Check iPhone battery stock or incoming stock before confirming.')
        return null
      }
      return status === 'available'
        ? tryAutoConvert('in_stock', notePrefix + ' — aftermarket battery in stock.')
        : tryAutoConvert('parts_needed', notePrefix + ' — aftermarket battery needs ordering.')
    }
    const matches = parts.map(p =>
      matchJobPart((stockRows || []) as any[], p, p.category === 'screen' ? grade : null))
    // Every implied part must map to a real stock item — otherwise we can't
    // be sure what the shelf holds and staff keep the call.
    if (!matches.every(Boolean)) return null
    return tryAutoConvert(
      matches.every(item => (item as any).quantity > 0) ? 'in_stock' : 'parts_needed',
      `${notePrefix} — shelf stock checked automatically.`
    )
  } catch (e) {
    console.error('[autobook] stock auto-check threw:', e)
    return null
  }
}
