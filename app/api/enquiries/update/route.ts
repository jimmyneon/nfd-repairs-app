import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { sendEmail } from '@/lib/email'
import { shortQuoteApprovalLink } from '@/lib/utils'
import { corsHeaders, requireStaffUser } from '@/lib/api-auth'
import { sendViaMacroDroid } from '@/lib/resilience'
import { checkRateLimit, getClientIP } from '@/lib/rate-limit'
import { generateQuoteActionToken, quoteActionTokenExpiry, isQuoteActionTokenValid } from '@/lib/job-utils'

/**
 * Ensure the enquiry has a valid quote-action token. If missing/expired,
 * stage the new token + expiry into updateFields (applied with the main
 * update below) and mutate the in-memory enquiry so the link uses it.
 * Returns the token to embed in the customer link.
 */
function ensureQuoteActionToken(
  enquiry: any,
  updateFields: Record<string, any>
): string {
  const valid = isQuoteActionTokenValid(
    enquiry.quote_action_token,
    enquiry.quote_action_token_expires_at,
    enquiry.quote_action_token_revoked_at
  )
  if (valid && enquiry.quote_action_token) {
    return enquiry.quote_action_token
  }
  const token = generateQuoteActionToken()
  enquiry.quote_action_token = token
  enquiry.quote_action_token_expires_at = quoteActionTokenExpiry()
  enquiry.quote_action_token_revoked_at = null
  updateFields.quote_action_token = token
  updateFields.quote_action_token_expires_at = enquiry.quote_action_token_expires_at
  updateFields.quote_action_token_revoked_at = null
  return token
}

function escapeHtml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

