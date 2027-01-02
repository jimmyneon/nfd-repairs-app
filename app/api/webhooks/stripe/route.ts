import { isPostalRepair } from '@/lib/postal-repair'
import { jobPaymentState } from '@/lib/job-payment-state'
import { shortTrackingLink } from '@/lib/utils'
import { NextRequest, NextResponse } from 'next/server'
import type Stripe from 'stripe'
import { createServiceClient, sendSms, isSmsConfigured } from '@/lib/resilience'
import { getFirstName, renderSmsTemplate, safeDeviceLabel } from '@/lib/sms-template'
import { getStripe } from '@/lib/stripe'
import { sendStaffPaymentNotification } from '@/lib/staff-payment-notification'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * POST /api/webhooks/stripe
 *
 * Stripe's source-of-truth callback. Signature is verified with
 * STRIPE_WEBHOOK_SECRET — this route is the ONLY writer of 'paid' status
 * on payments, and it cascades the side effects (deposit_received flags,
 * job events, fund balances, confirmation SMS).
 */
export async function POST(request: NextRequest) {
  const stripe = getStripe()
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET
  if (!stripe || !webhookSecret) {
    console.error('[Stripe webhook] Not configured')
    return NextResponse.json({ error: 'Not configured' }, { status: 503 })
  }

  const signature = request.headers.get('stripe-signature')
  if (!signature) {
    return NextResponse.json({ error: 'Missing signature' }, { status: 400 })
  }

  // Raw body is required for signature verification
  const rawBody = await request.text()
  let event: Stripe.Event
  try {
    event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret)
  } catch (err: any) {
    console.error('[Stripe webhook] Bad signature:', err.message)
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 })
  }

  const supabase = createServiceClient()

  try {
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        await handleSessionCompleted(
          supabase,
          event.data.object as Stripe.Checkout.Session
        )
        break

      case 'checkout.session.expired':
        await markBySession(
          supabase,
          (event.data.object as Stripe.Checkout.Session).id,
          'expired'
        )
        break

      case 'payment_intent.payment_failed': {
        const pi = event.data.object as Stripe.PaymentIntent
        await supabase
          .from('payments')
          .update({ status: 'failed', updated_at: new Date().toISOString() })
          .eq('stripe_payment_intent_id', pi.id)
          .eq('status', 'open')
        break
      }

      case 'charge.refunded': {
        const charge = event.data.object as Stripe.Charge
        const piId =
          typeof charge.payment_intent === 'string'
            ? charge.payment_intent
            : charge.payment_intent?.id
        if (piId) {
          const { data: payment } = await supabase
            .from('payments')
            .update({ status: 'refunded', updated_at: new Date().toISOString() })
            .eq('stripe_payment_intent_id', piId)
            .select('id, job_id, kind, amount_pence')
            .single()
          if (payment?.job_id) {
            await supabase.from('job_events').insert({
              job_id: payment.job_id,
              type: 'SYSTEM',
              message: 'Stripe payment refunded — review job before continuing',
            })
          }
          const amount = (charge.amount_refunded ?? payment?.amount_pence ?? 0) / 100
          await sendStaffPaymentNotification(supabase, {
            title: `Refund issued — £${amount.toFixed(2)}`,
            body: payment
              ? `${paymentKindLabel(payment.kind)} refunded — review the job before continuing.`
              : 'A Stripe payment was refunded — review the job before continuing.',
            jobId: payment?.job_id || null,
            deepLink: payment?.job_id
              ? `https://nfd-repairs-app.vercel.app/app/jobs/${payment.job_id}`
              : 'https://nfd-repairs-app.vercel.app/app/notifications',
          })
        }
        break
      }

      default:
        // Unhandled events are acknowledged so Stripe stops retrying
        break
    }

    return NextResponse.json({ received: true })
  } catch (error) {
    console.error('[Stripe webhook] Handler error:', error)
    // 500 → Stripe retries, which is what we want for transient failures
    return NextResponse.json({ error: 'Handler failed' }, { status: 500 })
  }
}

