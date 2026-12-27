import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { requireStaffUser } from '@/lib/api-auth'
import { reportRange, readAllPages } from '@/lib/quote-analytics'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const { user, response } = await requireStaffUser(request)
  if (response) return response
  try {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL
    if (!key || !url || !user?.email) return NextResponse.json({ error: 'Report unavailable' }, { status: 503 })
    const db = createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}})
    // Fail closed even if STAFF_EMAILS is not configured.
    const {data: staff,error: staffError} = await db.from('staff_allowlist').select('email').eq('email',user.email.toLowerCase()).maybeSingle()
    if(staffError || !staff) return NextResponse.json({error:'Staff access required'},{status:403})
    const days=Number(request.nextUrl.searchParams.get('days')||7)
    if(![1,7,30,90].includes(days))return NextResponse.json({error:'Choose 1, 7, 30 or 90 days'},{status:400})
    const range=reportRange(new URLSearchParams({days:String(days)}))
    const rows=await readAllPages<Record<string,string|number>>((from,to)=>db.from('repair_site_analytics_daily').select('*').gte('day',range.start).lte('day',range.end).order('day').order('site').order('landing_page').order('source').order('device').range(from,to))
    const bookings=await db.from('hdmi_bookings').select('id',{count:'exact',head:true}).eq('test_booking',false).gt('paid_pence',0).gte('created_at',range.startISO).lt('created_at',range.endISO)
    if(bookings.error)throw bookings.error
    return NextResponse.json({rows,range:{start:range.start,end:range.end},allHdmiPaidBookings:bookings.count||0},{headers:{'Cache-Control':'private, no-store'}})
  } catch {
    return NextResponse.json({error:'Unable to load postal analytics'},{status:500})
  }
}
