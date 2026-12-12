import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { sendEmail } from '@/lib/email'
import { sendSms } from '@/lib/resilience'
import { corsHeaders } from '@/lib/api-auth'
import { checkRateLimit, getClientIP } from '@/lib/rate-limit'
import { generateQuoteActionToken, quoteActionTokenExpiry } from '@/lib/job-utils'
import { shortQuoteApprovalLink } from '@/lib/utils'
import { enquiryCategory, enquirySubmissionSource, enquiryChannel } from '@/lib/enquiry-inbox'
import { verifyOffer, offerVariant, REPAIR_OFFER } from '@/lib/repair-offer'

// Server-side price verification: fetch catalogue and look up the real price by quote_key
async function verifyQuotePrice(quoteKey: string, clientPrice: number | null): Promise<{ verifiedPrice: number | null; displayPrice: string | null; partOption: string | null; noPartRequired: boolean }> {
  try {
    const res = await fetch('https://newforestdevicerepairs.co.uk/data/quote-catalogue.json', {
      headers: { 'Cache-Control': 'no-store' },
    })
    if (!res.ok) return { verifiedPrice: null, displayPrice: null, partOption: null, noPartRequired: false }
    const catalogue = await res.json()
    const match = (catalogue.quotes || []).find((q: any) => q.quoteKey === quoteKey)
    if (!match) return { verifiedPrice: null, displayPrice: null, partOption: null, noPartRequired: false }
    return {
      verifiedPrice: match.customerPriceGbp ?? null,
      displayPrice: match.displayPrice ?? null,
      partOption: match.partOption ?? null,
      // Service jobs (servicing, diagnostics, software work, labour) have
      // nothing to stock-check — the customer can simply bring the device in.
      noPartRequired: match.noPartRequired === true,
    }
  } catch {
    return { verifiedPrice: null, displayPrice: null, partOption: null, noPartRequired: false }
  }
}

// Input validation helpers
const MAX_NAME = 100
const MAX_EMAIL = 255
const MAX_PHONE = 30
const MAX_TEXT = 5000
const MAX_PRICE = 10000

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}

function isValidUkPhone(phone: string): boolean {
  const c = phone.replace(/[\s\-()]/g, '')
  return /^(0[127]|\+44[127])[0-9]{8,9}$/.test(c)
}

function clampLength(str: string, max: number): string {
  return String(str || '').substring(0, max)
}

function escapeHtml(value: unknown): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