async function markBySession(
  supabase: ReturnType<typeof createServiceClient>,
  sessionId: string,
  status: 'expired' | 'failed'
) {
  await supabase
    .from('payments')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('stripe_session_id', sessionId)
    .eq('status', 'open')
}

async function handleSessionCompleted(
  supabase: ReturnType<typeof createServiceClient>,
  session: Stripe.Checkout.Session
) {
  // Klarna and other delayed methods can complete checkout before payment settles.
  if (session.payment_status !== 'paid') return
  const now = new Date().toISOString()
  const metadataKind = (session.metadata?.kind || 'remote_support') as string
  const piId =
    typeof session.payment_intent === 'string'
      ? session.payment_intent
      : session.payment_intent?.id ?? null

  // Sessions created via /api/payments/checkout already have a row whose
  // entity links are authoritative — only flip status, never overwrite links
  // from metadata (a malformed metadata value must not break the cascade).
  // Side effects only run on the open→paid transition: Stripe can deliver
  // events more than once, and fund increments must not double-count.
  const { data: updatedRows, error: updateErr } = await supabase
    .from('payments')
    .update({
      stripe_payment_intent_id: piId,
      status: 'paid',
      paid_at: now,
      updated_at: now,
      amount_pence: session.amount_total ?? 0,
      customer_email: session.customer_details?.email ?? null,
    })
    .eq('stripe_session_id', session.id)
    .eq('status', 'open')
    .select('id, job_id, enquiry_ref, repair_fund_id, amount_pence, kind, paid_at')

  if (updateErr) throw updateErr

  type PaymentRow = {
    id: string
    job_id: string | null
    enquiry_ref: string | null
    repair_fund_id: string | null
    amount_pence: number
    kind: string
    status?: string
    paid_at?: string | null
  } | null

  let payment: PaymentRow = updatedRows?.[0] ?? null
  let ranTransition = Boolean(payment)

  if (!payment) {
    // Either a redelivery (row already terminal) or a session we didn't
    // create — distinguish by fetching the row.
    const { data: existing } = await supabase
      .from('payments')
      .select('id, job_id, enquiry_ref, repair_fund_id, amount_pence, kind, status, paid_at')
      .eq('stripe_session_id', session.id)
      .maybeSingle()

    if (existing) {
      payment = existing
    } else {
      // Session created outside /api/payments/checkout (e.g. remote support)
      // — record it from metadata.
      const { data: inserted, error: insertErr } = await supabase
        .from('payments')
        .insert({
          stripe_session_id: session.id,
          stripe_payment_intent_id: piId,
          kind: metadataKind,
          job_id: session.metadata?.job_id || null,
          enquiry_ref: session.metadata?.enquiry_ref || null,
          repair_fund_id: session.metadata?.repair_fund_id || null,
          amount_pence: session.amount_total ?? 0,
          currency: session.currency ?? 'gbp',
          status: 'paid',
          paid_at: now,
          updated_at: now,
          customer_email: session.customer_details?.email ?? null,
        })
        .select('id, job_id, enquiry_ref, repair_fund_id, amount_pence, kind, paid_at')
        .single()

      if (insertErr) {
        // Unique violation = a concurrent delivery already recorded it.
        if (insertErr.code === '23505') {
          const { data: raced } = await supabase
            .from('payments')
            .select('id, job_id, enquiry_ref, repair_fund_id, amount_pence, kind, status, paid_at')
            .eq('stripe_session_id', session.id)
            .maybeSingle()
          payment = raced
        } else {
          throw insertErr
        }
      } else {
        payment = inserted
        ranTransition = true
      }
    }
  }

  const kind = payment?.kind || metadataKind
  let jobId = payment?.job_id || session.metadata?.job_id || null
  const enquiryRef = payment?.enquiry_ref || session.metadata?.enquiry_ref || null
  const fundId =
    payment?.repair_fund_id || session.metadata?.repair_fund_id || null
  const amountPence = payment?.amount_pence ?? session.amount_total ?? 0
  const paidAt = payment?.paid_at || now

  // An enquiry checkout can finish after staff have converted it into a job.
  // Resolve that link at settlement time, not at checkout creation time.
  const settled = ranTransition || payment?.status === 'paid'
  const isDeposit = kind === 'job_deposit' || kind === 'enquiry_deposit'
  const isRepairPayment = isDeposit || kind === 'job_payment' || kind === 'enquiry_payment'
  if (settled && enquiryRef && (kind === 'enquiry_deposit' || kind === 'enquiry_payment')) {
    const { data: enquiry, error: enquiryError } = await supabase.from('enquiries')
      .select('converted_job_id').eq('enquiry_ref', enquiryRef).single()
    if (enquiryError) throw enquiryError
    const { error } = await supabase.from('enquiries')
      .update(isDeposit ? { deposit_received: true, deposit_received_at: paidAt } : { payment_received: true })
      .eq('enquiry_ref', enquiryRef)
    if (error) throw error
    if (enquiry?.converted_job_id && !jobId) {
      jobId = enquiry.converted_job_id
      if (payment) {
        const { error: linkError } = await supabase.from('payments')
          .update({ job_id: jobId, updated_at: now }).eq('id', payment.id).is('job_id', null)
        if (linkError) throw linkError
      }
    }
  }

  if (settled && isRepairPayment && jobId) {
    const { data: job, error: jobReadError } = await supabase
      .from('jobs')
      .select('status,price_total,deposit_required,deposit_received,deposit_received_at,deposit_amount,payment_received,parts_ordered_at,requires_parts_order,parts_required')
      .eq('id', jobId)
      .single()
    if (jobReadError || !job) throw jobReadError || new Error('Payment job not found')
    const { data: srcEnquiry, error: enquiryReadError } = await supabase
      .from('enquiries').select('enquiry_ref').eq('converted_job_id', jobId).maybeSingle()
    if (enquiryReadError) throw enquiryReadError
    const { data: paidRows, error: paidErr } = await supabase
      .from('payments').select('amount_pence, kind')
      .or(srcEnquiry ? `job_id.eq.${jobId},enquiry_ref.eq.${srcEnquiry.enquiry_ref}` : `job_id.eq.${jobId}`)
      .eq('status', 'paid')
    if (paidErr) throw paidErr
    const state = jobPaymentState(job, paidRows || [])
    const requiredDeposit = Math.round(Number(job.deposit_amount ?? 20) * 100)
    const depositCovered = job.deposit_required && (job.deposit_received || state.fullyPaid ||
      (isDeposit && requiredDeposit > 0 && state.paid >= requiredDeposit))
    const newlyCovered = depositCovered && !job.deposit_received
    const active = !['CANCELLED', 'COMPLETED', 'COLLECTED'].includes(job.status)

    // Queue the customer receipt before updating flags; a webhook retry can
    // safely repeat the upsert using the payment UUID, without a second text.
    if (active && payment && newlyCovered) {
      await queueDepositReceivedSms(supabase, jobId, amountPence, payment.id, !isDeposit)
    }

    const update: Record<string, unknown> = { updated_at: now }
    if (newlyCovered) {
      update.deposit_received = true
      update.deposit_received_at = paidAt
    }
    if (state.fullyPaid && !job.payment_received) update.payment_received = true
    if (Object.keys(update).length > 1) {
      const { error } = await supabase.from('jobs').update(update).eq('id', jobId)
      if (error) throw error
    }

    // Existing auto-parts cron only advances paid jobs with a scheduled time.
    // Never claim parts are already on order just because a payment arrived.
    if (active && depositCovered && job.status === 'AWAITING_DEPOSIT' &&
        (job.requires_parts_order || job.parts_required) && !job.parts_ordered_at) {
      const { error } = await supabase.from('jobs')
        .update({ parts_ordered_at: new Date(Date.parse(paidAt) + 60 * 60 * 1000).toISOString() })
        .eq('id', jobId).eq('status', 'AWAITING_DEPOSIT').is('parts_ordered_at', null)
      if (error) throw error
    }

    if (ranTransition && (isDeposit || state.fullyPaid)) await supabase.from('job_events').insert({
      job_id: jobId,
      type: 'SYSTEM',
      message: isDeposit
        ? `Deposit of £${(amountPence / 100).toFixed(2)} paid via Stripe`
        : `Repair paid in full via Stripe (£${(state.paid / 100).toFixed(2)})`,
    })
  }

  if (ranTransition && kind === 'fund_topup' && fundId) {
    const { data: fund } = await supabase
      .from('repair_funds')
      .select('balance_pence, target_amount_pence')
      .eq('id', fundId)
      .single()
    if (fund) {
      const newBalance = fund.balance_pence + amountPence
      const funded = newBalance >= fund.target_amount_pence
      await supabase
        .from('repair_funds')
        .update({
          balance_pence: newBalance,
          status: funded ? 'funded' : 'open',
          funded_at: funded ? now : null,
          updated_at: now,
        })
        .eq('id', fundId)
      if (funded) await sendFundedSms(supabase, fundId)
    }
  }

  // Retry undelivered staff alerts even when a previous webhook already marked
  // the payment paid. Delivery acknowledgement and the bell use stable IDs.
  if (settled && payment) {
    await notifyStaffOfPayment(supabase, {
      kind: jobId && kind === 'enquiry_deposit' ? 'job_deposit' : jobId && kind === 'enquiry_payment' ? 'job_payment' : kind,
      jobId,
      enquiryRef,
      fundId,
      amountPence,
      payerEmail: session.customer_details?.email ?? null,
      paymentId: payment.id,
    })
  }
}

