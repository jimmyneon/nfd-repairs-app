import {
  beforeAll,
  afterAll,
  beforeEach,
  describe,
  it,
  expect,
  vi,
} from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'fs'
import { NextRequest } from 'next/server'
import { sniffWorkPhoto, validWorkPhoto } from '@/lib/job-work-log'
const m = vi.hoisted(() => ({
  db: null as any,
  staff: true,
  allowed: true,
  download: vi.fn(),
  upload: vi.fn(),
}))
vi.mock('@/lib/resilience', () => ({ createServiceClient: () => m.db }))
vi.mock('@/lib/api-auth', () => ({
  requireStaffUser: async () =>
    m.staff
      ? { user: { email: 'staff@example.test' }, response: null }
      : { response: new Response('{}', { status: 401 }) },
}))
vi.mock('@/lib/rate-limit', () => ({
  getClientIP: () => 'test',
  checkRateLimit: async () => ({ allowed: m.allowed }),
}))
import {
  GET as staffGet,
  POST,
  PATCH,
} from '@/app/api/jobs/[jobId]/work-log/route'
import { GET as customerGet } from '@/app/api/tracking/[token]/work-log/route'
const job = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222',
  id = '33333333-3333-4333-8333-333333333333',
  otherId = '44444444-4444-4444-8444-444444444444'
const token = 'long-customer-token',
  path = `${job}/${id}.jpg`
let db: PGlite
function table(name: string) {
  const safe = (name: string) => {
    if (!/^[a-z_]+$/.test(name)) throw new Error('Bad column')
    return '"' + name + '"'
  }
  let fields = '*',
    where: string[] = [],
    args: any[] = [],
    single = false,
    order = '',
    operation = 'select',
    values: any = null
  const q: any = {
    select: (s: string) => {
      fields =
        s === '*'
          ? '*'
          : s
              .split(',')
              .map((x) => safe(x.trim()))
              .join(',')
      return q
    },
    eq: (key: string, value: any) => {
      args.push(value)
      where.push(`${safe(key)}=$${args.length}`)
      return q
    },
    not: (key: string, op: string, value: any) => {
      if (op !== 'is' || value !== null) throw new Error('Bad filter')
      where.push(`${safe(key)} is not null`)
      return q
    },
    order: (key: string, opts: any) => {
      order = ` order by ${safe(key)} ${opts.ascending ? 'asc' : 'desc'}`
      return q
    },
    insert: (v: any) => {
      operation = 'insert'
      values = v
      return q
    },
    update: (v: any) => {
      operation = 'update'
      values = v
      return q
    },
    maybeSingle: () => {
      single = true
      return q
    },
    then: async (resolve: any) => {
      try {
        let sql = ''
        const suffix = where.length ? ' where ' + where.join(' and ') : ''
        if (operation === 'select')
          sql = `select ${fields} from ${safe(name)}${suffix}${order}`
        if (operation === 'insert') {
          const keys = Object.keys(values),
            start = args.length
          args.push(...Object.values(values))
          sql = `insert into ${safe(name)} (${keys.map(safe).join(',')}) values (${keys.map((_, i) => '$' + (start + i + 1)).join(',')}) returning ${fields}`
        }
        if (operation === 'update') {
          const start = args.length
          args.push(...Object.values(values))
          sql = `update ${safe(name)} set ${Object.keys(values)
            .map((key, i) => safe(key) + '=$' + (start + i + 1))
            .join(',')}${suffix} returning ${fields}`
        }
        const result = await db.query(sql, args)
        return resolve({
          data: single ? result.rows[0] || null : result.rows,
          error: null,
        })
      } catch (error) {
        return resolve({ data: null, error })
      }
    },
  }
  return q
}
const req = (body?: any, query = '') =>
  new NextRequest(
    'https://example.test/api/test' + query,
    body ? { method: 'POST', body: JSON.stringify(body) } : undefined,
  )