function humaniseRepair(value: unknown): string {
  return String(value || 'repair').replace(/_/g, ' ').replace(/\s+/g, ' ').trim()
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
    // Rate limit: 10 submissions per minute per IP
    const ip = getClientIP(request)
    const rateLimit = await checkRateLimit(ip, 'enquiries_submit', 10)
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
    
    const {
      enquiry_type,
      customer_name,
      customer_email,
      customer_phone,
      // Web Services fields
      project_type,
      sector,
      number_pages,
      goals,
      project_description,
      existing_website,
      existing_url,
      budget,
      timeline,
      // Home Services fields
      service_type,
      address,
      address_type,
      preferred_date,
      preferred_time,
      description,
      // Repair Quote fields
      device_category,
      device_make,
      device_model,
      device_colour,
      repair_type,
      screen_option,
      quoted_price,
      quote_type,
      issue_description,
      terms_accepted,
      proceed_with_repair,
      marketing_consent,
      quote_source,
      additional_repairs,
      part_option,
      display_price,
      warranty,
      estimated_time,
      quote_key,
      payday_date,
      accessories,
      // Deposit intent (payday reserve / quote-accept) — payment itself
      // is verified separately via Stripe, never trusted from the client
      deposit_required,
      deposit_amount,
      // Repair Quote drop-off preference (when the customer hopes to bring it in)
      dropoff_preference,
      dropoff_date,
      dropoff_note,
      // Common
      additional_info,
      // Remote Support fields
      stripe_session_id,
    } = body

    // Validate required fields based on enquiry type
    if (!enquiry_type || !customer_name) {
      return NextResponse.json(
        { error: 'Missing required fields: enquiry_type, customer_name' },
        { status: 400, headers }
      )
    }

    // Input validation — clamp lengths and validate formats
    const sanitizedName = clampLength(customer_name, MAX_NAME)
    const sanitizedEmail = customer_email ? clampLength(customer_email, MAX_EMAIL) : null
    const sanitizedPhone = customer_phone ? clampLength(customer_phone, MAX_PHONE) : null
    const explicitPref =
      typeof body.preferred_contact_method === 'string' &&
      ['sms', 'call', 'email', 'both'].includes(body.preferred_contact_method)
        ? body.preferred_contact_method
        : null
    const preferredContactMethod =
      explicitPref ??
      (sanitizedPhone && sanitizedEmail
        ? 'both'
        : sanitizedEmail
          ? 'email'
          : sanitizedPhone
            ? 'sms'
            : null)

    if (sanitizedEmail && !isValidEmail(sanitizedEmail)) {
      return NextResponse.json(
        { error: 'Invalid email format' },
        { status: 400, headers }
      )
    }

    if (enquiry_type === 'repair_quote' && sanitizedPhone && !isValidUkPhone(sanitizedPhone)) {
      return NextResponse.json(
        { error: 'Invalid UK mobile number' },
        { status: 400, headers }
      )
    }

    // Clamp free-text fields
    if (issue_description) (body as any).issue_description = clampLength(issue_description, MAX_TEXT)
    if (additional_info) (body as any).additional_info = clampLength(additional_info, MAX_TEXT)
    if (project_description) (body as any).project_description = clampLength(project_description, MAX_TEXT)
    if (description) (body as any).description = clampLength(description, MAX_TEXT)
    if (quoted_price !== null && quoted_price !== undefined) {
      const p = Number(quoted_price)
      if (isNaN(p) || p < 0 || p > MAX_PRICE) {
        return NextResponse.json(
          { error: 'Invalid quoted price' },
          { status: 400, headers }
        )
      }
    }

    // Email required for web/home services and remote support, optional for repair_quote and business
    if (enquiry_type !== 'repair_quote' && enquiry_type !== 'business' && !sanitizedEmail) {
      return NextResponse.json(
        { error: 'Missing required field: customer_email' },
        { status: 400, headers }
      )
    }

    // Phone required for repair_quote and remote_support (unless email is provided)
    if ((enquiry_type === 'repair_quote' || enquiry_type === 'remote_support') && !sanitizedPhone && !sanitizedEmail) {
      return NextResponse.json(
        { error: 'Missing required field: customer_phone or customer_email' },
        { status: 400, headers }
      )
    }

    if (enquiry_type === 'web_services') {
      if (!project_type || !sector || !number_pages || !goals || !project_description) {
        return NextResponse.json(
          { error: 'Missing required web services fields' },
          { status: 400, headers }
        )
      }
    } else if (enquiry_type === 'home_services') {
      if (!service_type || !address || !description) {
        return NextResponse.json(
          { error: 'Missing required home services fields' },
          { status: 400, headers }
        )
      }
    }

    // Stripe payment verification for remote support enquiries
    // Verifies that the customer actually paid via Stripe before creating
    // the enquiry. Rejects submissions without a valid paid session.
    let stripePaymentVerified = false
    let stripePaymentAmount = 0
    if (enquiry_type === 'remote_support') {
      if (!stripe_session_id) {
        return NextResponse.json(
          { error: 'Payment verification required: missing Stripe session ID. Please complete payment first.' },
          { status: 402, headers }
        )
      }
      const stripeSecretKey = process.env.STRIPE_SECRET_KEY
      if (!stripeSecretKey) {
        console.error('[Remote Support] STRIPE_SECRET_KEY not set — cannot verify payment')
        return NextResponse.json(
          { error: 'Payment verification not configured. Please try again later.' },
          { status: 503, headers }
        )
      }
      try {
        const stripe = await import('stripe')
        const stripeClient = new stripe.default(stripeSecretKey)
        const session = await stripeClient.checkout.sessions.retrieve(stripe_session_id)

        // Verify the session belongs to this product (not a different Stripe product)
        if (session.metadata?.product !== 'remote_support_session') {
          console.warn('[Remote Support] Session metadata mismatch:', session.metadata?.product)
          return NextResponse.json(
            { error: 'Could not verify payment. Please try again.' },
            { status: 402, headers }
          )
        }

        // Verify the amount is correct (£60 = 6000p)
        if (session.amount_total !== 6000) {
          console.warn('[Remote Support] Amount mismatch:', session.amount_total)
          return NextResponse.json(
            { error: 'Could not verify payment. Please try again.' },
            { status: 402, headers }
          )
        }

        if (session.payment_status === 'paid') {
          // Check if this session has already been used for an enquiry (replay protection)
          const { data: existing } = await supabase
            .from('enquiries')
            .select('id')
            .eq('additional_info', `ilike%${stripe_session_id}%`)
            .eq('enquiry_type', 'remote_support')
            .limit(1)
          if (existing && existing.length > 0) {
            console.warn('[Remote Support] Replay attempt for session:', stripe_session_id)
            return NextResponse.json(
              { error: 'This payment has already been used. Please book a new session if you need another.' },
              { status: 409, headers }
            )
          }
          stripePaymentVerified = true
          stripePaymentAmount = session.amount_total
        } else {
          return NextResponse.json(
            { error: 'Payment not completed. Please complete your £60 payment first.' },
            { status: 402, headers }
          )
        }
      } catch (err: any) {
        console.error('[Remote Support] Stripe verification failed:', err.message)
        return NextResponse.json(
          { error: 'Could not verify payment. Please try again.' },
          { status: 402, headers }
        )
      }
    }

    // Server-side price verification for repair quotes
    // If a quote_key is provided, look up the real price from the catalogue
    // and override the client-sent price to prevent tampering
    let verifiedQuotedPrice = quoted_price
    let verifiedDisplayPrice = display_price
    let verifiedPartOption = part_option
    let priceTampered = false
    let cataloguePriceVerified = false
    let catalogueNoPartRequired = false
    if (enquiry_type === 'repair_quote' && quote_key) {
      const verification = await verifyQuotePrice(quote_key, quoted_price)
      if (verification.verifiedPrice !== null) {
        if (quoted_price != null && quoted_price !== verification.verifiedPrice) {
          console.warn(`[PRICE VERIFICATION] Tampered price detected for quote_key=${quote_key}: client sent ${quoted_price}, catalogue says ${verification.verifiedPrice}`)
          priceTampered = true
        }
        cataloguePriceVerified = true
        verifiedQuotedPrice = verification.verifiedPrice
        verifiedDisplayPrice = verification.displayPrice
        verifiedPartOption = verification.partOption
      }
      catalogueNoPartRequired = verification.noPartRequired
    }

    // A code alone never changes a price. Only a signed allocation for this
    // exact catalogue option can apply the authorised campaign discount.
    const offerSecret = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
    const offerClaims = body.repair_offer_token && cataloguePriceVerified
      ? verifyOffer(body.repair_offer_token, quote_key, verifiedQuotedPrice, offerSecret) : null
    if (body.repair_offer_token && (!offerClaims || enquiry_type !== 'repair_quote' || quote_source !== 'customer_wants_to_proceed' || !proceed_with_repair)) {
      return NextResponse.json({ error: 'This offer has expired or the repair selection changed. Return to your quote to continue at the current price.' }, { status: 400, headers })
    }
    const offerNote = offerClaims ? `OCT5: £5 discount applied; original selected repair £${verifiedQuotedPrice}. Request received before 31 October deadline. Parts must be confirmed; discount applies to completed repair.` : null
    if (offerClaims) {
      verifiedQuotedPrice = Number(verifiedQuotedPrice) - REPAIR_OFFER.amount
      verifiedDisplayPrice = `£${verifiedQuotedPrice}`
    }
    // Keep the incoming channel; preferred contact is only how to reply.
    const persistedQuoteSource = enquirySubmissionSource(quote_source, body.source)
    const persistedAdditionalInfo = offerNote ? [clampLength(additional_info, MAX_TEXT - 500), offerNote].filter(Boolean).join('\n') : additional_info || null
    const persistedIssueDescription = offerNote ? [clampLength(issue_description, MAX_TEXT - 500), offerNote].filter(Boolean).join('\n') : issue_description || null

    // Issue a quote-action token up front for repair enquiries so callers
    // (e.g. AI Desk phone flow) can be texted a link to THEIR quote page
    // immediately — not the generic quote form.
    const quoteActionToken =
      enquiry_type === 'repair_quote' ? generateQuoteActionToken() : null
    let quoteUrl: string | null = null

    // Insert enquiry into database
    let enquiryRef: string = ''
    let enquiryId: string | null = null
    try {
      const { data: enquiry, error: enquiryError } = await supabase
        .from('enquiries')
        .insert({
          enquiry_type,
          customer_name: sanitizedName,
          customer_email: sanitizedEmail || null,
          customer_phone: sanitizedPhone || null,
          preferred_contact_method: preferredContactMethod,
          // Web Services fields
          project_type: project_type || null,
          sector: sector || null,
          number_pages: number_pages || null,
          goals: goals || null,
          project_description: project_description || null,
          existing_website: existing_website || null,
          existing_url: existing_url || null,
          budget: budget || null,
          timeline: timeline || null,
          // Home Services fields
          service_type: service_type || null,
          address: address || null,
          address_type: address_type || null,
          preferred_date: preferred_date || null,
          preferred_time: preferred_time || null,
          description: description || null,
          // Repair Quote fields
          device_category: device_category || null,
          device_make: device_make || null,
          device_model: device_model || null,
          device_colour: device_colour || null,
          repair_type: repair_type || null,
          screen_option: screen_option || null,
          quoted_price: verifiedQuotedPrice || null,
          quote_type: quote_type || null,
          issue_description: persistedIssueDescription,
          terms_accepted: terms_accepted || false,
          proceed_with_repair: proceed_with_repair || false,
          marketing_consent: marketing_consent || false,
          quote_source: persistedQuoteSource,
          intake_channel: enquiryChannel({ id: '', enquiry_type, status: 'pending', created_at: '', quote_source: persistedQuoteSource, additional_info }).key,
          additional_repairs: additional_repairs || null,
          part_option: verifiedPartOption || null,
          display_price: verifiedDisplayPrice || null,
          warranty: warranty || null,
          estimated_time: estimated_time || null,
          quote_key: quote_key || null,
          payday_date: payday_date || null,
          accessories: accessories || null,
          deposit_required: deposit_required === true,
          deposit_amount: Number(deposit_amount) > 0 && Number(deposit_amount) <= 500
            ? Number(deposit_amount)
            : null,
          dropoff_preference: dropoff_preference || null,
          dropoff_date: dropoff_date || null,
          dropoff_note: dropoff_note ? clampLength(dropoff_note, MAX_TEXT) : null,
          // Common
          additional_info: enquiry_type === 'remote_support'
            ? [additional_info, stripePaymentVerified ? `Stripe: PAID £${(stripePaymentAmount / 100).toFixed(0)} (session: ${stripe_session_id?.substring(0, 20)}...)` : 'Stripe: NOT VERIFIED'].filter(Boolean).join(' | ')
            : persistedAdditionalInfo,
          help_type: body.help_type || null,
          quote_action_token: quoteActionToken,
          quote_action_token_expires_at: quoteActionToken
            ? quoteActionTokenExpiry()
            : null,
          status: proceed_with_repair ? 'approved' : 'pending',
        })
        .select()
        .single() as any

      if (enquiryError) {
        console.error('Failed to create enquiry:', enquiryError)
        // Try again without the new columns that may not exist in DB yet
        const { data: enquiry2, error: enquiryError2 } = await supabase
          .from('enquiries')
          .insert({
            enquiry_type,
            customer_name,
            customer_email: customer_email || null,
            customer_phone: customer_phone || null,
            preferred_contact_method: preferredContactMethod,
            project_type: project_type || null,
            sector: sector || null,
            number_pages: number_pages || null,
            goals: goals || null,
            project_description: project_description || null,
            existing_website: existing_website || null,
            existing_url: existing_url || null,
            budget: budget || null,
            timeline: timeline || null,
            service_type: service_type || null,
            address: address || null,
            address_type: address_type || null,
            preferred_date: preferred_date || null,
            preferred_time: preferred_time || null,
            description: description || null,
            device_category: device_category || null,
            device_make: device_make || null,
            device_model: device_model || null,
            repair_type: repair_type || null,
            screen_option: screen_option || null,
            quoted_price: verifiedQuotedPrice || null,
            quote_type: quote_type || null,
            issue_description: persistedIssueDescription,
            terms_accepted: terms_accepted || false,
            proceed_with_repair: proceed_with_repair || false,
            marketing_consent: marketing_consent || false,
            quote_source: persistedQuoteSource,
            intake_channel: enquiryChannel({ id: '', enquiry_type, status: 'pending', created_at: '', quote_source: persistedQuoteSource, additional_info }).key,
            payday_date: payday_date || null,
            accessories: accessories || null,
            additional_info: persistedAdditionalInfo,
            status: proceed_with_repair ? 'approved' : 'pending',
          })
          .select()
          .single() as any

        if (enquiryError2) {
          console.error('Fallback insert also failed:', enquiryError2)
          return NextResponse.json(
            { error: 'Failed to create enquiry' },
            { status: 500, headers }
          )
        }
        enquiryRef = enquiry2.enquiry_ref
        enquiryId = enquiry2.id
      } else {
        enquiryRef = enquiry.enquiry_ref
        enquiryId = enquiry.id
        if (quoteActionToken) {
          quoteUrl = shortQuoteApprovalLink(enquiryRef, quoteActionToken)
        }
      }
    } catch (insertErr: any) {
      console.error('Insert exception:', insertErr)
      return NextResponse.json(
        { error: 'Failed to create enquiry' },
        { status: 500, headers }
      )
    }

    // Create notification for staff.
    // AI Desk phone enquiries set proceed_with_repair only when the caller
    // has accepted on the call — treat them like the website's "I want to
    // proceed" button so staff get the same CHECK STOCK & CONVERT TO JOB
    // notification and the customer gets the same acknowledgement text.
    const isProceed = (quote_source === 'customer_wants_to_proceed' || quote_source === 'ai-desk-phone') && proceed_with_repair
    const isPayday = quote_source === 'reserve_for_payday' && proceed_with_repair
    const isTimingLossRisk = quote_source === 'timing_loss_risk'
    // Store conversion linkage server-side, even if the browser closes before
    // its analytics batch flushes. Control requests are linked in the same way.
    const offerSession = offerClaims?.session || body.repair_offer_session
    if (enquiry_type === 'repair_quote' && quote_source === 'customer_wants_to_proceed'
      && body.repair_offer_campaign === REPAIR_OFFER.id && typeof offerSession === 'string'
      && /^[a-zA-Z0-9_-]{8,100}$/.test(offerSession)) {
      try {
        const { error: offerEventError } = await supabase.from('quote_analytics_events').insert({
          session_id: offerSession, enquiry_ref: enquiryRef, event_type: 'repair_experiment_request_saved',
          event_data: { campaign: REPAIR_OFFER.id, variant: offerVariant(offerSession, offerSecret),
            discount_applied: Boolean(offerClaims), discount_amount: offerClaims ? REPAIR_OFFER.amount : 0,
            quoted_price: verifiedQuotedPrice, quote_key },
        })
        if (offerEventError) console.error('Repair offer analytics linkage failed:', offerEventError.message)
      } catch (error) { console.error('Repair offer analytics linkage failed:', error) }
    }

    const isPriceOptionReview = quote_source === 'price_option_review'
    const isRecoveryReview = isTimingLossRisk || isPriceOptionReview
    const isRemoteSupport = enquiry_type === 'remote_support'
    const isPersonalisedQuoteNeeded = enquiry_type === 'repair_quote'
      && !verifiedQuotedPrice
      && !isProceed
      && !isPayday
    const notifTitle = isRemoteSupport
      ? `🖥️ REMOTE SUPPORT: ${device_make || ''} ${device_model || ''}`
      : enquiry_type === 'repair_quote'
      ? isTimingLossRisk
        ? `⏱️ TIMING LOSS RISK: ${device_make || ''} ${device_model || ''}`
        : isPriceOptionReview
          ? `🔎 PRICE / OPTION REVIEW: ${device_make || ''} ${device_model || ''}`
          : isPayday
            ? `💰 RESERVE FOR PAYDAY: ${device_make || ''} ${device_model || ''}`
            : isProceed
          ? `🔥 CUSTOMER WANTS TO PROCEED: ${device_make || ''} ${device_model || ''}`
          : isPersonalisedQuoteNeeded
            ? `📝 PERSONALISED QUOTE NEEDED: ${device_make || ''} ${device_model || ''}`
            : `New Repair Quote: ${device_make || ''} ${device_model || ''}`
      : `${enquiryCategory({ id: '', enquiry_type, status: 'pending', created_at: '', quote_source: persistedQuoteSource, additional_info }).label} received`
    const notifBody = isRemoteSupport
      ? `${customer_name} - ${issue_description || 'Remote support request'} - £60 PAID${additional_info ? ' - ' + additional_info : ''}`
      : enquiry_type === 'repair_quote'
      ? `${customer_name} - ${repair_type || 'Repair'}${verifiedQuotedPrice ? ' - £' + verifiedQuotedPrice : ' - Personalized quote'}${isTimingLossRisk ? ' - TIMING BLOCKED: review only; do not promise late opening' : isPriceOptionReview ? ' - REVIEW CURRENT SUITABLE OPTIONS; no price haggling' : isPayday ? ` - PAYDAY: ${payday_date} - ORDER PART & HOLD SLOT` : isProceed ? ' - CHECK STOCK & CONVERT TO JOB' : isPersonalisedQuoteNeeded ? ' - SEND QUOTE FROM APP' : ''}${priceTampered ? ' - ⚠️ PRICE TAMPERED' : ''}`
      : `${customer_name} - ${enquiry_type === 'web_services' ? project_type : enquiry_type === 'business' ? (body.help_type || 'Business') : service_type}${enquiry_type === 'business' && additional_info ? ` — ${String(additional_info).slice(0, 140)}` : ''}`

    if (enquiry_type !== 'repair_quote') await supabase.from('notifications').insert({
      type: isRemoteSupport ? 'REMOTE_SUPPORT' : isRecoveryReview ? 'NEW_ENQUIRY' : isPayday ? 'CUSTOMER_PROCEED' : isProceed ? 'CUSTOMER_PROCEED' : isPersonalisedQuoteNeeded ? 'PERSONALISED_QUOTE' : 'NEW_ENQUIRY',
      title: notifTitle,
      body: notifBody,
      link: `/app/enquiries?ref=${enquiryRef}`,
      is_read: false,
    } as any)

    // Repair quotes use the durable staff-reminder queue. Keep direct staff
    // notifications here only for non-repair services/AI Desk outcomes.
    // Keep this separate from MACRODROID_WEBHOOK_URL, which is the customer SMS
    // endpoint and expects JSON containing phone + message.
    const notificationWebhookUrl =
      process.env.MACRODROID_NOTIFICATION_WEBHOOK_URL ||
      'https://trigger.macrodroid.com/4e59ada0-b4c6-443d-b189-3c7aa21a8454/repair-request'
    if (enquiry_type !== 'repair_quote' && (isRemoteSupport || body.source === 'ai-desk')) {
      try {
        const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://nfd-repairs-app.vercel.app'
        const enquiryUrl = `${appUrl}/app/enquiries?ref=${enquiryRef}`
        // Body must be the bare URL — the MacroDroid macro opens the webhook
        // body as a link, so any surrounding text breaks tap-to-open. The
        // human-readable detail goes out via the NF Hub push below instead.
        await fetch(notificationWebhookUrl, {
          method: 'POST',
          body: enquiryUrl,
        })
      } catch (e) {
        console.error('[MacroDroid] Failed to send staff notification:', e)
      }
    }

    // Send NF Hub push notification — carries the full title/body text and a
    // deep link, unlike MacroDroid whose body must stay a bare URL. Fires for
    // personalised quotes, reviews, remote support, and every AI Desk call
    // outcome so staff see WHAT the caller wanted without opening the app.
    if (enquiry_type !== 'repair_quote' && (isRemoteSupport || body.source === 'ai-desk')) {
      try {
        const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://nfd-repairs-app.vercel.app'
        await fetch('https://notify-50nol3u3c-jimmys-projects-9bf84ee4.vercel.app/api/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            app_id: 'nfd-repairs',
            title: notifTitle,
            body: notifBody,
            category: 'status_update',
            priority: 'high',
            deep_link: `${appUrl}/app/enquiries?ref=${enquiryRef}`,
          }),
        })
      } catch (e) {
        console.error('[Notify] Failed to send push for personalised quote:', e)
      }
    }

    // A proceed enquiry for a service repair (servicing, diagnostics, software,
    // labour — flagged noPartRequired in the catalogue) needs no stock check
    // and no quote approval: convert it straight into an AWAITING_DEVICE job,
    // which texts the customer "just pop in anytime" with their tracking link.
    // Only when the whole request is part-free — mixed repairs still go
    // through the normal staff stock check.
    let convertedJob: { jobRef?: string; trackingUrl?: string; smsSent?: boolean; emailSent?: boolean } | null = null
    const hasAdditionalRepairs = Array.isArray(additional_repairs) && additional_repairs.length > 0
    if (isProceed && catalogueNoPartRequired && cataloguePriceVerified && verifiedQuotedPrice != null && !hasAdditionalRepairs && enquiryId) {
      try {
        const appUrl = (process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin).replace(/\/+$/, '')
        const convRes = await fetch(`${appUrl}/api/enquiries/convert-to-job`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${process.env.CRON_SECRET}`,
          },
          body: JSON.stringify({
            enquiry_id: enquiryId,
            stock_status: 'no_parts',
            staff_notes: 'Auto-booked on accept — service repair, no part to order.',
          }),
          signal: AbortSignal.timeout(20_000),
        })
        const convData = await convRes.json().catch(() => ({})) as any
        if (convRes.ok && (convData?.job_ref || convData?.already_converted)) {
          convertedJob = {
            jobRef: convData.job_ref,
            trackingUrl: convData.tracking_url,
            smsSent: convData.sms_sent,
            emailSent: convData.email_sent,
          }
        } else {
          console.error('[submit] service auto-conversion failed:', convRes.status, convData)
          try {
            await supabase.from('enquiries').update({
              staff_notes: `[auto] Service repair should have converted with no_parts but conversion failed (${convData?.error || convRes.status}) — convert manually.`,
              updated_at: new Date().toISOString(),
            }).eq('id', enquiryId)
          } catch (e) { console.error('[submit] failed to note auto-conversion failure:', e) }
        }
      } catch (e) {
        console.error('[submit] service auto-conversion threw:', e)
      }
    }

    // The normal fixed-price "Get This Repair Started" path is a real customer
    // commitment, so acknowledge it immediately after the enquiry is safely saved.
    // This is a service message about their request, not a marketing follow-up.
    const acknowledgement = { sms: false, email: false }
    if (isProceed && convertedJob) {
      // Convert-to-job already sent the customer message.
      acknowledgement.sms = convertedJob.smsSent === true
      acknowledgement.email = convertedJob.emailSent === true
    } else if (isProceed) {
      const deviceLabel = [device_make, device_model].filter(Boolean).join(' ').trim() || 'device'
      const repairLabel = humaniseRepair(repair_type)
      const priceLabel = verifiedDisplayPrice || (verifiedQuotedPrice ? `£${verifiedQuotedPrice}` : '')
      const priceText = priceLabel ? ` at ${priceLabel}` : ''
      const secureQuoteUrl = quoteUrl || ''
      const firstName = sanitizedName.split(/\s+/)[0] || sanitizedName || 'there'

      if (sanitizedPhone) {
        const smsBody = `Hi ${firstName}! 👋\n\nWe've got your request for the ${deviceLabel} ${repairLabel}${priceText}.\n\nWe're taking a look at it now. We'll let you know if there's anything you need to know before coming in.${secureQuoteUrl ? `\n\nYour quote: ${secureQuoteUrl}` : ''}\n\nNFD Repairs`
        try {
          const smsResult = await sendSms(sanitizedPhone, smsBody)
          acknowledgement.sms = smsResult.ok
          try {
            await supabase.from('sms_logs').insert({
              template_key: 'REPAIR_REQUEST_RECEIVED',
              recipient_phone: sanitizedPhone,
              body_rendered: smsBody,
              status: smsResult.ok ? (smsResult.queued ? 'PENDING' : 'SENT') : 'FAILED',
              sent_at: smsResult.ok && !smsResult.queued ? new Date().toISOString() : null,
              error_message: smsResult.ok ? null : String(smsResult.body || '').substring(0, 500),
            } as any)
          } catch (logError) {
            console.error('[submit] Repair request acknowledgement SMS log failed:', logError)
          }
        } catch (smsError) {
          console.error('[submit] Repair request acknowledgement SMS failed:', smsError)
        }
      }

      if (sanitizedEmail) {
        const safeName = escapeHtml(firstName)
        const safeDevice = escapeHtml(deviceLabel)
        const safeRepair = escapeHtml(repairLabel)
        const safePrice = escapeHtml(priceLabel)
        const safeUrl = escapeHtml(secureQuoteUrl)
        const subject = `Repair request received — ${deviceLabel}`
        const emailHtml = `
          <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#222;">
            <h2 style="color:#009B4D;">Repair request received</h2>
            <p>Hi ${safeName},</p>
            <p>We've got your request for the <strong>${safeDevice}</strong> ${safeRepair}${safePrice ? ` at <strong>${safePrice}</strong>` : ''}.</p>
            <p>We're taking a look at it now. We'll let you know if there's anything you need to know before coming in.</p>
            ${safeUrl ? `<p><a href="${safeUrl}" style="display:inline-block;background:#009B4D;color:#fff;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:bold;">View your quote</a></p>` : ''}
            <p style="color:#666;font-size:14px;">Nothing else is required right now. If a part needs ordering, we'll let you know before asking for any deposit.</p>
            <p>NFD Repairs</p>
          </div>`
        const emailText = `Hi ${firstName},\n\nWe've got your request for the ${deviceLabel} ${repairLabel}${priceText}.\n\nWe're taking a look at it now. We'll let you know if there's anything you need to know before coming in.${secureQuoteUrl ? `\n\nYour quote: ${secureQuoteUrl}` : ''}\n\nNothing else is required right now. If a part needs ordering, we'll let you know before asking for any deposit.\n\nNFD Repairs`
        try {
          const emailResult = await sendEmail(sanitizedEmail, subject, emailHtml, emailText)
          acknowledgement.email = emailResult.success === true
        } catch (emailError) {
          console.error('[submit] Repair request acknowledgement email failed:', emailError)
        }
      }
    }

    return NextResponse.json({
      success: true,
      enquiry_ref: enquiryRef,
      quote_url: quoteUrl,
      acknowledgement,
      repair_offer_applied: Boolean(offerClaims),
      quoted_price: verifiedQuotedPrice,
      // Service repairs convert immediately — callers can tell the customer
      // to simply pop in rather than wait for a parts check.
      service_job: Boolean(convertedJob),
      converted_to_job: Boolean(convertedJob),
      job_ref: convertedJob?.jobRef || null,
      tracking_url: convertedJob?.trackingUrl || null,
      message: convertedJob
        ? 'Your repair is booked in — just bring the device in during opening hours.'
        : isProceed
        ? 'Your repair request has been saved. We are taking a look at it now.'
        : 'Your enquiry has been submitted successfully. We will contact you within 24 hours.',
    }, {
      headers,
    })
  } catch (error) {
    console.error('Error processing enquiry submission:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500, headers }
    )
  }
}

