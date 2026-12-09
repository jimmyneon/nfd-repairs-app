import { NextRequest, NextResponse } from 'next/server'
import { requireStaffUser } from './api-auth'
import { createServiceClient } from './resilience'
import { validWorkPhoto, sniffWorkPhoto, workHeaders } from './job-work-log'
export async function workStaff(request: NextRequest) {
  const auth = await requireStaffUser(request)
  if (auth.response) return { response: auth.response }
  const db = createServiceClient()
  const { data, error } = await db
    .from('staff_allowlist')
    .select('email')
    .eq('email', auth.user!.email?.toLowerCase() || '')
    .maybeSingle()
  if (error || !data)
    return {
      response: NextResponse.json(
        { error: 'Staff access required' },
        { status: 403, headers: workHeaders },
      ),
    }
  return { db, user: auth.user! }
}
export async function workPhotoResponse(db: any, jobId: string, path: string) {
  if (!validWorkPhoto(jobId, path))
    return NextResponse.json(
      { error: 'Photo not found' },
      { status: 404, headers: workHeaders },
    )
  const { data, error } = await db.storage
    .from('job-work-photos')
    .download(path)
  if (error || !data)
    return NextResponse.json(
      { error: 'Photo unavailable' },
      { status: 404, headers: workHeaders },
    )
  const bytes = new Uint8Array(await data.arrayBuffer()),
    image = sniffWorkPhoto(bytes)
  if (!image)
    return NextResponse.json(
      { error: 'Photo unavailable' },
      { status: 404, headers: workHeaders },
    )
  return new NextResponse(bytes, {
    headers: {
      ...workHeaders,
      'Content-Type': image.type,
      'Content-Disposition': `inline; filename="repair-photo.${image.ext}"`,
    },
  })
}
