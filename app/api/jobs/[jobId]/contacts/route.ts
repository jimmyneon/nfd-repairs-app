import { NextRequest, NextResponse } from 'next/server'
import { requireStaffUser } from '@/lib/api-auth'
import { createServiceClient } from '@/lib/resilience'
export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
export async function GET(request: NextRequest, { params }: { params: { jobId: string } }) {
  const { response } = await requireStaffUser(request)
  if (response) return response
  const { data, error } = await createServiceClient().from('job_authorised_contacts').select('id, name, phone, consent_at, consent_version, receive_updates').eq('job_id', params.jobId).is('revoked_at', null).order('consent_at', { ascending: false })
  if (error) return NextResponse.json({ error: 'Could not load authorised contacts' }, { status: 503, headers })
  return NextResponse.json({ contacts: data || [] }, { headers })
}
export async function DELETE(request: NextRequest, { params }: { params: { jobId: string } }) {
  const { response } = await requireStaffUser(request)
  if (response) return response
  const body = await request.json().catch(() => null)
  if (typeof body?.id !== 'string' || !/^[a-f\d-]{36}$/i.test(body.id)) return NextResponse.json({ error: 'Invalid contact' }, { status: 400, headers })
  const { error } = await createServiceClient().from('job_authorised_contacts').update({ revoked_at: new Date().toISOString(), receive_updates: false }).eq('job_id', params.jobId).eq('id', body.id)
  if (error) return NextResponse.json({ error: 'Could not remove permission' }, { status: 503, headers })
  return NextResponse.json({ success: true }, { headers })
}
