import { NextRequest, NextResponse } from 'next/server'
import { waitUntil } from '@vercel/functions'
import { completeBookingCheckin } from '@/lib/booking-checkin-server'
import { sendStaffWebPush } from '@/lib/staff-web-push'
import { dispatchBookingNotification } from '@/lib/booking-notification-dispatch'
import { createClient } from '@supabase/supabase-js'
import { getFirstName, renderSmsTemplate, safeDeviceLabel } from '@/lib/sms-template'
import { repairPaymentLink, shortTrackingLink, shortOnboardingLink, getAppUrl, shortHoursLink } from '@/lib/utils'
import { createServiceClient, supabaseRetry, fetchWithTimeout } from '@/lib/resilience'
import { requireStaffUser } from '@/lib/api-auth'
import { applyJobStock } from '@/lib/stock-jobs'
import { linkOpenEnquiriesToJob } from '@/lib/enquiry-linking'
import { isUkLandline, landlineConsentMessage } from '@/lib/landline-contact'

export const maxDuration = 60

// Updated API endpoint to accept quote_requests format from AI responder
export async function POST(request: NextRequest) {
  const { user, response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse

  try {
    const body = await request.json()
    // Only the in-shop customer handover opts into early acknowledgement.
    // Persist the job and queue its SMS first; delivery can continue after the response.
    const deferNotifications = body.defer_notifications === true && body.source === 'staff_manual' && body.onboarding_completed === true
    const finishCheckin = (jobId: string) => {
      if (user && deferNotifications && body.checkin_session_id) {
        waitUntil(completeBookingCheckin(user.id, body.checkin_session_id, body.checkin_total_steps, jobId))
      }
    }
    const dispatchNotification = (send: () => Promise<void>) => dispatchBookingNotification(send, deferNotifications, waitUntil)
    
    // Accept both old format and new quote_requests format
    const {
      // Quote_requests format (from AI responder)
      name,
      phone,
      email,
      device_make,
      device_model,
      issue,
      description,
      additional_issues,
      type,
      source,
      page,
      quoted_price,
      requires_parts_order,
      conversation_id,
      customer_id,
      quote_request_id,
      
      // Old format (for backwards compatibility)
      customer_name,
      customer_phone,
      device_summary,
      repair_summary,
      price_total,
      parts_required,
      deposit_required,
      deposit_amount,
      
      // Onboarding fields (from manual job creation)
      device_password,
      password_not_applicable,
      customer_signature,
      terms_accepted,
      marketing_opt_in,
      onboarding_completed,
      
      // Device possession tracking
      device_in_shop,
      
      // Import options (from JSON import)
      initial_status,
      skip_sms,
      quick_intake,
      
      // Warranty
      is_warranty,
      linked_warranty_ticket_id,
    } = body

    // Map quote_requests fields to jobs fields
    const jobData = {
      // Customer details
      customer_name: name || customer_name,
      customer_phone: phone || customer_phone,
      customer_email: email || body.customer_email || null,
      
      // Device details
      device_type: body.device_type || null,
      device_make: device_make || 'Unknown',
      device_model: device_model || device_summary || 'Unknown',
      issue: issue || repair_summary || 'Repair needed',
      description: description || null,
      additional_issues: additional_issues || [],
      
      // Type & source
      type: type || 'repair',
      source: source || 'api',
      page: page || null,
      
      // Pricing
      quoted_price: is_warranty ? 0 : (quoted_price || price_total || 0),
      price_total: is_warranty ? 0 : (price_total || quoted_price || 0),
      quoted_at: quoted_price ? new Date().toISOString() : null,
      
      // Parts & deposit (always £20 for parts when deposit required)
      // Auto-infer parts_required from initial_status if status implies parts are needed
      // But deposit_required is ONLY set if explicitly requested or status is AWAITING_DEPOSIT
      // Warranty jobs: no deposit ever
      requires_parts_order: is_warranty ? (requires_parts_order || parts_required || false) : (requires_parts_order || parts_required || 
                           (initial_status && ['PARTS_ORDERED', 'PARTS_ARRIVED'].includes(initial_status)) || 
                           false),
      parts_required: is_warranty ? (parts_required || requires_parts_order || false) : (parts_required || requires_parts_order || 
                     (initial_status && ['PARTS_ORDERED', 'PARTS_ARRIVED'].includes(initial_status)) || 
                     false),
      deposit_required: is_warranty ? false : (deposit_required || 
                       (initial_status && initial_status === 'AWAITING_DEPOSIT') || 
                       false),
      deposit_amount: is_warranty ? null : ((deposit_required || (initial_status && initial_status === 'AWAITING_DEPOSIT')) 
                      ? 20.00 : null),
      deposit_received: false,
      
      // Relationships
      conversation_id: conversation_id || null,
      customer_id: customer_id || null,
      quote_request_id: quote_request_id || null,
      
      // Device possession - explicit for manual jobs, inferred for API jobs
      device_in_shop: source === 'staff_manual' 
        ? (device_in_shop || false)  // Use explicit value from manual form
        : source === 'walk_in_self'
        ? true  // Walk-in self-booking: device is in shop
        : false,  // API jobs - customer has device
      
      // Status - use initial_status if provided (from import), otherwise calculate
      status: initial_status || (source === 'staff_manual' 
        ? (device_in_shop ? 'RECEIVED' : 'QUOTE_APPROVED')  // Manual: RECEIVED if in shop, QUOTE_APPROVED if not
        : source === 'walk_in_self'
        ? 'RECEIVED'  // Walk-in self-booking: device is in shop
        : 'QUOTE_APPROVED'),  // API: always QUOTE_APPROVED (customer has device)
      status_changed_at: new Date().toISOString(),
      
      // Onboarding fields (if provided from manual creation)
      device_password: device_password || null,
      password_not_applicable: password_not_applicable || false,
      customer_signature: customer_signature || null,
      terms_accepted: terms_accepted || false,
      terms_accepted_at: terms_accepted ? new Date().toISOString() : null,
      marketing_opt_in: marketing_opt_in || false,
      marketing_opt_in_at: marketing_opt_in ? new Date().toISOString() : null,
      onboarding_completed: onboarding_completed || false,
      onboarding_completed_at: onboarding_completed ? new Date().toISOString() : null,
      
      // Warranty
      is_warranty: is_warranty || false,
      linked_warranty_ticket_id: linked_warranty_ticket_id || null,
      // Quick intake flag (walk-in self-booking with finish-later)
      quick_intake: quick_intake || false,
    }

    // If parts are required and job starts in RECEIVED (device already in shop),
    // set parts_ordered_at to 1 hour from now so the cron job auto-changes to PARTS_ORDERED.
    // NOTE: AWAITING_DEPOSIT jobs should NOT get parts_ordered_at until the deposit is paid.
    //   The deposit payment flow sets parts_ordered_at when the deposit is confirmed.
    if (jobData.requires_parts_order && jobData.status === 'RECEIVED') {
      const oneHourFromNow = new Date(Date.now() + 60 * 60 * 1000)
      ;(jobData as any).parts_ordered_at = oneHourFromNow.toISOString()
    }

    // Validate required fields
    if (!jobData.customer_name || !jobData.customer_phone || jobData.price_total === undefined || jobData.price_total === null) {
      return NextResponse.json(
        { error: 'Missing required fields: name/customer_name, phone/customer_phone, and price_total are required' },
        { status: 400 }
      )
    }

    const landline = isUkLandline(jobData.customer_phone)
    const consent = landline && body.landline_call_consent === true
    if (source === 'staff_manual' && landline && !consent) {
      return NextResponse.json({ error: 'Please confirm consent for diagnostic and collection calls from Alex' }, { status: 400 })
    }
    if (landline && quick_intake) {
      return NextResponse.json({ error: 'Home phone numbers cannot receive the text completion link' }, { status: 400 })
    }

    // Create Supabase client with service role for server-side operations
    const supabase = createServiceClient() as any

    const recordLandlineConsent = async (jobId: string) => {
      if (!consent) return
      const message = landlineConsentMessage(jobData.customer_phone)
      const { data: existing } = await supabase.from('job_events').select('id').eq('job_id', jobId).eq('type', 'SYSTEM').eq('message', message).limit(1)
      if (existing?.length) return
      const { error } = await supabase.from('job_events').insert({ job_id: jobId, type: 'SYSTEM', message })
      if (error) throw new Error('Booking saved but landline call consent could not be recorded. Please retry.')
    }

    // Duplicate prevention: Check for existing job with same customer/phone/device within last 5 minutes
    // This prevents multiple jobs being created when errors occur during submission
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString()
    const { data: existingJobs } = await supabase
      .from('jobs')
      .select('*')
      .eq('customer_phone', jobData.customer_phone)
      .eq('device_make', jobData.device_make)
      .eq('device_model', jobData.device_model)
      .eq('issue', jobData.issue)
      .gte('created_at', fiveMinutesAgo)
      .order('created_at', { ascending: false })
      .limit(1)

    // If duplicate found, return existing job instead of creating new one
    if (existingJobs && existingJobs.length > 0) {
      const existingJob = existingJobs[0]
      console.log('🔄 Duplicate job detected, returning existing job:', existingJob.job_ref)
      
      await recordLandlineConsent(existingJob.id)
      try { await applyJobStock(supabase, existingJob.id, null, null, 'allocation') }
      catch (error) { console.error('Stock allocation retry failed:', error) }
      // Log duplicate prevention event
      await supabase.from('job_events').insert({
        job_id: existingJob.id,
        type: 'SYSTEM',
        message: 'Duplicate job creation prevented - returned existing job',
      } as any)

      finishCheckin(existingJob.id)
      return NextResponse.json({
        success: true,
        job_id: existingJob.id,
        job_ref: existingJob.job_ref,
        tracking_token: existingJob.tracking_token,
        tracking_url: shortTrackingLink(existingJob.short_token || existingJob.tracking_token),
        status: existingJob.status,
        duplicate_prevented: true,
      })
    }

    // Insert job — retry on duplicate job_ref collisions (the DB trigger
    // uses COUNT instead of MAX, so deleted jobs cause collisions).
    let job: any = null
    let jobError: any = null
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await supabase
        .from('jobs')
        .insert(jobData)
        .select()
        .single() as any
      job = result.data
      jobError = result.error
      if (!jobError) break
      if (jobError.message?.includes('duplicate key') && jobError.message?.includes('job_ref')) {
        console.warn(`job_ref collision on attempt ${attempt + 1}, retrying...`)
        await new Promise(r => setTimeout(r, 200 * (attempt + 1)))
        continue
      }
      break
    }

    if (jobError) {
      console.error('Failed to create job:', jobError)
      return NextResponse.json(
        { error: 'Failed to create job', details: jobError.message },
        { status: 500 }
      )
    }

    await recordLandlineConsent(job.id)
    try { await applyJobStock(supabase, job.id, null, null, 'allocation') }
    catch (error) { console.error('Stock allocation on booking failed:', error) }
    // Log job creation event
    await supabase.from('job_events').insert({
      job_id: job.id,
      type: 'SYSTEM',
      message: `Job created via API from ${jobData.source}`,
    } as any)

    // Link any still-open repair_quote enquiries for this customer/device to
    // the new job so later SMS replies land here instead of auto-converting
    // the stale enquiry into a duplicate job.
    if (!is_warranty) {
      const linkedRefs = await linkOpenEnquiriesToJob(supabase, job)
      if (linkedRefs.length > 0) {
        console.log(`✅ Linked open enquiries to job ${job.job_ref}:`, linkedRefs.join(', '))
      }
    }

    // A warranty ticket's matched_job_id is the original repair. Do not replace
    // it with the new warranty work order; the new job is found through its
    // linked_warranty_ticket_id field.
    if (is_warranty && linked_warranty_ticket_id) {
      await supabase.from('warranty_ticket_events').insert({
        ticket_id: linked_warranty_ticket_id,
        type: 'SYSTEM',
        message: `Warranty job created: ${job.job_ref}`,
        metadata: { job_id: job.id, job_ref: job.job_ref }
      } as any)

      console.log(`✅ Linked warranty ticket ${linked_warranty_ticket_id} to job ${job.job_ref}`)
    }

    // If initial_status was provided (imported/manual job with skipped statuses),
    // create synthetic STATUS_CHANGE events for the logical steps that must have occurred
    if (initial_status && initial_status !== 'QUOTE_APPROVED' && initial_status !== 'RECEIVED') {
      const syntheticEvents: any[] = []
      const now = new Date()
      
      // All jobs must go through RECEIVED if they're past that point
      if (source === 'staff_manual' || ['AWAITING_DEPOSIT', 'PARTS_ORDERED', 'PARTS_ARRIVED', 'IN_REPAIR', 'DELAYED', 'READY_TO_COLLECT', 'COLLECTED', 'COMPLETED'].includes(initial_status)) {
        syntheticEvents.push({
          job_id: job.id,
          type: 'STATUS_CHANGE',
          message: 'Status changed to Received',
          created_at: new Date(now.getTime() - 60000 * syntheticEvents.length).toISOString(), // Stagger by 1 minute each
        })
      }
      
      // If deposit required and status is past AWAITING_DEPOSIT
      if (jobData.deposit_required && ['AWAITING_DEPOSIT', 'PARTS_ORDERED', 'PARTS_ARRIVED', 'IN_REPAIR', 'DELAYED', 'READY_TO_COLLECT', 'COLLECTED', 'COMPLETED'].includes(initial_status)) {
        syntheticEvents.push({
          job_id: job.id,
          type: 'STATUS_CHANGE',
          message: 'Status changed to Awaiting Deposit',
          created_at: new Date(now.getTime() - 60000 * syntheticEvents.length).toISOString(),
        })
      }
      
      // If status is PARTS_ORDERED or beyond
      if (jobData.parts_required && ['PARTS_ORDERED', 'PARTS_ARRIVED', 'IN_REPAIR', 'DELAYED', 'READY_TO_COLLECT', 'COLLECTED', 'COMPLETED'].includes(initial_status)) {
        syntheticEvents.push({
          job_id: job.id,
          type: 'STATUS_CHANGE',
          message: 'Status changed to Parts Ordered',
          created_at: new Date(now.getTime() - 60000 * syntheticEvents.length).toISOString(),
        })
      }
      
      // If status is PARTS_ARRIVED or beyond
      if (jobData.parts_required && ['PARTS_ARRIVED', 'IN_REPAIR', 'DELAYED', 'READY_TO_COLLECT', 'COLLECTED', 'COMPLETED'].includes(initial_status)) {
        syntheticEvents.push({
          job_id: job.id,
          type: 'STATUS_CHANGE',
          message: 'Status changed to Parts Arrived',
          created_at: new Date(now.getTime() - 60000 * syntheticEvents.length).toISOString(),
        })
      }
      
      // If status is IN_REPAIR or DELAYED or beyond
      if (['IN_REPAIR', 'DELAYED', 'READY_TO_COLLECT', 'COLLECTED', 'COMPLETED'].includes(initial_status)) {
        syntheticEvents.push({
          job_id: job.id,
          type: 'STATUS_CHANGE',
          message: 'Status changed to In Repair',
          created_at: new Date(now.getTime() - 60000 * syntheticEvents.length).toISOString(),
        })
      }
      
      // Finally, add the actual initial_status event (unless it's DELAYED, which is handled separately)
      if (initial_status !== 'DELAYED') {
        const statusLabels: Record<string, string> = {
          'QUOTE_APPROVED': 'Quote Approved',
          'RECEIVED': 'Received',
          'AWAITING_DEPOSIT': 'Awaiting Deposit',
          'PARTS_ORDERED': 'Parts Ordered',
          'PARTS_ARRIVED': 'Parts Arrived',
          'IN_REPAIR': 'In Repair',
          'READY_TO_COLLECT': 'Ready to Collect',
          'COLLECTED': 'Collected',
          'COMPLETED': 'Completed',
        }
        
        syntheticEvents.push({
          job_id: job.id,
          type: 'STATUS_CHANGE',
          message: `Status changed to ${statusLabels[initial_status] || initial_status}`,
          created_at: now.toISOString(),
        })
      }
      
      // Insert all synthetic events
      if (syntheticEvents.length > 0) {
        await supabase.from('job_events').insert(syntheticEvents)
        console.log(`✅ Created ${syntheticEvents.length} synthetic status events for imported job`)
      }
    }

    // Create staff notification
    await supabase.from('notifications').insert({
      type: 'NEW_JOB',
      title: 'New repair job created',
      body: `${jobData.device_make} ${jobData.device_model} - ${jobData.issue}`,
      job_id: job.id,
      is_read: false,
    } as any)

    // Avoid alerting the technician about work they just entered.
    if (!skip_sms && !deferNotifications && !String(source || '').startsWith('staff_') && source !== 'enquiry_conversion') {
      waitUntil(sendStaffWebPush(supabase as any, {
        title: 'New incoming repair', body: safeDeviceLabel(jobData.device_make, jobData.device_model) + ' — booking confirmed.',
        type: 'NEW_JOB', url: '/app/jobs/' + job.id, jobId: job.id,
      }))
    }

    // Determine SMS template based on job source and status
    // API jobs (quote approvals) no longer require onboarding before drop-off
    // Onboarding will be completed in-store or via tracking page when customer is ready
    let templateKey: string
    
    if (source === 'staff_manual' || source === 'walk_in_self') {
      // Manual or walk-in self-booking - device already in shop
      if (quick_intake) {
        templateKey = 'QUICK_INTAKE'
      } else if (jobData.deposit_required) {
        templateKey = 'DEPOSIT_REQUIRED'
      } else if (jobData.requires_parts_order) {
        templateKey = 'RECEIVED_WITH_PARTS'
      } else {
        templateKey = 'RECEIVED'
      }
    } else if (quick_intake) {
      // Customer online booking with finish later - send link to complete
      templateKey = 'QUICK_INTAKE'
    } else {
      // API/online job - customer has device, needs to drop off
      // Send simple acceptance message with location/hours
      templateKey = 'QUOTE_APPROVED'
    }
    
    console.log('🔍 SMS DEBUG - Job:', job.id, job.job_ref)
    console.log('🔍 Deposit required:', jobData.deposit_required)
    console.log('🔍 Source:', source)
    console.log('🔍 Template key:', templateKey)
    
    const { data: template, error: templateError } = await supabase
      .from('sms_templates')
      .select('*')
      .eq('key', templateKey)
      .eq('is_active', true)
      .single()

    console.log('🔍 Template found:', !!template)
    if (templateError) {
      console.error('❌ Template error:', templateError)
    }

    // Fallback: if QUICK_INTAKE template is missing from DB, use a hardcoded
    // message so the "finish it later" / quick intake flow still sends an SMS
    // with the tracking link. Without this, customers get no SMS at all.
    let effectiveTemplate = template
    if (!template && templateKey === 'QUICK_INTAKE') {
      console.warn('⚠️ QUICK_INTAKE template not found in DB — using hardcoded fallback')
      await supabase.from('job_events').insert({
        job_id: job.id,
        type: 'SYSTEM',
        message: 'QUICK_INTAKE template not found in DB — using hardcoded fallback SMS',
      } as any)
      effectiveTemplate = {
        key: 'QUICK_INTAKE',
        body: 'Hi {first_name}!\n\nYour device is now booked in with us.\n\nWe just need a few more details — please use this link to complete your check-in:\n{tracking_link}\n\nNFD Repairs',
        is_active: true,
      } as any
    }

    if (!effectiveTemplate) {
      console.error('❌ NO TEMPLATE FOUND FOR:', templateKey)
      await supabase.from('job_events').insert({
        job_id: job.id,
        type: 'ERROR',
        message: `SMS template '${templateKey}' not found - SMS not queued`,
      } as any)
    } else {
      console.log('✅ Template found:', effectiveTemplate.key)
      
      // Skip SMS and Email if requested (e.g., from batch import or old job import)
      if (skip_sms) {
        console.log('⏭️ Skipping initial notifications (skip_sms flag set)')
        await supabase.from('job_events').insert({
          job_id: job.id,
          type: 'SYSTEM',
          message: 'Initial SMS and email notifications skipped (imported job)',
        } as any)
        
        return NextResponse.json({ 
          success: true, 
          job_id: job.id,
          job_ref: job.job_ref,
          tracking_token: job.tracking_token,
          sms_skipped: true,
          email_skipped: true,
        })
      }
      
      const appUrl = getAppUrl()
      const trackingUrl = shortTrackingLink(job.short_token || job.tracking_token)
      const depositUrl = repairPaymentLink(job)
      // The onboarding_token column was never added to production, so the
      // completion/intake form reuses the tracking token. The /onboard/[token]
      // page looks up by tracking_token and redirects to /walk-in/complete/[token].
      const onboardingUrl = shortOnboardingLink(job.tracking_token)
      const completionUrl = onboardingUrl
      
      // Fetch location and hours links from admin_settings
      const { data: locationSetting } = await supabase
        .from('admin_settings')
        .select('value')
        .eq('key', 'google_maps_link')
        .single()
      
      const { data: hoursSetting } = await supabase
        .from('admin_settings')
        .select('value')
        .eq('key', 'opening_hours_link')
        .single()
      
      const locationLink = locationSetting?.value || 'https://maps.app.goo.gl/oVczouUePXkRbrKb7'
      const hoursLink = hoursSetting?.value || shortHoursLink()
      
      // Sanitise device labels so customers never see "your To be added is now booked in".
      // When device details aren't known yet (quick intake / finish later), use a generic word.
      const safeDevice = safeDeviceLabel(jobData.device_make, jobData.device_model)

      let smsBody = renderSmsTemplate(effectiveTemplate.body || '', {
        customer_name: jobData.customer_name,
        first_name: getFirstName(jobData.customer_name),
        device_make: jobData.device_make,
        device_model: safeDevice,
        device_summary: safeDevice,
        price_total: jobData.price_total.toString(),
        // QUICK_INTAKE historically uses {tracking_link}. Make that link match
        // the message promise while keeping existing database templates working.
        tracking_link: templateKey === 'QUICK_INTAKE' ? completionUrl : trackingUrl,
        completion_link: completionUrl,
        job_ref: job.job_ref,
        onboarding_link: onboardingUrl,
        location_link: locationLink,
        hours_link: hoursLink,
        google_maps_link: locationLink,
        deposit_amount: jobData.deposit_required ? (jobData.deposit_amount?.toString() || '20') : '',
        deposit_link: jobData.deposit_required ? depositUrl : '',
      })

      // DYNAMIC MESSAGING: For RECEIVED status, add email notification info if customer has email
      if ((templateKey === 'RECEIVED' || templateKey === 'RECEIVED_WITH_PARTS') && jobData.customer_email) {
        smsBody += '\n\nYou\'ll receive updates by text and email throughout the repair. Please check your junk folder if you don\'t see our emails.'
      } else if ((templateKey === 'RECEIVED' || templateKey === 'RECEIVED_WITH_PARTS') && !jobData.customer_email) {
        smsBody += '\n\nWe\'ll text you when it\'s ready for collection.'
      }

      // Email-only jobs should never create a phantom failed SMS row.
      if (landline) {
        console.log(`Job ${job.job_ref} has a landline — initial SMS skipped`)
      } else if (!jobData.customer_phone || !String(jobData.customer_phone).trim()) {
        console.log(`Job ${job.job_ref} has no customer phone — initial SMS skipped`)
        await supabase.from('job_events').insert({
          job_id: job.id,
          type: 'SYSTEM',
          message: 'Initial SMS skipped - customer provided email only',
        } as any)
      } else if (!smsBody || !smsBody.trim()) {
        console.error(`SMS body is empty for new job ${job.job_ref} - not queuing`)
        await supabase.from('job_events').insert({
          job_id: job.id,
          type: 'ERROR',
          message: 'SMS body is empty - template may be missing or malformed',
        } as any)
      } else {
        console.log('📝 Creating SMS log...')
        const { data: smsLog, error: smsLogError }: any = await supabaseRetry(() =>
          supabase.from('sms_logs').insert({
            job_id: job.id,
            template_key: templateKey,
            body_rendered: smsBody,
            status: 'PENDING',
          } as any)
          .select()
          .single()
        )

        if (smsLogError) {
          console.error('❌ SMS log insert failed:', smsLogError)
          await supabase.from('job_events').insert({
            job_id: job.id,
            type: 'ERROR',
            message: `Failed to create SMS log: ${smsLogError.message}`,
          } as any)
        } else {
          console.log('✅ SMS log created:', smsLog?.id)

          // Automatically send the SMS
          // IMPORTANT: pass sms_log_id so /api/sms/send targets THIS message.
          // Without it, the send endpoint falls back to "send oldest PENDING"
          // and ships the previous job's stuck SMS instead of this one.
          if (smsLog) {
            console.log('📤 Triggering SMS send for job:', job.job_ref, 'sms_log_id:', smsLog.id)
            await dispatchNotification(async () => {
              try {
                const sendResponse = await fetchWithTimeout(`${appUrl}/api/sms/send`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ sms_log_id: smsLog.id }),
                }, 15000)
                console.log('📤 SMS send response:', sendResponse.status, sendResponse.ok)
              } catch (error) {
                console.error('❌ Failed to trigger SMS send:', error)
                await supabase.from('job_events').insert({
                  job_id: job.id,
                  type: 'ERROR',
                  message: `Failed to trigger SMS send: ${error instanceof Error ? error.message : 'Unknown error'}`,
                } as any)
              }
            })
          } else {
            console.error('❌ No SMS log created, cannot send')
            await supabase.from('job_events').insert({
              job_id: job.id,
              type: 'ERROR',
              message: 'No SMS log created, cannot send',
            } as any)
          }
        }
      }
    }

    // Send email notification if customer has email (already handled by skip_sms check above)
    // Note: skip_sms flag now skips both SMS and email for initial notification
    if (jobData.customer_email && !skip_sms) {
      await dispatchNotification(async () => {
        try {
          const appUrl = 'https://nfd-repairs-app.vercel.app'
          await fetchWithTimeout(`${appUrl}/api/email/send`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${process.env.CRON_SECRET}`,
            },
            body: JSON.stringify({
              jobId: job.id,
              type: 'JOB_CREATED',
            }),
          }, 15000)
        } catch (error) {
          console.error('Failed to send email:', error)
        }
      })
    }

    // Return success response
    finishCheckin(job.id)
    return NextResponse.json({
      success: true,
      job_id: job.id,
      job_ref: job.job_ref,
      tracking_token: job.tracking_token,
      tracking_url: shortTrackingLink(job.short_token || job.tracking_token),
      completion_url: shortOnboardingLink(job.tracking_token),
      onboarding_token: job.tracking_token,
      status: job.status,
    })
  } catch (error) {
    console.error('Error in create job:', error)
    return NextResponse.json(
      { error: 'Internal server error', details: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

