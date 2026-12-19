import { NextRequest, NextResponse } from 'next/server'
import { requireStaffUser } from '@/lib/api-auth'
import { createServiceClient } from '@/lib/resilience'
import { planJobStockEdit } from '@/lib/job-stock-edit'

export async function PATCH(request: NextRequest, { params }: { params: { jobId: string } }) {
  const { response } = await requireStaffUser(request)
  if (response) return response
  const body = await request.json().catch(() => null)
  const fields = ['device_type','device_make','device_model','issue','description'] as const
  if (!body || fields.some(k => typeof body[k] !== 'string') ||
      typeof body.expected_updated_at !== 'string' ||
      (body.price_total !== null && (typeof body.price_total !== 'number' || !Number.isFinite(body.price_total)))) {
    return NextResponse.json({ error: 'Invalid job details' }, { status: 400 })
  }
  const patch = { device_type: body.device_type, device_make: body.device_make,
    device_model: body.device_model, issue: body.issue, description: body.description, price_total: body.price_total }
  try {
    const db = createServiceClient()
    const { data: job, error: jobError } = await db.from('jobs').select('*').eq('id', params.jobId).single()
    if (jobError || !job) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
    if (job.updated_at !== body.expected_updated_at)
      return NextResponse.json({ error: 'Job changed since it was opened. Refresh and try again.' }, { status: 409 })
    const [stock, ledger] = await Promise.all([
      db.from('stock_items').select('id,name,category,device_make,device_model,quantity'),
      db.from('job_events').select('id,metadata').eq('job_id', job.id).eq('type','SYSTEM')
        .in('metadata->>stock_action', ['use','return']).order('created_at', { ascending: true }).order('id', { ascending: true }),
    ])
    if (stock.error || ledger.error) throw stock.error || ledger.error
    let option = null
    if (job.quote_request_id) {
      const quote = await db.from('enquiries').select('part_option,screen_option').eq('id',job.quote_request_id).maybeSingle()
      if (quote.error) throw quote.error
      option = quote.data?.part_option || quote.data?.screen_option || null
    }
    const entries = ledger.data || []
    const plan = planJobStockEdit(job, { ...job, ...patch }, stock.data || [], entries, option)
    const { data, error } = await db.rpc('edit_job_with_stock', {
      p_job_id: job.id, p_expected_updated_at: job.updated_at, p_patch: patch,
      p_ledger_ids: entries.map(e => String(e.id)).sort(), p_return: plan.returns, p_use: plan.uses,
      p_phase: plan.phase, p_clear_hold: plan.clearHold, p_warning: plan.warnings.join(' '),
    })
    if (error) {
      console.error('Atomic job edit failed', error)
      return NextResponse.json({ error: error.message }, { status: 409 })
    }
    return NextResponse.json(data)
  } catch (error) {
    console.error('Job edit failed', error)
    return NextResponse.json({ error: 'Could not save job and stock changes. Please try again.' }, { status: 500 })
  }
}
