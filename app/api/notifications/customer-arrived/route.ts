import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { checkRateLimit, getClientIP } from '@/lib/rate-limit'
import { sendStaffWebPush } from '@/lib/staff-web-push'

export const dynamic = 'force-dynamic'

/**
 * API endpoint for customer "I'm Here" notification
 * POST /api/notifications/customer-arrived
 *
 * SECURITY: requires the job's long tracking_token in addition to the
 * job UUID. A bare jobId is not sufficient — without the token anyone who
 * learns a job UUID could forge arrival notifications and stamp
 * customer_arrived_at. Short tokens are never accepted.
 */
export async function POST(request: NextRequest) {
  try {
    // Rate limit: arrival notifications.
    const ip = getClientIP(request)
    const rl = await checkRateLimit(ip, 'customer-arrived', 10)
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
    }

    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )

    const { jobId, token, customerLatitude, customerLongitude, distanceMeters } = await request.json()

    if (!jobId || !token || token.length < 10 || token.length > 64) {
      return NextResponse.json(
        { error: 'Job ID and tracking token required' },
        { status: 400 }
      )
    }

    // Look up job_ref server-side and verify the tracking token matches
    // this exact job — never trust a browser-supplied reference, and never
    // accept a bare jobId or short token as authorisation.
    const { data: jobRow } = await supabase
      .from('jobs')
      .select('job_ref')
      .eq('id', jobId)
      .eq('tracking_token', token)
      .maybeSingle()

    if (!jobRow) {
      return NextResponse.json(
        { error: 'Invalid token' },
        { status: 403 }
      )
    }

    const jobRef = jobRow.job_ref || 'Unknown'

    // Update job with customer arrival timestamp
    await supabase
      .from('jobs')
      .update({ customer_arrived_at: new Date().toISOString() })
      .eq('id', jobId)

    // Create notification in database
    await supabase.from('notifications').insert({
      type: 'CUSTOMER_ARRIVED',
      title: `Customer here for ${jobRef}`,
      body: `Customer is at the shop (${distanceMeters}m away) ready to collect their device.`,
      job_id: jobId,
    })

    await sendStaffWebPush(supabase as any, {
      title: 'Customer arrived', body: jobRef + ' — ready to collect.',
      type: 'CUSTOMER_ARRIVED', jobId, url: '/app/jobs/' + jobId + '?customer_arrived=true',
    })

    return NextResponse.json({ 
      success: true,
      message: 'Team notified successfully'
    })

  } catch (error) {
    console.error('Error sending customer arrival notification:', error)
    return NextResponse.json(
      { error: 'Failed to send notification' },
      { status: 500 }
    )
  }
}
