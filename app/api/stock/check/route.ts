import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/resilience'
import { requireStaffUser } from '@/lib/api-auth'
import { logStockScan } from '@/lib/stock'

export const dynamic = 'force-dynamic'

/**
 * POST /api/stock/check — record that a full stock check was completed.
 * The count corrections themselves go through the normal scan queue; this
 * just stamps the audit log so the page can show "last checked".
 */
export async function POST(request: NextRequest) {
  const { response: authResponse } = await requireStaffUser(request)
  if (authResponse) return authResponse

  try {
    const supabase = createServiceClient()
    await logStockScan(supabase, { delta: 0, action: 'check' })
    return NextResponse.json({ checked_at: new Date().toISOString() })
  } catch (error: any) {
    console.error('[stock] check log failed:', error)
    return NextResponse.json({ error: 'Could not record stock check' }, { status: 500 })
  }
}
