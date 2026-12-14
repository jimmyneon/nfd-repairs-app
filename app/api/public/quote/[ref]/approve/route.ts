import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { checkRateLimit, getClientIP } from '@/lib/rate-limit'
import { isQuoteActionTokenValid } from '@/lib/job-utils'
import { normalizePublicQuoteRef } from '@/lib/public-quote-options'
import { lookupCatalogueQuote, autoBookEnquiry, type AutoBooked } from '@/lib/enquiry-autobook'

export const dynamic = 'force-dynamic'

/**
 * POST /api/public/quote/[ref]/approve?t=<quote_action_token>
 *
 * Public endpoint for customers to approve their quote without signing in.
 *
 * SECURITY: the `ref` identifies the quote; the `t` (quote_action_token)
 * authorises the action. A valid token is ALWAYS required — rows with a
 * NULL token are not publicly accessible (staff must send a new secure
 * link to generate one). Rate limited.
 */
export async function POST(request: NextRequest, { params }: { params: { ref: string } }) {
  // Rate limit: quote approve attempts.
  const ip = getClientIP(request)
  const rl = await checkRateLimit(ip, 'quote:approve', 10)
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
  }

  const supabase = createServiceClient()

  try {
    const ref = normalizePublicQuoteRef(params.ref)
    const token = new URL(request.url).searchParams.get('t')
    const body = await request.json().catch(() => ({}))
    const newAddOns: Array<{ repair: string; displayName: string; price: number }> = body.additional_repairs || []

    // Try enquiries table first
    const { data: enquiry, error: enquiryError } = await supabase
      .from('enquiries')
      .select('id,enquiry_ref,device_make,device_model,repair_type,quoted_price,additional_repairs,part_option,screen_option,part_status,quote_key,converted_to_job,converted_job_id,quote_action_token,quote_action_token_expires_at,quote_action_token_revoked_at')
      .eq('enquiry_ref', ref)
      .maybeSingle()

    if (enquiry && !enquiryError) {
      // Authorise: a valid token is always required. NULL-token rows are
      // not publicly accessible — staff must send a new secure link.
      if (!enquiry.quote_action_token ||
          !isQuoteActionTokenValid(token, enquiry.quote_action_token_expires_at, enquiry.quote_action_token_revoked_at) ||
          token !== enquiry.quote_action_token) {
        return NextResponse.json({ error: 'Invalid or expired quote link' }, { status: 403 })
      }

      const existingAddOns = enquiry.additional_repairs || []
      const allAddOns = [...existingAddOns, ...newAddOns]

      const { error: updateErr } = await supabase
        .from('enquiries')
        .update({
          status: 'approved',
          additional_repairs: allAddOns,
          updated_at: new Date().toISOString(),
        })
        .eq('enquiry_ref', ref)

      if (updateErr) {
        return NextResponse.json({ error: 'Failed to approve quote' }, { status: 500 })
      }

      // The database queues one immediate/repeating staff alert for every approval path.

      // Approving is the same commitment as ticking "proceed" on the enquiry
      // form — run the same auto-booking so a verifiable repair converts to a
      // job and texts the customer the right next step, instead of sitting
      // for staff to notice the alert. Anything it can't verify (extra
      // repairs, genuine parts, unmatched stock) stays on the manual path.
      let autoBooked: AutoBooked | null = null
      if (!enquiry.converted_to_job && !enquiry.converted_job_id) {
        try {
          const appUrl = (process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin).replace(/\/+$/, '')
          const catalogueMatch = await lookupCatalogueQuote({
            quoteKey: enquiry.quote_key,
            repairType: enquiry.repair_type,
            deviceModel: enquiry.device_model,
            partOption: enquiry.part_option || enquiry.screen_option,
          })
          autoBooked = await autoBookEnquiry({
            supabase,
            appUrl,
            enquiryId: enquiry.id,
            additionalRepairs: allAddOns,
            partStatus: enquiry.part_status,
            catalogueMatch,
            priceVerified: catalogueMatch.verifiedPrice != null,
            quotedPrice: catalogueMatch.verifiedPrice ?? enquiry.quoted_price,
            partOptionText: catalogueMatch.partOption || enquiry.part_option || enquiry.screen_option,
            quoteKey: catalogueMatch.quoteKey || enquiry.quote_key,
            deviceMake: enquiry.device_make || catalogueMatch.deviceMake,
            deviceModel: enquiry.device_model || catalogueMatch.deviceModel,
            repairType: enquiry.repair_type,
            notePrefix: 'Auto-booked on quote approval',
          })
        } catch (e) {
          console.error('[approve] auto-book threw:', e)
        }
      }

      return NextResponse.json({
        success: true,
        auto_booked: autoBooked
          ? { kind: autoBooked.kind, job_ref: autoBooked.jobRef, tracking_url: autoBooked.trackingUrl }
          : null,
      })
    }

    // Fallback: jobs table by UUID
    const { data: job, error: jobError } = await supabase
      .from('jobs')
      .select('id,job_ref,device_make,device_model,quoted_price,price_total,additional_issues,quote_action_token,quote_action_token_expires_at,quote_action_token_revoked_at')
      .eq('id', ref)
      .maybeSingle()

    if (jobError || !job) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    }

    // Authorise: a valid token is always required. NULL-token rows are
    // not publicly accessible — staff must send a new secure link.
    if (!job.quote_action_token ||
        !isQuoteActionTokenValid(token, job.quote_action_token_expires_at, job.quote_action_token_revoked_at) ||
        token !== job.quote_action_token) {
      return NextResponse.json({ error: 'Invalid or expired quote link' }, { status: 403 })
    }

    const updateFields: Record<string, any> = {
      status: 'QUOTE_APPROVED',
      status_changed_at: new Date().toISOString(),
      quote_approved_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }

    if (newAddOns.length > 0) {
      const existingAddOns = job.additional_issues || []
      updateFields.additional_issues = [...existingAddOns, ...newAddOns]
      updateFields.price_total = (job.quoted_price || job.price_total || 0) + newAddOns.reduce((s, r) => s + r.price, 0)
    }

    const { error: updateError } = await supabase
      .from('jobs')
      .update(updateFields)
      .eq('id', ref)

    if (updateError) {
      return NextResponse.json({ error: 'Failed to approve quote' }, { status: 500 })
    }

    await supabase.from('job_events').insert({
      job_id: ref,
      event_type: 'QUOTE_APPROVED',
      event_data: {
        quoted_price: job.quoted_price || job.price_total,
        approved_by: 'customer',
        additional_repairs: newAddOns,
      },
      created_at: new Date().toISOString(),
    } as any)

    const jobNotifBody = `${job.job_ref}: ${job.device_make} ${job.device_model} - Customer approved the quote (£${job.quoted_price || job.price_total})${newAddOns.length > 0 ? ` (+${newAddOns.length} add-on${newAddOns.length > 1 ? 's' : ''})` : ''}`
    await supabase.from('notifications').insert({
      type: 'QUOTE_APPROVED',
      title: 'Quote Approved',
      body: jobNotifBody,
      job_id: ref,
      is_read: false,
    })

    try {
      await fetch('https://trigger.macrodroid.com/4e59ada0-b4c6-443d-b189-3c7aa21a8454/repair-request', {
        method: 'POST',
        body: `https://nfd-repairs-app.vercel.app/app/enquiries?ref=${job.job_ref}`,
      })
    } catch (e) {
      console.error('[MacroDroid] Failed to send webhook:', e)
    }

    try {
      await fetch('https://notify-50nol3u3c-jimmys-projects-9bf84ee4.vercel.app/api/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          app_id: 'nfd-repairs',
          title: 'Quote Approved',
          body: jobNotifBody,
          category: 'status_update',
          priority: 'high',
          deep_link: 'https://nfd-repairs-app.vercel.app/admin',
        }),
      })
    } catch (e) {
      console.error('[Notify] Failed to send push:', e)
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error approving quote:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
