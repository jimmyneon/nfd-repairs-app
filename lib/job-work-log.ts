export const WORK_CATEGORIES = {
  note: 'Workshop note',
  diagnosis: 'Diagnosis',
  work_done: 'Work carried out',
  tests: 'Checks and testing',
  aftercare: 'Care and warranty advice',
  warranty: 'Warranty return',
} as const
export type WorkCategory = keyof typeof WORK_CATEGORIES
export type WorkEntry = {
  id: string
  category: WorkCategory
  body: string
  created_at: string
  updated_at: string
  published_at: string | null
  hasPhoto: boolean
  photoUrl?: string
}
export const WORK_FIELDS =
  'id,job_id,category,body,photo_path,created_at,updated_at,published_at'
export const workHeaders = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
}
export const validWorkId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)
export function validWorkPhoto(jobId: string, path: unknown): path is string {
  return (
    typeof path === 'string' &&
    new RegExp(`^${jobId}/[a-f0-9-]{36}\\.(jpg|png|webp)$`).test(path)
  )
}
export function workEntryInput(body: any, jobId: string) {
  if (
    !body ||
    typeof body.body !== 'string' ||
    body.body.length > 10000 ||
    !Object.hasOwn(WORK_CATEGORIES, body.category)
  )
    return null
  if (body.photoPath && !validWorkPhoto(jobId, body.photoPath)) return null
  if (!body.body.trim() && !body.photoPath) return null
  return {
    category: body.category as WorkCategory,
    body: body.body.trim(),
    photo_path: body.photoPath || null,
  }
}
export function publicWorkEntry(entry: any, endpoint: string): WorkEntry {
  return {
    id: entry.id,
    category: entry.category,
    body: entry.body,
    created_at: entry.created_at,
    updated_at: entry.updated_at,
    published_at: entry.published_at,
    hasPhoto: !!entry.photo_path,
    ...(entry.photo_path ? { photoUrl: `${endpoint}?photo=${entry.id}` } : {}),
  }
}
export function sniffWorkPhoto(bytes: Uint8Array) {
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
    return { type: 'image/jpeg', ext: 'jpg' }
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((x, i) => bytes[i] === x))
    return { type: 'image/png', ext: 'png' }
  if (
    String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
  )
    return { type: 'image/webp', ext: 'webp' }
  return null
}
