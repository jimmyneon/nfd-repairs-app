import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { checkRateLimit, getClientIP } from '@/lib/rate-limit'
import {
  invoiceHeaders,
  invoiceResponse,
  jobInvoice,
  loadInvoice,
} from '@/lib/invoice-service'
export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'
export async function GET(
  request: NextRequest,
  { params }: { params: { token: string } },
) {
  try {
    if (
      !(await checkRateLimit(getClientIP(request), 'invoice:tracking', 20))
        .allowed
    )
      return NextResponse.json(
        { error: 'Please try again shortly.' },
        { status: 429, headers: invoiceHeaders },
      )
    if (!params.token || params.token.length < 10 || params.token.length > 64)
      return NextResponse.json(
        { error: 'Invalid tracking link.' },
        { status: 404, headers: invoiceHeaders },
      )
    const db = createServiceClient({ noStore: true }),
      { data: job, error } = await db
        .from('jobs')
        .select('id')
        .eq('tracking_token', params.token)
        .maybeSingle()
    if (error) throw error
    if (!job)
      return NextResponse.json(
        { error: 'Tracking link not found.' },
        { status: 404, headers: invoiceHeaders },
      )
    // Prefer the invoice already issued for this job — a straight table read.
    // The job_invoice RPC only runs to CREATE one when none exists yet.
    const { data: existing } = await db
      .from('billing_invoices')
      .select('id')
      .eq('job_id', job.id)
      .neq('status', 'draft')
      .limit(1)
      .maybeSingle()
    const invoice = existing
      ? await loadInvoice(db, existing.id)
      : await jobInvoice(db, job.id)
    if (!invoice || invoice.status === 'draft')
      return NextResponse.json({ invoice: null }, { headers: invoiceHeaders })
    return await invoiceResponse(request, invoice)
  } catch {
    return NextResponse.json(
      { error: 'Invoice unavailable. Please try again.' },
      { status: 503, headers: invoiceHeaders },
    )
  }
}