const context = { params: { jobId: job } }
const customer = (key = token, query = '') =>
  customerGet(req(undefined, query), { params: { token: key } })
const add = () =>
  POST(
    req({
      requestId: id,
      category: 'diagnosis',
      body: 'Private board diagnosis',
      photoPath: path,
      published_at: 'today',
      author_email: 'forged',
    }),
    context,
  )
const change = (updatedAt: string, action: string, extra = {}) =>
  PATCH(req({ id, updatedAt, action, ...extra }), context)
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`create role anon;create role authenticated;create role service_role;
    create table jobs(id uuid primary key,tracking_token text,source text);create table staff_allowlist(email text);
    create table job_events(job_id uuid,type text,message text);create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text);
    alter table storage.objects enable row level security;grant usage on schema storage to anon,authenticated;
    grant all on storage.objects to anon,authenticated;
    create policy old_broad_policy on storage.objects for all to anon,authenticated using(true) with check(true);
    insert into staff_allowlist values('staff@example.test');`)
  await db.exec(
    readFileSync(
      'supabase/migrations/20261209141842_technician_work_log.sql',
      'utf8',
    ),
  )
  m.db = {
    from: table,
    storage: { from: () => ({ download: m.download, upload: m.upload }) },
  }
}, 30000)
afterAll(async () => db.close())
beforeEach(async () => {
  vi.clearAllMocks()
  m.staff = true
  m.allowed = true
  await db.exec(
    'reset role;truncate jobs,job_work_entries,job_events,storage.objects cascade',
  )
  await db.query('insert into jobs(id,tracking_token) values($1,$2),($3,$4)', [
    job,
    token,
    other,
    'other-customer-token',
  ])
  m.download.mockResolvedValue({
    data: new Blob([new Uint8Array([255, 216, 255, 0])]),
    error: null,
  })
  m.upload.mockResolvedValue({ error: null })
})
describe('private technician records and explicit customer publication', () => {
  it('keeps new entries private, ignores caller visibility and identity, and retries once', async () => {
    expect((await add()).status).toBe(201)
    expect((await add()).status).toBe(200)
    expect((await (await customer()).json()).entries).toEqual([])
    const records = await db.query('select * from job_work_entries')
    expect(records.rows).toHaveLength(1)
    expect(records.rows[0]).toMatchObject({
      author_email: 'staff@example.test',
      published_at: null,
    })
    expect(
      (await (await staffGet(req(), context)).json()).entries[0].body,
    ).toContain('Private board')
  })
  it('never publishes or exposes any postal evidence, including a previously published photo', async () => {
    await db.query("update jobs set source='hdmi_repair_uk' where id=$1", [job])
    expect((await add()).status).toBe(201)
    const entry = (await (await staffGet(req(), context)).json()).entries[0]
    expect((await change(entry.updated_at, 'publish')).status).toBe(403)
    await db.query("update job_work_entries set published_at=now() where job_id=$1", [job])
    expect((await (await customer()).json()).entries).toEqual([])
    expect((await customer(token, '?photo=' + id)).status).toBe(404)
    expect((await staffGet(req(undefined, '?photo=' + id), context)).status).toBe(200)
  })
  it('publishes only selected content and photo access, without personal or storage fields', async () => {
    await add()
    let entry = (await (await staffGet(req(), context)).json()).entries[0]
    expect((await change(entry.updated_at, 'publish')).status).toBe(200)
    const result = await customer(),
      data = await result.json()
    expect(data.entries).toHaveLength(1)
    expect(JSON.stringify(data)).not.toMatch(
      /author_email|photo_path|photoPath|staff@example|job_id/,
    )
    expect(result.headers.get('Cache-Control')).toBe('private, no-store')
    expect(
      (await customer(token, `?photo=${id}`)).headers.get('Content-Type'),
    ).toBe('image/jpeg')
    expect(
      (await customer('other-customer-token', `?photo=${id}`)).status,
    ).toBe(404)
    entry = (await (await staffGet(req(), context)).json()).entries[0]
    await change(entry.updated_at, 'revoke')
    m.download.mockClear()
    expect((await customer(token, `?photo=${id}`)).status).toBe(404)
    expect(m.download).not.toHaveBeenCalled()
  })
  it('editing a published entry makes it private and rejects stale edits', async () => {
    await add()
    let entry = (await (await staffGet(req(), context)).json()).entries[0]
    await change(entry.updated_at, 'publish')
    entry = (await (await staffGet(req(), context)).json()).entries[0]
    expect(
      (
        await change('2000-01-01T00:00:00Z', 'save', {
          category: 'tests',
          body: 'Unsafe stale overwrite',
        })
      ).status,
    ).toBe(409)
    expect(
      (
        await change(entry.updated_at, 'save', {
          category: 'tests',
          body: 'New test results',
        })
      ).status,
    ).toBe(200)
    expect((await (await customer()).json()).entries).toEqual([])
    expect(
      (await (await staffGet(req(), context)).json()).entries[0].body,
    ).toBe('New test results')
  })
  it('does not read private photos, accept cross-job photo paths, or trust short tokens', async () => {
    await add()
    expect((await customer(token, `?photo=${id}`)).status).toBe(404)
    expect(m.download).not.toHaveBeenCalled()
    expect(
      (
        await POST(
          req({
            requestId: otherId,
            category: 'note',
            body: 'Cross-job',
            photoPath: `${other}/${id}.jpg`,
          }),
          context,
        )
      ).status,
    ).toBe(400)
    expect(validWorkPhoto(job, `${job}/../../other.jpg`)).toBe(false)
    expect((await customer('short')).status).toBe(400)
    m.staff = false
    expect((await staffGet(req(), context)).status).toBe(401)
    m.staff = true
    await db.exec('delete from staff_allowlist')
    expect((await staffGet(req(), context)).status).toBe(403)
    await db.exec("insert into staff_allowlist values('staff@example.test')")
  })
  it('accepts an actual image signature and rejects active-content uploads', async () => {
    expect(
      sniffWorkPhoto(new TextEncoder().encode('<svg onload=alert(1)>')),
    ).toBeNull()
    const form = new FormData()
    form.set('photo', new Blob(['<svg/>'], { type: 'image/jpeg' }), 'fake.jpg')
    expect(
      (
        await POST(
          new NextRequest('https://example.test/api/test', {
            method: 'POST',
            body: form,
          }),
          context,
        )
      ).status,
    ).toBe(400)
    expect(m.upload).not.toHaveBeenCalled()
    const image = new FormData()
    image.set(
      'photo',
      new Blob([new Uint8Array([255, 216, 255, 0])], { type: 'image/jpeg' }),
      'photo.jpg',
    )
    expect(
      (
        await POST(
          new NextRequest('https://example.test/api/test', {
            method: 'POST',
            body: image,
          }),
          context,
        )
      ).status,
    ).toBe(201)
    expect(m.upload.mock.calls[0][0]).toMatch(new RegExp('^' + job + '/'))
  })
  it('denies direct notes and photos even when an older storage policy allows all objects', async () => {
    await db.query(
      'insert into storage.objects(bucket_id,name) values($1,$2),($3,$4)',
      ['job-work-photos', 'private.jpg', 'other-bucket', 'allowed.jpg'],
    )
    await db.exec('set role authenticated')
    expect((await db.query('select * from storage.objects')).rows).toHaveLength(
      1,
    )
    await expect(
      db.query('select * from public.job_work_entries'),
    ).rejects.toThrow(/permission denied/)
    await expect(
      db.query(
        "insert into storage.objects(bucket_id,name) values('job-work-photos','blocked.jpg')",
      ),
    ).rejects.toThrow(/row-level security/)
    await db.exec('reset role')
    expect(
      (
        await db.query(
          "select public from storage.buckets where id='job-work-photos'",
        )
      ).rows[0],
    ).toEqual({ public: false })
  })
})
