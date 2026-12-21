import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { checkRateLimit, getClientIP } from '@/lib/rate-limit'
import { invoiceHeaders } from '@/lib/invoice-service'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// Short invoice link: nfdr.uk/i/<code> where the code is a prefix of the
// invoice's public_token. Same pattern as /t/ for tracking — the short code
// resolves server-side to the full capability token and redirects to the
// public invoice page. 12+ hex chars keeps the code unguessable.
export async function GET(
  request: NextRequest,
  { params }: { params: { code: string } },
) {
  try {
    if (!(await checkRateLimit(getClientIP(request), 'invoice:short', 30)).allowed)
      return NextResponse.json(
        { error: 'Please try again shortly.' },
        { status: 429, headers: invoiceHeaders },
      )
    const code = params.code.toLowerCase()
    if (!/^[a-f0-9]{12,64}$/.test(code))
      return NextResponse.json(
        { error: 'Invalid invoice link.' },
        { status: 404, headers: invoiceHeaders },
      )
    const supabase = createServiceClient({ noStore: true })
    const { data, error } = await supabase
      .from('billing_invoices')
      .select('public_token')
      .ilike('public_token', `${code}%`)
      .neq('status', 'draft')
      .limit(2)
    if (error) throw error
    // A prefix must resolve to exactly one invoice — if a code is ambiguous,
    // require a longer one.
    if (!data || data.length !== 1)
      return NextResponse.json(
        { error: 'Invoice not found.' },
        { status: 404, headers: invoiceHeaders },
      )
    const target = new URL(
      `/api/invoices/public/${data[0].public_token}`,
      request.url,
    )
    target.searchParams.set('format', 'html')
    // A new navigation URL prevents previously opened invoice documents from being restored.
    target.searchParams.set('fresh', Date.now().toString())
    return NextResponse.redirect(target, { headers: invoiceHeaders })
  } catch {
    return NextResponse.json(
      { error: 'Invoice unavailable. Please try again.' },
      { status: 503, headers: invoiceHeaders },
    )
  }
}