const APP_URL = 'https://nfd-repairs-app.vercel.app'

function paymentKindLabel(kind: string | null | undefined): string {
  switch (kind) {
    case 'job_deposit': return 'Repair deposit'
    case 'job_payment': return 'Repair payment'
    case 'enquiry_deposit': return 'Enquiry deposit'
    case 'enquiry_payment': return 'Enquiry payment'
    case 'fund_topup': return 'Repair fund top-up'
    case 'remote_support': return 'Remote support session'
    default: return 'Stripe payment'
  }
}

/** Builds the who/what/for detail line for a paid checkout session. */
async function notifyStaffOfPayment(
  supabase: ReturnType<typeof createServiceClient>,
  opts: {
    kind: string
    jobId: string | null
    enquiryRef: string | null
    fundId: string | null
    amountPence: number
    payerEmail: string | null
    paymentId: string
  }
) {
  const amount = `£${(opts.amountPence / 100).toFixed(2)}`
  const label = paymentKindLabel(opts.kind)
  const payer = opts.payerEmail ? ` (${opts.payerEmail})` : ''

  try {
    let subject = 'A customer'
    let context = ''
    let deepLink = `${APP_URL}/app/notifications`

    if (opts.jobId) {
      const { data: job } = await supabase
        .from('jobs')
        .select('customer_name, device_make, device_model, job_ref')
        .eq('id', opts.jobId)
        .maybeSingle()
      if (job) {
        subject = job.customer_name || subject
        context = ` — ${[job.device_make, job.device_model].filter(Boolean).join(' ') || 'device'} (${job.job_ref})`
        deepLink = `${APP_URL}/app/jobs/${opts.jobId}`
      }
    } else if (opts.enquiryRef) {
      const { data: enquiry } = await supabase
        .from('enquiries')
        .select('customer_name, device_make, device_model, repair_type')
        .eq('enquiry_ref', opts.enquiryRef)
        .maybeSingle()
      if (enquiry) {
        subject = enquiry.customer_name || subject
        context = ` — ${[enquiry.device_make, enquiry.device_model].filter(Boolean).join(' ') || 'device'} ${enquiry.repair_type || ''} (${opts.enquiryRef})`.trim()
        deepLink = `${APP_URL}/app/enquiries?ref=${opts.enquiryRef}`
      }
    } else if (opts.fundId) {
      const { data: fund } = await supabase
        .from('repair_funds')
        .select('customer_name, device_summary')
        .eq('id', opts.fundId)
        .maybeSingle()
      if (fund) {
        subject = fund.customer_name || subject
        context = ` — ${fund.device_summary || 'repair fund'}`
      }
    } else {
      context = ` — ${label.toLowerCase()}`
    }

    await sendStaffPaymentNotification(supabase, {
      title: `${label} — ${amount}`,
      body: `${subject}${payer} paid ${amount}${context}.`,
      jobId: opts.jobId,
      deepLink,
    }, opts.paymentId)
  } catch (err) {
    console.error('[Stripe webhook] staff payment notification failed:', err)
    throw err // Stripe retries; the payment remains paid.
  }
}