function clampLength(str: string, max: number): string {
  return String(str || '').substring(0, max)
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

function fmtHourShort(t: string): string {
  const [h, m] = String(t || '').split(':').map(Number)
  if (isNaN(h)) return String(t || '')
  const ampm = h >= 12 ? 'pm' : 'am'
  const hh = h % 12 || 12
  return m ? `${hh}.${String(m).padStart(2, '0')}${ampm}` : `${hh}${ampm}`
}

// admin_settings.opening_hours → { Monday: { isOpen, open, close, formatted }, ... }
async function getOpeningHours(supabase: any): Promise<Record<string, any> | null> {
  try {
    const { data } = await supabase
      .from('admin_settings')
      .select('value')
      .eq('key', 'opening_hours')
      .maybeSingle()
    const parsed = typeof data?.value === 'string' ? JSON.parse(data.value) : data?.value
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

// "Mon 10am–5pm, Wed–Fri 10am–5pm, Sat 10am–3pm"
function openingHoursSummary(map: Record<string, any> | null): string {
  if (!map) return 'our usual opening hours (nfdr.uk/h)'
  const open = WEEKDAYS.map((d, i) => ({ d, i, h: map[d] }))
    .filter(x => x.h && x.h.isOpen && x.h.open && x.h.close)
  if (!open.length) return 'our usual opening hours (nfdr.uk/h)'
  const groups: { key: string; start: number; end: number }[] = []
  for (const x of open) {
    const key = `${x.h.open}-${x.h.close}`
    const last = groups[groups.length - 1]
    if (last && last.key === key && x.i === last.end + 1) last.end = x.i
    else groups.push({ key, start: x.i, end: x.i })
  }
  return groups.map(g => {
    const names = g.start === g.end
      ? WEEKDAYS[g.start].slice(0, 3)
      : `${WEEKDAYS[g.start].slice(0, 3)}–${WEEKDAYS[g.end].slice(0, 3)}`
    const [o, c] = g.key.split('-')
    return `${names} ${fmtHourShort(o)}–${fmtHourShort(c)}`
  }).join(', ')
}

// Hours text for the weekday named inside a label like "Monday 28 September"
function hoursForLabel(map: Record<string, any> | null, dayLabel: string): string | null {
  if (!map) return null
  const day = WEEKDAYS.find(d => dayLabel.toLowerCase().includes(d.toLowerCase()))
  const h = day ? map[day] : null
  return h && h.isOpen && h.open && h.close ? `${fmtHourShort(h.open)}–${fmtHourShort(h.close)}` : null
}

function londonDay(iso: string): Date {
  const s = new Date(iso).toLocaleString('en-GB', {
    timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit',
  })
  const [d, m, y] = s.split('/').map(Number)
  return new Date(Date.UTC(y, m - 1, d, 12))
}

function prettyDay(d: Date): string {
  return d.toLocaleDateString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC',
  })
}

// Day the customer hoped to come in — structured fields first, then the label
// the client parsed from "Preferred drop-off: X." inside issue_description.
function resolveDropoffDayLabel(enquiry: any, clientLabel?: string): string {
  if (enquiry.dropoff_date) {
    const d = new Date(`${enquiry.dropoff_date}T12:00:00Z`)
    if (!isNaN(d.getTime())) return prettyDay(d)
  }
  if (enquiry.dropoff_preference === 'today' || enquiry.dropoff_preference === 'tomorrow') {
    // Resolve against the day the enquiry was submitted, London time
    const base = londonDay(enquiry.created_at || new Date().toISOString())
    if (enquiry.dropoff_preference === 'tomorrow') base.setUTCDate(base.getUTCDate() + 1)
    return prettyDay(base)
  }
  if (enquiry.dropoff_preference === 'alternative_time') {
    return 'an alternative / out-of-hours time'
  }
  if (clientLabel) return clientLabel
  const m = String(enquiry.issue_description || '').match(/Preferred drop-off:\s*(.+?)\./)
  return m ? m[1].trim() : 'that day'
}

export async function OPTIONS(request: NextRequest) {
  return new NextResponse(null, {
    status: 200,
    headers: corsHeaders(request),
  })
}

export async function POST(request: NextRequest) {
  const headers = corsHeaders(request)
  try {
    // Rate limit: 20 updates per minute per IP (higher limit — normal quote flow may make several updates)
    const ip = getClientIP(request)
    const rateLimit = await checkRateLimit(ip, 'enquiries_update', 20)
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: 'Too many requests. Please wait a minute and try again.' },
        { status: 429, headers }
      )
    }

    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    )

    const body = await request.json()
    const { enquiry_ref, action, data } = body

    if (!enquiry_ref || !action) {
      return NextResponse.json({ error: 'Missing enquiry_ref or action' }, { status: 400, headers })
    }

    // Staff-only actions require an authenticated staff session
    const staffOnlyActions = ['send_personalised_quote', 'send_needs_inspection', 'confirm_dropoff', 'decline_dropoff', 'decline_enquiry']
    if (staffOnlyActions.includes(action)) {
      const { response: authResponse } = await requireStaffUser(request)
      if (authResponse) return authResponse
    }

    // Find the enquiry
    const { data: enquiry, error: fetchError } = await supabase
      .from('enquiries')
      .select('*')
      .eq('enquiry_ref', enquiry_ref)
      .single()

    if (fetchError || !enquiry) {
      return NextResponse.json({ error: 'Enquiry not found' }, { status: 404, headers })
    }

    const now = new Date().toISOString()
    let updateFields: Record<string, any> = { updated_at: now }
    let notificationTitle = ''
    let notificationBody = ''
    // Result of any AI outbound call placed by this update (e.g. a
    // personalised-quote callback) — surfaced to staff so they can see
    // whether it started, was blocked (out of hours / attempt cap), or poll
    // its progress.
    let aiCallSid: string | null = null
    let aiCallError: string | null = null
    let pendingQuoteSend: { method: string; quoteUrl: string; isInstant: boolean; priceText: string; deviceName: string; repairName: string; customerName: string; partOption: string; additionalRepairs: string } | null = null

    switch (action) {
      case 'reserve_repair': {
        // Legacy public approval used only the guessable enquiry reference.
        // It is retired in favour of /api/public/quote/[ref]/approve?t=...
        // where the cryptographically-random quote-action token authorises
        // the customer action.
        return NextResponse.json(
          {
            error: 'This legacy approval route has been retired. Please use the secure quote link from the latest message.',
            code: 'LEGACY_QUOTE_APPROVAL_RETIRED',
          },
          { status: 410, headers }
        )
      }

      case 'reserve_part': {
        updateFields.part_reserved = true
        updateFields.status = 'pending'
        notificationTitle = `Part Reserved: ${enquiry.device_make || ''} ${enquiry.device_model || ''}`
        notificationBody = `${enquiry.customer_name} asked to reserve a part until payday. Text them to confirm.`
        break
      }

      case 'set_dropoff_intent': {
        const preference = String(data?.preference || '')
        if (!['today', 'tomorrow'].includes(preference)) {
          return NextResponse.json({ error: 'Invalid drop-off preference' }, { status: 400, headers })
        }
        if (enquiry.enquiry_type !== 'repair_quote' || !enquiry.proceed_with_repair) {
          return NextResponse.json({ error: 'Drop-off intent is only available after a repair request is accepted.' }, { status: 409, headers })
        }

        // Progressive commitment only: this is a rough intention, never a booked
        // appointment and never a reason to block the already-captured enquiry.
        updateFields.dropoff_preference = preference
        updateFields.dropoff_date = null
        updateFields.dropoff_status = null
        break
      }

      case 'send_quote': {
        const method = data?.method || 'sms'
        updateFields.quote_sent_method = method

        // Update enquiry with the latest quote state from the client
        // (user may have selected an option after initial submit)
        if (data?.quoted_price !== undefined) {
          updateFields.quoted_price = data.quoted_price
          enquiry.quoted_price = data.quoted_price
        }
        if (data?.quote_type) {
          updateFields.quote_type = data.quote_type
          enquiry.quote_type = data.quote_type
        }
        if (data?.quote_key) {
          updateFields.quote_key = data.quote_key
          enquiry.quote_key = data.quote_key
          // Also try to get warranty/part_option from catalogue via quote_key
          if (data?.part_option) {
            updateFields.part_option = data.part_option
            enquiry.part_option = data.part_option
          }
          if (data?.warranty) {
            updateFields.warranty = data.warranty
            enquiry.warranty = data.warranty
          }
        }
        if (data?.additional_repairs !== undefined) {
          updateFields.additional_repairs = data.additional_repairs
          enquiry.additional_repairs = data.additional_repairs
        }

        notificationTitle = method === 'none' ? '' : `Quote Sent: ${enquiry.device_make || ''} ${enquiry.device_model || ''}`
        notificationBody = method === 'none' ? '' : `${enquiry.customer_name} asked to receive their quote via ${method}.`

        // Guard: don't send the personalized fallback email if this should be an instant quote
        // but the user hasn't selected an option yet
        if (enquiry.quote_type === 'instant' && !enquiry.quoted_price) {
          return NextResponse.json(
            { error: 'Cannot send quote: no price selected. Please select a repair option first.' },
            { status: 400, headers }
          )
        }

        // Store quote send info — SMS/email sent AFTER DB update to ensure data is committed
        const quoteActionToken = ensureQuoteActionToken(enquiry, updateFields)
        const quoteUrl = shortQuoteApprovalLink(enquiry.enquiry_ref, quoteActionToken)
        const isInstant = enquiry.quoted_price && enquiry.quote_type === 'instant'
        const priceText = isInstant ? `£${enquiry.quoted_price}` : 'Personalised quote'
        const deviceName = escapeHtml(`${enquiry.device_make || ''} ${enquiry.device_model || ''}`.trim())
        const repairName = escapeHtml(enquiry.repair_type || 'repair')
        const customerName = escapeHtml(enquiry.customer_name || '')
        const partOption = escapeHtml(enquiry.part_option || enquiry.screen_option || '')
        const additionalRepairs = enquiry.additional_repairs && enquiry.additional_repairs.length > 0
          ? escapeHtml(enquiry.additional_repairs.map((r: any) => r.display_name || r.repair).join(', '))
          : ''

        if (method !== 'none') {
          pendingQuoteSend = { method, quoteUrl, isInstant, priceText, deviceName, repairName, customerName, partOption, additionalRepairs }
        }
        break
      }

      case 'set_hesitation': {
        updateFields.hesitation_reason = data?.reason || null
        updateFields.customer_notes = data?.notes || null
        notificationTitle = `Hesitation: ${enquiry.device_make || ''} ${enquiry.device_model || ''}`
        const reasonLabels: Record<string, string> = {
          more_than_expected: 'More than expected',
          comparing_prices: 'Comparing prices',
          need_more_info: 'Needs more info',
          wait_until_payday: 'Waiting until payday',
          other: 'Other reason',
        }
        notificationBody = `${enquiry.customer_name} hesitated: ${reasonLabels[data?.reason] || data?.reason}${data?.notes ? '. Notes: ' + data.notes : ''}`
        break
      }

      case 'set_budget': {
        updateFields.customer_budget = data?.budget || null
        updateFields.hesitation_reason = 'more_than_expected'
        notificationTitle = `Budget Flag: ${enquiry.device_make || ''} ${enquiry.device_model || ''}`
        notificationBody = `${enquiry.customer_name} indicated budget of £${data?.budget}. Quote was £${enquiry.quoted_price || 'N/A'}. Check for alternative options.`
        break
      }

      case 'set_contact_method': {
        updateFields.preferred_contact_method = data?.method || 'sms'
        break
      }

      case 'send_personalised_quote': {
        // Staff manually sends a quote with a price (or price range) and optional
        // personalised message paragraph. The price is saved on the enquiry so the
        // customer can see it on the quote acceptance page, and the message + quote
        // link are sent via SMS and/or email.
        const price = Number(data?.quoted_price)
        if (!price || price <= 0 || price > 10000) {
          return NextResponse.json(
            { error: 'A valid quote price is required' },
            { status: 400, headers }
          )
        }
        // Optional high end of a price range (e.g. £39-£75)
        const priceHigh = data?.quoted_price_high ? Number(data.quoted_price_high) : null
        if (priceHigh !== null && (isNaN(priceHigh) || priceHigh < price || priceHigh > 10000)) {
          return NextResponse.json(
            { error: 'Price range high must be greater than the low price and under £10000' },
            { status: 400, headers }
          )
        }
        const personalisedMessage = clampLength(data?.personalised_message || '', 2000)
        const method = data?.method || 'sms'
        // Whether the part is on the shelf, must be ordered, or isn't needed
        // at all (service job) — drives what Alex tells the customer after
        // they approve on an AI call, and whether a deposit link goes out.
        const partStatus = data?.part_status === 'parts_needed'
          ? 'parts_needed'
          : data?.part_status === 'no_parts'
            ? 'no_parts'
            : 'in_stock'

        updateFields.quoted_price = price
        updateFields.quote_type = 'personalised'
        // A previous successful send must not authorise acceptance of a newly
        // changed quote before this send succeeds.
        updateFields.quote_sent_at = null
        updateFields.quote_sent_method = method
        updateFields.part_status = partStatus
        updateFields.status = 'pending'
        // Store the display price (range or single) so the customer-facing
        // quote acceptance page can show it
        updateFields.display_price = priceHigh !== null ? `£${price}-£${priceHigh}` : `£${price}`
        enquiry.quoted_price = price
        enquiry.quote_type = 'personalised'

        const priceText = priceHigh !== null ? `£${price}-£${priceHigh}` : `£${price}`
        notificationTitle = `Personalised Quote Sent: ${enquiry.device_make || ''} ${enquiry.device_model || ''}`
        notificationBody = `${enquiry.customer_name} sent a personalised quote of ${priceText} via ${method}.`

        // Build the quote send payload (sent after DB update)
        const quoteActionToken2 = ensureQuoteActionToken(enquiry, updateFields)
        const quoteUrl = shortQuoteApprovalLink(enquiry.enquiry_ref, quoteActionToken2)
        const deviceName = escapeHtml(`${enquiry.device_make || ''} ${enquiry.device_model || ''}`.trim())
        const repairName = escapeHtml(enquiry.repair_type || 'repair')
        const customerName = escapeHtml(enquiry.customer_name || '')
        pendingQuoteSend = {
          method,
          quoteUrl,
          isInstant: true, // now has a price → treat like instant quote for link purposes
          priceText,
          deviceName,
          repairName,
          customerName,
          partOption: escapeHtml(enquiry.part_option || enquiry.screen_option || ''),
          additionalRepairs: enquiry.additional_repairs && enquiry.additional_repairs.length > 0
            ? escapeHtml(enquiry.additional_repairs.map((r: any) => r.display_name || r.repair).join(', '))
            : '',
        }
        // Stash the personalised message so the send block below can include it
        ;(pendingQuoteSend as any).personalisedMessage = personalisedMessage
        ;(pendingQuoteSend as any).partStatus = partStatus
        break
      }

      case 'send_needs_inspection': {
        // Staff tells the customer we need to see the device before quoting.
        // variant: 'diagnostics' | 'quick_look' | 'unable_to_quote'
        const variant = data?.variant || 'quick_look'
        const method = data?.method || 'sms'
        const deviceName = `${enquiry.device_make || ''} ${enquiry.device_model || ''}`.trim() || 'your device'

        const variantMessages: Record<string, string> = {
          diagnostics: `Hi ${enquiry.customer_name}! 👋\n\nThanks for your enquiry about your ${deviceName}. We'd need to run a proper diagnostic on it before we can give you an accurate quote.\n\nThe diagnostic is £40 and is deducted from the total repair bill if you go ahead.\n\nPop in to the shop during opening hours and we'll take a look.\n\nNFD Repairs\nnfdr.uk/h`,
          quick_look: `Hi ${enquiry.customer_name}! 👋\n\nThanks for your enquiry about your ${deviceName}. I'll need to have a quick look at it before I can give you a proper quote.\n\nPop in whenever suits during opening hours — no charge for a quick look.\n\nNFD Repairs\nnfdr.uk/h`,
          unable_to_quote: `Hi ${enquiry.customer_name}! 👋\n\nThanks for your enquiry about your ${deviceName}. I'm unable to give you a quote without seeing it first — the repairability depends on the extent of the damage.\n\nPop in during opening hours and we'll assess it in person. No charge for the assessment.\n\nNFD Repairs\nnfdr.uk/h`,
        }

        const inspectionMessage = variantMessages[variant] || variantMessages.quick_look
        updateFields.quote_sent_method = method
        updateFields.staff_response = inspectionMessage
        updateFields.responded_at = now
        updateFields.status = 'more_info_requested'

        notificationTitle = `Inspection Requested: ${enquiry.device_make || ''} ${enquiry.device_model || ''}`
        notificationBody = `${enquiry.customer_name} told to bring device in (${variant}).`

        // Send the inspection message via SMS/email (after DB update)
        ;(pendingQuoteSend as any) = {
          method,
          inspectionMessage,
          isInspection: true,
        }
        break
      }

      case 'decline_enquiry': {
        // Staff can't take this job on (part unavailable, beyond our
        // capability, etc). The customer gets a polite decline with the
        // reason, and the enquiry is filed as dismissed.
        const reason = String(data?.reason || '').trim().slice(0, 500)
        if (!reason) {
          return NextResponse.json({ error: 'A reason is required — the customer is told why.' }, { status: 400, headers })
        }
        const method = data?.method || 'sms'
        const deviceName = `${enquiry.device_make || ''} ${enquiry.device_model || ''}`.trim() || 'your device'

        const declineMessage = `Hi ${enquiry.customer_name}! 👋\n\nThanks for your enquiry about your ${deviceName}. We've looked into it but unfortunately we're not able to take this one on — ${reason}\n\nSorry we can't help this time. If anything changes, just let us know.\n\nNFD Repairs\nnfdr.uk/h`

        updateFields.status = 'rejected'
        updateFields.quote_sent_method = method
        updateFields.staff_response = declineMessage
        updateFields.responded_at = now
        updateFields.staff_notes = [enquiry.staff_notes, `Declined — reason sent to customer: ${reason}`].filter(Boolean).join('\n')

        notificationTitle = `Declined: ${enquiry.device_make || ''} ${enquiry.device_model || ''}`
        notificationBody = `${enquiry.customer_name} told we can't take this on.`

        pendingQuoteSend = {
          method,
          deviceName,
          isInspection: true,
          inspectionMessage: declineMessage,
          templateKey: 'ENQUIRY_DECLINED',
          emailSubject: `Your enquiry about your ${deviceName} — NFD Repairs`,
        } as any
        break
      }

      case 'schedule_remote_session': {
        const sessionTime = data?.session_time || ''
        if (!sessionTime) {
          return NextResponse.json({ error: 'session_time is required' }, { status: 400, headers })
        }
        updateFields.status = 'more_info_requested'
        updateFields.staff_notes = `Remote session scheduled: ${sessionTime}`
        notificationTitle = `🖥️ Remote Session Scheduled: ${enquiry.customer_name}`
        notificationBody = `Time: ${sessionTime}`
        // SMS will be sent below after the update
        break
      }

      case 'confirm_dropoff':
      case 'decline_dropoff': {
        // Customer stated a hoped-for drop-off day; staff either confirm it
        // or redirect them to come during opening hours instead.
        const confirmed = action === 'confirm_dropoff'
        const deviceName = `${enquiry.device_make || ''} ${enquiry.device_model || ''}`.trim() || 'your device'
        const dayLabel = resolveDropoffDayLabel(enquiry, data?.day_label)
        const hoursMap = await getOpeningHours(supabase)
        const dayHours = hoursForLabel(hoursMap, dayLabel)

        const dropoffMessage = confirmed
          ? `Hi ${enquiry.customer_name}! 👋\n\nYes — ${dayLabel} works for us. Pop in any time${dayHours ? ` between ${dayHours}` : ' during opening hours'} and we'll get your ${deviceName} booked in.\n\nJust so you know: drop-off isn't a booked slot, and not every repair is done same-day — we'll assess it and keep you posted.\n\nNFD Repairs\nnfdr.uk/h`
          : `Hi ${enquiry.customer_name}! 👋\n\nUnfortunately ${dayLabel} doesn't work for us. We're open ${openingHoursSummary(hoursMap)} — pop in any time during those hours, no appointment needed, and we'll get your ${deviceName} sorted.\n\nNFD Repairs\nnfdr.uk/h`

        updateFields.dropoff_status = confirmed ? 'confirmed' : 'alternative_suggested'
        updateFields.staff_response = dropoffMessage
        updateFields.responded_at = now

        notificationTitle = `Drop-off ${confirmed ? 'Confirmed' : 'Redirected'}: ${enquiry.device_make || ''} ${enquiry.device_model || ''}`
        notificationBody = `${enquiry.customer_name} — ${dayLabel}`

        pendingQuoteSend = {
          method: 'both',
          deviceName,
          isInspection: true,
          inspectionMessage: dropoffMessage,
          templateKey: confirmed ? 'DROPOFF_CONFIRMED' : 'DROPOFF_ALTERNATIVE',
          emailSubject: confirmed
            ? `${deviceName} — ${dayLabel} works, pop in during opening hours`
            : `${deviceName} — please come during our opening hours`,
        } as any
        break
      }

      default: {
        return NextResponse.json({ error: 'Unknown action: ' + action }, { status: 400, headers })
      }
    }

    // Update enquiry
    const { error: updateError } = await supabase
      .from('enquiries')
      .update(updateFields)
      .eq('id', enquiry.id)

    if (updateError) {
      // If a migration adding these columns hasn't been applied yet the
      // update fails on the unknown columns — retry without them so the
      // core enquiry update (price, status) still lands.
      const {
        quote_action_token,
        quote_action_token_expires_at,
        quote_action_token_revoked_at,
        dropoff_status,
        part_status,
        ...coreFields
      } = updateFields
      const { error: retryError } = await supabase
        .from('enquiries')
        .update(coreFields)
        .eq('id', enquiry.id)
      if (retryError) {
        console.error('Failed to update enquiry:', retryError)
      } else {
        console.error('Enquiry updated without optional columns (migration pending?):', updateError)
      }
    }

    // Create notification for staff (for significant actions).
    // Staff-initiated actions don't need an alert — the staff member just
    // performed the action, and every insert triggers a push to their device.
    if (notificationTitle && !staffOnlyActions.includes(action) && action !== 'schedule_remote_session') {
      try {
        await supabase.from('notifications').insert({
          type: 'QUOTE_ACTION',
          title: notificationTitle,
          body: notificationBody,
          is_read: false,
        } as any)
      } catch (e) { console.error('Notification insert failed:', e) }
    }

    // Send MacroDroid webhook for reserve_repair (customer approved quote)
    if (action === 'reserve_repair') {
      try {
        await fetch('https://trigger.macrodroid.com/4e59ada0-b4c6-443d-b189-3c7aa21a8454/repair-request', {
          method: 'POST',
          body: `https://nfd-repairs-app.vercel.app/app/enquiries?ref=${enquiry.enquiry_ref}`,
        })
      } catch (e) {
        console.error('[MacroDroid] Failed to send webhook:', e)
      }

      // Also send NF Hub push notification
      try {
        await fetch('https://notify-50nol3u3c-jimmys-projects-9bf84ee4.vercel.app/api/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            app_id: 'nfd-repairs',
            title: notificationTitle,
            body: notificationBody,
            category: 'status_update',
            priority: 'high',
            deep_link: `https://nfd-repairs-app.vercel.app/app/enquiries?ref=${enquiry.enquiry_ref}`,
          }),
        })
      } catch (e) {
        console.error('[Notify] Failed to send push:', e)
      }
    }

    // Send confirmation SMS for reserve actions
    if (action === 'reserve_repair' || action === 'reserve_part') {
      const webhookUrl = process.env.MACRODROID_WEBHOOK_URL
      if (webhookUrl && enquiry.customer_phone) {
        const smsMessage = action === 'reserve_repair'
          ? `Hi ${enquiry.customer_name}! 👋\n\nWe have got your ${enquiry.device_make || ''} ${enquiry.device_model || ''} repair request ✅\n\nWe will be in touch ASAP with next steps.\n\nNFD Repairs\nnfdr.uk/h`
          : `Hi ${enquiry.customer_name}! 👋\n\nWe will look into getting a part for your ${enquiry.device_make || ''} ${enquiry.device_model || ''} ✅\n\nWe will be in touch to confirm.\n\nNFD Repairs\nnfdr.uk/h`
        try {
          const smsResponse = await sendViaMacroDroid(webhookUrl, enquiry.customer_phone, smsMessage)
          try {
            await supabase.from('sms_logs').insert({
              template_key: action === 'reserve_repair' ? 'REPAIR_RESERVED' : 'PART_RESERVED',
              body_rendered: smsMessage,
              status: smsResponse.ok ? 'SENT' : 'FAILED',
              sent_at: smsResponse.ok ? now : null,
            } as any)
          } catch (e) { console.error('SMS log failed:', e) }
        } catch (e) { console.error('Confirmation SMS failed:', e) }
      }
    }

    // Send SMS + email for remote session scheduling
    if (action === 'schedule_remote_session' && enquiry.customer_phone) {
      const sessionTime = data?.session_time || ''
      const webhookUrl = process.env.MACRODROID_WEBHOOK_URL
      const smsMessage = `Hi ${enquiry.customer_name}! 👋\n\nYour remote support session is booked for ${sessionTime}.\n\nPlease make sure your laptop is:\n• Turned on and awake (not sleeping)\n• Unlocked and logged in\n• Connected to the internet\n• Running the RustDesk app we sent you\n\nWe'll text you 5 minutes before we connect. Go make a cup of tea while we work. ☕\n\nNFD Repairs\nnfdr.uk/h`
      if (webhookUrl) {
        try {
          const smsResponse = await sendViaMacroDroid(webhookUrl, enquiry.customer_phone, smsMessage)
          try {
            await supabase.from('sms_logs').insert({
              template_key: 'REMOTE_SESSION_SCHEDULED',
              body_rendered: smsMessage,
              status: smsResponse.ok ? 'SENT' : 'FAILED',
              sent_at: smsResponse.ok ? now : null,
            } as any)
          } catch (e) { console.error('SMS log failed:', e) }
        } catch (e) { console.error('Remote session SMS failed:', e) }
      }
      // Also send email if available
      if (enquiry.customer_email) {
        try {
          await sendEmail(
            enquiry.customer_email,
            'Your Remote Support Session is Booked — NFD Repairs',
            `<div style="font-family:Poppins,Arial,sans-serif;max-width:600px;margin:0 auto;">
              <h2>Your remote support session is booked</h2>
              <p>Hi ${enquiry.customer_name},</p>
              <p>Your remote support session is booked for <strong>${sessionTime}</strong>.</p>
              <h3>Before your session:</h3>
              <ul>
                <li>Keep your laptop turned on and awake (not sleeping)</li>
                <li>Make sure it's unlocked and logged in</li>
                <li>Make sure it's connected to the internet</li>
                <li>Keep the RustDesk app running</li>
              </ul>
              <p>We'll text you 5 minutes before we connect.</p>
              <p>If you need to reschedule, just reply to this email.</p>
              <p>New Forest Device Repairs<br>5a New Street, Lymington, SO41 9BH<br>07410 381247</p>
            </div>`,
            `Hi ${enquiry.customer_name},\n\nYour remote support session is booked for ${sessionTime}.\n\nBefore your session:\n• Keep your laptop turned on and awake (not sleeping)\n• Make sure it's unlocked and logged in\n• Make sure it's connected to the internet\n• Keep the RustDesk app running\n\nWe'll text you 5 minutes before we connect.\n\nIf you need to reschedule, just reply to this email.\n\nNew Forest Device Repairs\n5a New Street, Lymington, SO41 9BH`
          )
        } catch (e) { console.error('Remote session email failed:', e) }
      }
    }

    // Send quote SMS/email — AFTER DB update so data is committed first
    if (pendingQuoteSend) {
      const pqs: any = pendingQuoteSend
      const { method, quoteUrl, isInstant, priceText, deviceName, repairName, customerName, partOption, additionalRepairs } = pqs
      const personalisedMessage: string = pqs.personalisedMessage || ''
      const isInspection: boolean = pqs.isInspection === true
      const inspectionMessage: string = pqs.inspectionMessage || ''
      const templateKey: string = pqs.templateKey || 'NEEDS_INSPECTION'
      const emailSubject: string = pqs.emailSubject || `Your Repair Enquiry: ${deviceName || 'Your Device'} — We'd Like to Take a Look`

      // --- Inspection / drop-off message (no quote link, just "bring it in") ---
      if (isInspection) {
        if (method === 'sms' || method === 'both') {
          const webhookUrl = process.env.MACRODROID_WEBHOOK_URL
          if (webhookUrl && enquiry.customer_phone) {
            try {
              const smsResponse = await sendViaMacroDroid(webhookUrl, enquiry.customer_phone, inspectionMessage)
              await supabase.from('sms_logs').insert({
                template_key: templateKey,
                body_rendered: inspectionMessage,
                status: smsResponse.ok ? 'SENT' : 'FAILED',
                sent_at: smsResponse.ok ? now : null,
              } as any)
            } catch (e) { console.error('Inspection SMS failed:', e) }
          }
        }
        if (method === 'email' || method === 'both') {
          if (enquiry.customer_email) {
            const emailHtml = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;background:#FAF5E9;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#FAF5E9;padding:24px 0;"><tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.08);max-width:600px;">
<tr><td style="background:linear-gradient(135deg,#009B4D,#007a3d);padding:28px 30px;text-align:center;">
<h1 style="color:#fff;margin:0;font-size:20px;font-weight:700;">New Forest Device Repairs</h1>
</td></tr>
<tr><td style="padding:32px 30px 20px;">
<h2 style="color:#1a1a2e;margin:0 0 12px;font-size:18px;">Hi ${escapeHtml(enquiry.customer_name || '')},</h2>
<p style="color:#555;font-size:15px;line-height:1.6;white-space:pre-wrap;margin:0 0 20px;">${escapeHtml(inspectionMessage)}</p>
</td></tr>
<tr><td style="background:#f8f9fa;padding:20px 30px;border-top:1px solid #eee;text-align:center;">
<p style="color:#aaa;font-size:13px;margin:0;"><a href="https://nfdr.uk/h" style="color:#009B4D;text-decoration:none;">Opening hours</a> &nbsp;|&nbsp; <a href="https://nfdr.uk" style="color:#009B4D;text-decoration:none;">nfdr.uk</a></p>
</td></tr>
</table></td></tr></table></body></html>`
            try {
              await sendEmail(enquiry.customer_email, emailSubject, emailHtml, inspectionMessage)
              await supabase.from('email_logs').insert({ subject: emailSubject, body: inspectionMessage, status: 'SENT' } as any)
            } catch (e) { console.error('Inspection email failed:', e) }
          }
        }
        // Skip the quote-send block below for inspection messages
        return NextResponse.json({ success: true, action, enquiry_ref: enquiry.enquiry_ref }, { headers })
      }

      // --- Quote SMS/email/AI Call (instant or personalised with price) ---
      let quoteDelivered = false

      if (method === 'call' || method === 'sms_and_call') {
        const aiDeskBase = (process.env.AI_DESK_URL || 'https://ai-desk-theta.vercel.app').replace(/\/+$/, '')
        const aiDeskKey = process.env.AI_DESK_API_KEY || process.env.CRON_SECRET
        if (aiDeskKey && enquiry.customer_phone) {
          try {
            const callRes = await fetch(`${aiDeskBase}/api/outbound/call`, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${aiDeskKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                to: enquiry.customer_phone,
                purpose: 'personalised_quote',
                customerName: enquiry.customer_name,
                device: `${enquiry.device_make || ''} ${enquiry.device_model || ''}`.trim() || 'your device',
                repair: enquiry.repair_type || 'repair',
                priceText,
                notes: personalisedMessage || undefined,
                quoteUrl,
                enquiryRef: enquiry.enquiry_ref,
                // AI Desk only understands in_stock/parts_needed — a service
                // job gets the same "pop in during opening hours" instruction.
                partStatus: (pendingQuoteSend as any)?.partStatus === 'parts_needed' ? 'parts_needed' : 'in_stock',
              }),
              signal: AbortSignal.timeout(15_000),
            })
            const callData = await callRes.json().catch(() => ({}))
            if (callRes.ok && (callData as any)?.callSid) {
              aiCallSid = (callData as any).callSid
              quoteDelivered = true
            } else {
              // e.g. out of hours (422) or attempt cap (429) — surface it so
              // staff know to try again later or send a text instead.
              aiCallError = (callData as any)?.error || `AI call couldn't start (${callRes.status})`
              console.error('AI outbound quote call blocked:', callRes.status, callData)
            }
          } catch (e) {
            console.error('AI outbound quote call failed:', e)
            aiCallError = 'Could not reach AI Desk to place the call'
          }
        } else {
          aiCallError = !enquiry.customer_phone
            ? 'No customer phone number on this enquiry'
            : 'AI Desk key not configured'
        }
      }

      if (method === 'sms' || method === 'both' || method === 'sms_and_call') {
        const webhookUrl = process.env.MACRODROID_WEBHOOK_URL
        if (!webhookUrl) {
          console.error('[SMS] MACRODROID_WEBHOOK_URL not set — SMS will not be sent')
        } else if (!enquiry.customer_phone) {
          console.error('[SMS] No customer phone on enquiry — cannot send SMS')
        } else {
          const addRepairsText = enquiry.additional_repairs && enquiry.additional_repairs.length > 0
            ? `\n\nAlso booked:\n${enquiry.additional_repairs.map((r: any) => `${r.display_name || r.repair} — £${r.price}`).join('\n')}\nTotal: £${(enquiry.quoted_price || 0) + enquiry.additional_repairs.reduce((s: number, r: any) => s + r.price, 0)}`
            : ''
          const personalisedText = personalisedMessage ? `\n\n${personalisedMessage}` : ''
          const smsMessage = isInstant
            ? `Hi ${enquiry.customer_name}! 👋\n\nYour quote: ${deviceName} ${repairName} — ${priceText}${addRepairsText}${personalisedText}\n\nTo proceed, click here:\n${quoteUrl}\n\nOpening hours & directions: nfdr.uk/h\n\nQuestions? Reply to this text.\n\nNFD Repairs`
            : `Hi ${enquiry.customer_name}! 👋\n\nThanks for your enquiry about your ${deviceName}. We will get back to you with a personalised quote within working hours.\n\nOpening hours & directions: nfdr.uk/h\n\nQuestions? Reply to this text.\n\nNFD Repairs`
          try {
            const smsResponse = await sendViaMacroDroid(webhookUrl, enquiry.customer_phone, smsMessage)
            if (smsResponse.ok) quoteDelivered = true
            try {
              await supabase.from('sms_logs').insert({
                template_key: personalisedMessage ? 'PERSONALISED_QUOTE' : 'QUOTE_SENT',
                body_rendered: smsMessage,
                status: smsResponse.ok ? 'SENT' : 'FAILED',
                sent_at: smsResponse.ok ? now : null,
              } as any)
            } catch (e) { console.error('SMS log failed:', e) }
          } catch (e) { console.error('Quote SMS failed:', e) }
        }
      }

      if (method === 'email' || method === 'both') {
        if (enquiry.customer_email) {
          const emailSubject = isInstant
            ? `Your Repair Quote: ${deviceName} ${repairName} — ${priceText}`
            : `Your Repair Enquiry: ${deviceName} — We'll be in touch`

          const personalisedHtml = personalisedMessage
            ? `<p style="color:#555;font-size:15px;line-height:1.6;white-space:pre-wrap;margin:0 0 20px;">${escapeHtml(personalisedMessage)}</p>`
            : ''

          const emailHtml = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;background:#FAF5E9;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#FAF5E9;padding:24px 0;">
<tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.08);max-width:600px;">

<tr><td style="background:linear-gradient(135deg,#009B4D,#007a3d);padding:28px 30px;text-align:center;">
<h1 style="color:#fff;margin:0;font-size:20px;font-weight:700;letter-spacing:0.5px;">New Forest Device Repairs</h1>
</td></tr>

<tr><td style="padding:32px 30px 20px;">
<h2 style="color:#1a1a2e;margin:0 0 12px;font-size:18px;">Hi ${customerName},</h2>
${isInstant ? `
<p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;">Your quote for your <strong style="color:#1a1a2e;">${deviceName}</strong> ${repairName} is ready.</p>

<div style="background:#f8fdf9;border-radius:12px;padding:24px;text-align:center;margin:0 0 24px;">
<p style="color:#888;font-size:14px;margin:0 0 4px;">${deviceName} — ${repairName}</p>
${partOption ? `<p style="color:#666;font-size:13px;margin:0 0 8px;">${partOption}</p>` : ''}
${additionalRepairs ? `<p style="color:#666;font-size:13px;margin:0 0 8px;">${additionalRepairs}</p>` : ''}
<p style="color:#009B4D;font-size:32px;font-weight:800;margin:8px 0 0;">${priceText}</p>
</div>

${personalisedHtml}

<table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 12px;"><tr><td align="center">
<a href="${quoteUrl}" style="display:inline-block;background:#009B4D;color:#fff;padding:14px 44px;text-decoration:none;border-radius:8px;font-weight:700;font-size:15px;">Get This Repair Started</a>
</td></tr></table>
` : `
<p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;">Thanks for your enquiry about your <strong style="color:#1a1a2e;">${deviceName}</strong>. We'll be in touch with a personalised quote.</p>
`}
</td></tr>

<tr><td style="background:#f8f9fa;padding:20px 30px;border-top:1px solid #eee;">
<table width="100%" cellpadding="0" cellspacing="0">
<tr><td align="center">
<p style="color:#aaa;font-size:13px;margin:0 0 8px;line-height:1.5;">
<a href="https://nfdr.uk/h" style="color:#009B4D;text-decoration:none;">Opening hours</a> &nbsp;|&nbsp; <a href="https://nfdr.uk" style="color:#009B4D;text-decoration:none;">nfdr.uk</a>
</p>
</td></tr>
</table>
</td></tr>

</table>
</td></tr>
</table>
</body></html>`

          const personalisedText = personalisedMessage ? `\n\n${personalisedMessage}` : ''
          const emailText = isInstant
            ? `Hi ${enquiry.customer_name},\n\nYour quote: ${deviceName} ${repairName} — ${priceText}${enquiry.additional_repairs && enquiry.additional_repairs.length > 0 ? '\n\nAlso booked:\n' + enquiry.additional_repairs.map((r: any) => `${r.display_name || r.repair} — £${r.price}`).join('\n') + '\nTotal: £' + ((enquiry.quoted_price || 0) + enquiry.additional_repairs.reduce((s: number, r: any) => s + r.price, 0)) : ''}${personalisedText}\n\nTo proceed, click here:\n${quoteUrl}\n\nNew Forest Device Repairs\nnfdr.uk/h`
            : `Hi ${enquiry.customer_name},\n\nThanks for your enquiry about your ${deviceName}. We'll get back to you with a personalised quote.\n\nNew Forest Device Repairs\nnfdr.uk/h`
          try {
            const emailResult = await sendEmail(enquiry.customer_email, emailSubject, emailHtml, emailText)
            if (emailResult.success) quoteDelivered = true
            try {
              await supabase.from('email_logs').insert({
                subject: emailSubject,
                body: emailText,
                status: 'SENT',
              } as any)
            } catch (e) { console.error('Email log failed:', e) }
          } catch (e) { console.error('Quote email failed:', e) }
        }
      }

      // Start the automatic follow-up clock only when a real priced quote was
      // successfully delivered. Generic "we'll get back to you" acknowledgements
      // do not count as a sent quote.
      if (quoteDelivered && isInstant) {
        const { error: quoteSentAtError } = await supabase
          .from('enquiries')
          .update({ quote_sent_at: now, updated_at: now } as any)
          .eq('id', enquiry.id)

        if (quoteSentAtError) {
          console.error('[quote-send] Failed to record quote_sent_at:', quoteSentAtError)
        }
      }
    }

    return NextResponse.json({
      success: true,
      action,
      enquiry_ref: enquiry.enquiry_ref,
      aiCallSid,
      aiCallError,
    }, {
      headers,
    })
  } catch (error) {
    console.error('Error in enquiry update:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers })
  }
}

