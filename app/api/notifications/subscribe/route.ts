import { NextRequest, NextResponse } from 'next/server'
import { requireStaffUser } from '@/lib/api-auth'
// Old client endpoint is retired. Staff must use the current enrolment flow.
export async function POST(request: NextRequest) {
  const { response, user } = await requireStaffUser(request)
  if (response || !user) return response || NextResponse.json({ error: 'Sign in required' }, { status: 401 })
  return NextResponse.json({ error: 'Please enable notifications in Repair App Settings.' }, { status: 410 })
}
