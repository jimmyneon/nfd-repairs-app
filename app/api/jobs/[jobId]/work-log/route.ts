import { isPostalRepair } from '@/lib/postal-repair'
import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { workStaff, workPhotoResponse } from '@/lib/work-log-server'
import {
  WORK_FIELDS,
  publicWorkEntry,
  validWorkId,
  workEntryInput,
  sniffWorkPhoto,
  workHeaders,
} from '@/lib/job-work-log'
export const dynamic = 'force-dynamic'
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: workHeaders })
async function access(request: NextRequest, jobId: string) {
  const auth = await workStaff(request)
  if (auth.response) return auth
  if (!validWorkId(jobId))
    return { response: reply({ error: 'Invalid job' }, 400) }
  const { data, error } = await auth
    .db!.from('jobs')
    .select('id,source')
    .eq('id', jobId)
    .maybeSingle()
  if (error) throw error
  if (!data) return { response: reply({ error: 'Job not found' }, 404) }
  return { ...auth, postal: isPostalRepair(data) }
}
export async function GET(
  request: NextRequest,
  { params }: { params: { jobId: string } },
) {
  try {
    const auth = await access(request, params.jobId)
    if (auth.response) return auth.response
    const photo = request.nextUrl.searchParams.get('photo')
    let query = auth
      .db!.from('job_work_entries')
      .select(WORK_FIELDS)
      .eq('job_id', params.jobId)
    if (photo) {
      if (!validWorkId(photo)) return reply({ error: 'Invalid photo' }, 400)
      const { data, error } = await query.eq('id', photo).maybeSingle()
      if (error) throw error
      return data?.photo_path
        ? workPhotoResponse(auth.db, params.jobId, data.photo_path)
        : reply({ error: 'Photo not found' }, 404)
    }
    const { data, error } = await query.order('created_at', {
      ascending: false,
    })
    if (error) throw error
    return reply({
      entries: (data || []).map((row) => ({
        ...publicWorkEntry(row, `/api/jobs/${params.jobId}/work-log`),
        photoPath: row.photo_path,
      })),
    })
  } catch {
    return reply(
      { error: 'Workshop records could not be loaded. Please try again.' },
      503,
    )
  }
}
export async function POST(
  request: NextRequest,
  { params }: { params: { jobId: string } },
) {
  try {
    const auth = await access(request, params.jobId)
    if (auth.response) return auth.response
    if (
      request.headers.get('content-type')?.startsWith('multipart/form-data')
    ) {
      const form = await request.formData(),
        file = form.get('photo')
      if (
        !file ||
        typeof file === 'string' ||
        file.size > 3145728 ||
        file.size === 0
      )
        return reply({ error: 'Choose a photo smaller than 3 MB.' }, 400)
      const bytes = new Uint8Array(await file.arrayBuffer()),
        image = sniffWorkPhoto(bytes)
      if (!image)
        return reply({ error: 'Please use a JPEG, PNG or WebP photo.' }, 400)
      const uploadId = form.get('uploadId')
      if (uploadId !== null && !validWorkId(uploadId)) return reply({error:'Invalid upload ID'},400)
      const path = `${params.jobId}/${uploadId || crypto.randomUUID()}.${image.ext}`
      const { error } = await auth
        .db!.storage.from('job-work-photos')
        .upload(path, bytes, { contentType: image.type, upsert: false })
      if (error) {
        // A previous upload may have succeeded before the connection was interrupted.
        // Keep the original object immutable; a stable queue ID makes retries idempotent.
        const status = String((error as {statusCode?: string | number}).statusCode || '')
        if (!uploadId || !(status === '409' || /already exists|duplicate/i.test(error.message))) throw error
      }
      return reply({ photoPath: path }, 201)
    }
    const body = await request.json(),
      entry = workEntryInput(body, params.jobId)
    if (!entry || !validWorkId(body.requestId))
      return reply({ error: 'Add a note or photo and choose a category.' }, 400)
    const { data: existing, error: readError } = await auth
      .db!.from('job_work_entries')
      .select('id')
      .eq('job_id', params.jobId)
      .eq('id', body.requestId)
      .maybeSingle()
    if (readError) throw readError
    if (existing) return reply({ success: true })
    const { error } = await auth
      .db!.from('job_work_entries')
      .insert({
        ...entry,
        id: body.requestId,
        job_id: params.jobId,
        author_email: auth.user!.email!,
        published_at: null,
      })
    if (error?.code === '23505')
      return reply(
        { error: 'This entry already exists. Refresh the workshop log.' },
        409,
      )
    if (error) throw error
    await auth
      .db!.from('job_events')
      .insert({
        job_id: params.jobId,
        type: 'NOTE',
        message: 'Private technician entry saved',
      })
    return reply({ success: true }, 201)
  } catch {
    return reply(
      { error: 'The workshop entry could not be saved. Please try again.' },
      503,
    )
  }
}
export async function PATCH(
  request: NextRequest,
  { params }: { params: { jobId: string } },
) {
  try {
    const auth = await access(request, params.jobId)
    if (auth.response) return auth.response
    const body = await request.json()
    if (
      !validWorkId(body.id) ||
      !['save', 'publish', 'revoke'].includes(body.action) ||
      typeof body.updatedAt !== 'string'
    )
      return reply({ error: 'Invalid workshop change' }, 400)
    const { data: entry, error } = await auth
      .db!.from('job_work_entries')
      .select(WORK_FIELDS)
      .eq('job_id', params.jobId)
      .eq('id', body.id)
      .maybeSingle()
    if (error) throw error
    if (!entry) return reply({ error: 'Entry not found' }, 404)
    if (auth.postal && body.action === 'publish' && (entry.category !== 'tests' || !entry.photo_path)) return reply({ error: 'Only a selected functionality-test photo can be shared on postal tracking.' }, 403)
    if (auth.postal && body.action === 'publish') {
      const selected = await auth.db!.rpc('postal_select_test_photo', {
        p_job_id: params.jobId, p_entry_id: entry.id, p_updated_at: body.updatedAt,
      })
      if (selected.error) throw selected.error
      if (!selected.data) return reply({error:'Photo changed or upload is missing. Refresh and try again.'},409)
      await auth.db!.from('job_events').insert({job_id:params.jobId,type:'NOTE',message:'Selected one functionality-test photo for customer tracking'})
      return reply({success:true})
    }
    const now = new Date().toISOString()
    let changes: Record<string, unknown> = {
      updated_at: now,
      published_at: body.action === 'publish' ? now : null,
    }
    if (body.action === 'save') {
      const value = workEntryInput(body, params.jobId)
      if (!value)
        return reply(
          { error: 'Add a note or photo and choose a category.' },
          400,
        )
      changes = { ...changes, ...value }
    }
    const result = await auth
      .db!.from('job_work_entries')
      .update(changes)
      .eq('job_id', params.jobId)
      .eq('id', body.id)
      .eq('updated_at', body.updatedAt)
      .select('id')
      .maybeSingle()
    if (result.error) throw result.error
    if (!result.data)
      return reply(
        {
          error:
            'This entry changed elsewhere. Refresh the log before editing.',
        },
        409,
      )
    await auth
      .db!.from('job_events')
      .insert({
        job_id: params.jobId,
        type: 'NOTE',
        message:
          body.action === 'publish'
            ? 'Technician entry shared on customer tracking'
            : body.action === 'revoke'
              ? 'Technician entry removed from customer tracking'
              : 'Technician entry edited and kept private',
      })
    return reply({ success: true })
  } catch {
    return reply(
      { error: 'The workshop change could not be saved. Please try again.' },
      503,
    )
  }
}