/** Durable, idempotent receipt; the existing SMS drain handles delivery/retries. */
async function queueDepositReceivedSms(
  supabase: ReturnType<typeof createServiceClient>,
  jobId: string,
  amountPence: number,
  paymentId: string,
  fullPayment: boolean
) {
    const { data: job, error: jobError } = await supabase
      .from('jobs')
      .select('customer_name, customer_phone, device_make, device_model, tracking_token, short_token, source')
      .eq('id', jobId)
      .single()
    if (jobError) throw jobError
    if (isPostalRepair(job) || !job?.customer_phone || !String(job.customer_phone).trim()) return
    const firstName = getFirstName(job.customer_name)
    const amount = (amountPence / 100).toFixed(2)
    const trackingLink = shortTrackingLink(job.short_token || job.tracking_token)
    const { data: template } = await supabase.from('sms_templates')
      .select('*').eq('key', 'DEPOSIT_RECEIVED').eq('is_active', true).maybeSingle()
    const message = fullPayment
      ? `Hi ${firstName}, thanks — we've received your £${amount} repair payment. We'll arrange the parts order and text you when the parts arrive.\n\nYour repair updates: ${trackingLink}\n\nNFD Repairs`
      : template
        ? renderSmsTemplate(template.body, {
            first_name: firstName,
            deposit_amount: amount,
            device_summary: safeDeviceLabel(job.device_make, job.device_model),
            tracking_link: trackingLink,
          })
        : `Hi ${firstName}! Your £${amount} deposit is paid — we'll arrange your parts order and text you when the parts arrive.\n\nYour repair updates: ${trackingLink}\n\nNFD Repairs`
    const { error } = await supabase.from('sms_logs').upsert({
      id: paymentId, job_id: jobId, template_key: 'DEPOSIT_RECEIVED',
      recipient_phone: job.customer_phone, body_rendered: message,
      status: 'PENDING', retry_count: 0,
    }, { onConflict: 'id', ignoreDuplicates: true })
    if (error) throw error
}

/** Heads-up text when a repair fund reaches its target. */
async function sendFundedSms(
  supabase: ReturnType<typeof createServiceClient>,
  fundId: string
) {
  if (!isSmsConfigured()) return
  try {
    const { data: fund } = await supabase
      .from('repair_funds')
      .select('customer_name, customer_phone, device_summary, target_amount_pence')
      .eq('id', fundId)
      .single()
    if (!fund?.customer_phone || !String(fund.customer_phone).trim()) return

    const firstName = getFirstName(fund.customer_name)
    const target = (fund.target_amount_pence / 100).toFixed(0)
    await sendSms(
      fund.customer_phone,
      `Hi ${firstName}! You've saved the full £${target} for your ${fund.device_summary || 'device'} repair — nice one!\n\nPop in or reply to this text and we'll get it booked in.\n\nNFD Repairs`
    )
  } catch (err) {
    console.error('[Stripe webhook] Funded SMS failed:', err)
  }
}
