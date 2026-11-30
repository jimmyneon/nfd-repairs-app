import { NextRequest, NextResponse } from 'next/server'
import { requireStaffUser } from '@/lib/api-auth'
import { createServiceClient } from '@/lib/resilience'
import { isAlertDismissalId } from '@/lib/repair-list-alerts'

export const dynamic = 'force-dynamic'
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })

export async function GET(request: NextRequest) {
  const { user, response } = await requireStaffUser(request)
  if (response) return response
  try {
    const db = createServiceClient()
    const ids: string[] = []
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await db.from('staff_alert_dismissals').select('alert_id').eq('user_id', user!.id).order('alert_id').range(offset, offset + 499)
      if (error) throw error
      ids.push(...(data || []).map(row => row.alert_id))
      if (!data || data.length < 500) break
    }
    return reply({ ids })
  } catch { return reply({ error: 'Could not load dismissed updates.' }, 500) }
}

async function change(request: NextRequest, restore: boolean) {
  const { user, response } = await requireStaffUser(request)
  if (response) return response
  let ids: string[]
  try {
    const raw = await request.text()
    if (raw.length > 120000) return reply({ error: 'Too many updates.' }, 400)
    const body = JSON.parse(raw)
    if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > 100 || !body.ids.every(isAlertDismissalId)) return reply({ error: 'Invalid update selection.' }, 400)
    ids = [...new Set<string>(body.ids)]
  } catch { return reply({ error: 'Invalid update selection.' }, 400) }
  try {
    const db = createServiceClient()
    const { error } = restore
      ? await db.from('staff_alert_dismissals').delete().eq('user_id', user!.id).in('alert_id', ids)
      : await db.from('staff_alert_dismissals').upsert(ids.map(alert_id => ({ user_id: user!.id, alert_id })), { onConflict: 'user_id,alert_id', ignoreDuplicates: true })
    if (error) throw error
    return reply({ ids })
  } catch { return reply({ error: restore ? 'Could not restore updates.' : 'Could not dismiss updates.' }, 500) }
}
export const POST = (request: NextRequest) => change(request, false)
export const DELETE = (request: NextRequest) => change(request, true)
