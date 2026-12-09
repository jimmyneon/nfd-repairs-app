import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { buildTrackingActivity, describeTrackingVisitor } from '@/lib/tracking-activity'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), client: vi.fn(), insert: vi.fn(), tables: {} as Record<string, any[]>,
  errorTable: '', allowed: true, queries: [] as { table: string; filters: [string, string, any][] }[],
}))
vi.mock('@/lib/api-auth', () => ({ requireStaffUser: mocks.auth }))
vi.mock('@/lib/resilience', () => ({ createServiceClient: mocks.client, supabaseRetry: (fn: any) => fn() }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: mocks.allowed }), getClientIP: () => '192.0.2.1',
}))
import { GET as activity } from '@/app/api/jobs/[jobId]/tracking-activity/route'
import { GET as tracking } from '@/app/api/tracking/[token]/route'
import { POST as visit } from '@/app/api/tracking/view/route'

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-09T12:00:00Z'))
  mocks.auth.mockResolvedValue({ response: null })
  mocks.insert.mockResolvedValue({ error: null })
  mocks.allowed = true
  mocks.errorTable = ''
  mocks.queries = []
  mocks.tables = {
    jobs: [{ id: 'job-a', status: 'IN_REPAIR', created_at: '2026-12-01T10:00:00Z',
      status_changed_at: '2026-12-09T10:00:00Z', tracking_token: 'long-tracking-token', tracking_link_expires_at: null }],
    tracking_page_views: [
      { id: 'v1', job_id: 'job-a', viewed_at: '2026-12-09T11:00:00Z', user_agent: 'iPhone Safari/600', ip_hash: 'private-hash' },
      { id: 'v2', job_id: 'job-a', viewed_at: '2026-12-09T09:00:00Z', user_agent: null },
      { id: 'v3', job_id: 'job-a', viewed_at: '2026-12-01T09:00:00Z' },
      { id: 'other', job_id: 'job-b', viewed_at: '2026-12-09T11:50:00Z', user_agent: 'Other job visitor' },
    ],
    job_events: [
      { id: 's1', job_id: 'job-a', type: 'STATUS_CHANGE', created_at: '2026-12-09T10:00:00Z', message: 'Status changed to In Repair' },
      { id: 'n1', job_id: 'job-a', type: 'NOTE', created_at: '2026-12-09T11:30:00Z', message: 'Unrelated note' },
    ],
    admin_settings: [],
  }
  mocks.client.mockImplementation(() => ({ from: (table: string) => {
    let columns = '*', options: any = {}, sortColumn = '', ascending = true, max = Infinity
    const filters: [string, string, any][] = []
    mocks.queries.push({ table, filters })
    const result = () => {
      let rows = (mocks.tables[table] || []).filter(row => filters.every(([kind, col, value]) =>
        kind === 'eq' ? row[col] === value : row[col] >= value))
      const count = rows.length
      if (sortColumn) rows = [...rows].sort((a, b) => String(a[sortColumn]).localeCompare(String(b[sortColumn])) * (ascending ? 1 : -1))
      rows = rows.slice(0, max).map(row => columns === '*' ? row : Object.fromEntries(columns.split(',').map(col => [col.trim(), row[col.trim()]])))
      return { data: options.head ? null : rows, count, error: mocks.errorTable === table ? { message: 'Database unavailable' } : null }
    }
    const q: any = {
      select: (cols: string, opts?: any) => { columns = cols; options = opts || {}; return q },
      eq: (col: string, value: any) => { filters.push(['eq', col, value]); return q },
      gte: (col: string, value: any) => { filters.push(['gte', col, value]); return q },
      order: (col: string, opts: any) => { sortColumn = col; ascending = opts.ascending; return q },
      limit: (value: number) => { max = value; return q },
      maybeSingle: async () => { const r = result(); return { ...r, data: r.data?.[0] || null } },
      single: async () => { const r = result(); return { ...r, data: r.data?.[0] || null } },
      insert: (row: any) => mocks.insert(table, row),
      then: (resolve: any) => Promise.resolve(result()).then(resolve),
    }
    return q
  } }))
})
afterEach(() => vi.useRealTimers())

const staffRequest = () => new NextRequest('https://example.test/api/jobs/job-a/tracking-activity')
const getActivity = () => activity(staffRequest(), { params: { jobId: 'job-a' } })
const postVisit = (body: any) => visit(new NextRequest('https://example.test/api/tracking/view', {
  method: 'POST', body: JSON.stringify(body), headers: { 'user-agent': 'iPhone Safari/600' },
}))

describe('staff tracking activity', () => {
  it.each([401, 403])('blocks access with %s before reading any job', async status => {
    mocks.auth.mockResolvedValue({ response: NextResponse.json({}, { status }) })
    expect((await getActivity()).status).toBe(status)
    expect(mocks.client).not.toHaveBeenCalled()
  })
  it('merges status updates and visits, keeps job boundaries and counts all history', async () => {
    const response = await getActivity()
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    const data = await response.json()
    expect(data).toMatchObject({ totalVisits: 3, visitsLast24h: 2, viewsSinceUpdate: 1, lastVisitAt: '2026-12-09T11:00:00Z' })
    expect(data.entries.map((e: any) => e.kind)).toEqual(['visit', 'update', 'visit', 'visit'])
    expect(JSON.stringify(data)).not.toMatch(/private-hash|ip_hash|user_agent|Other job visitor|Unrelated note/)
    expect(data.entries[0].detail).toBe('Phone · iOS · Safari')
    expect(mocks.insert).not.toHaveBeenCalled()
    await getActivity()
    expect(mocks.insert).not.toHaveBeenCalled()
  })
  it('returns an empty visit state for a new job', async () => {
    mocks.tables.tracking_page_views = []
    mocks.tables.job_events = []
    const data = await (await getActivity()).json()
    expect(data).toMatchObject({ totalVisits: 0, viewsSinceUpdate: 0, lastVisitAt: null })
    expect(data.entries).toHaveLength(1)
    expect(data.entries[0].kind).toBe('update')
  })
  it('does not limit summary counts to the latest 100 rows', async () => {
    mocks.tables.tracking_page_views = Array.from({ length: 125 }, (_, i) => ({ id: `v${i}`, job_id: 'job-a', viewed_at: '2026-12-09T11:00:00Z' }))
    const data = await (await getActivity()).json()
    expect(data.totalVisits).toBe(125)
    expect(data.viewsSinceUpdate).toBe(125)
    expect(data.entries.filter((e: any) => e.kind === 'visit')).toHaveLength(100)
  })
  it('returns 404 for a missing job and 500 instead of misleading zeroes on a read failure', async () => {
    mocks.errorTable = 'tracking_page_views'
    expect((await getActivity()).status).toBe(500)
    mocks.errorTable = ''
    mocks.tables.jobs = []
    expect((await getActivity()).status).toBe(404)
  })
})

describe('customer visit recording', () => {
  it('polling public data never inserts a visit or exposes visitor details', async () => {
    for (let i = 0; i < 3; i++) {
      const response = await tracking(new NextRequest('https://example.test/api/tracking/long-tracking-token'), { params: { token: 'long-tracking-token' } })
      expect(response.status).toBe(200)
      expect(JSON.stringify(await response.json())).not.toMatch(/private-hash|ip_hash|user_agent/)
    }
    expect(mocks.insert).not.toHaveBeenCalled()
  })
  it.each([{ jobId: 'job-a' }, { trackingToken: 'short' }, {}, { trackingToken: 123 }])('requires a valid long token: %j', async body => {
    expect((await postVisit(body)).status).toBe(400)
    expect(mocks.insert).not.toHaveBeenCalled()
  })
  it('uses the token job and stores a hashed IP, ignoring a supplied different job ID', async () => {
    expect((await postVisit({ trackingToken: 'long-tracking-token', jobId: 'job-b' })).status).toBe(200)
    expect(mocks.insert).toHaveBeenCalledTimes(1)
    expect(mocks.insert).toHaveBeenCalledWith('tracking_page_views', expect.objectContaining({
      job_id: 'job-a', user_agent: 'iPhone Safari/600', ip_hash: expect.stringMatching(/^[a-f0-9]{16}$/),
    }))
    expect(JSON.stringify(mocks.insert.mock.calls)).not.toContain('192.0.2.1')
  })
  it('rejects missing and expired jobs without writing activity', async () => {
    expect((await postVisit({ trackingToken: 'does-not-exist' })).status).toBe(404)
    mocks.tables.jobs[0].tracking_link_expires_at = '2026-12-08T12:00:00Z'
    mocks.tables.jobs[0].status = 'COLLECTED'
    expect((await postVisit({ trackingToken: 'long-tracking-token' })).status).toBe(410)
    expect(mocks.insert).not.toHaveBeenCalled()
  })
  it('serves and records an active repair even if a previous visit left an expired timestamp', async () => {
    mocks.tables.jobs[0].tracking_link_expires_at = '2026-12-08T12:00:00Z'
    expect((await tracking(new NextRequest('https://example.test/api/tracking/long-tracking-token'), { params: { token: 'long-tracking-token' } })).status).toBe(200)
    expect((await postVisit({ trackingToken: 'long-tracking-token' })).status).toBe(200)
    expect(mocks.insert).toHaveBeenCalledTimes(1)
  })
  it.each(['COLLECTED', 'COMPLETED', 'CANCELLED'])('still expires %s records normally', async status => {
    mocks.tables.jobs[0].status = status
    mocks.tables.jobs[0].tracking_link_expires_at = '2026-12-08T12:00:00Z'
    expect((await tracking(new NextRequest('https://example.test/api/tracking/long-tracking-token'), { params: { token: 'long-tracking-token' } })).status).toBe(410)
    expect(mocks.insert).not.toHaveBeenCalled()
  })
  it('does not report success when the insert fails', async () => {
    mocks.insert.mockResolvedValue({ error: { message: 'Insert failed' } })
    expect((await postVisit({ trackingToken: 'long-tracking-token' })).status).toBe(500)
  })
  it('respects rate limits', async () => {
    mocks.allowed = false
    expect((await postVisit({ trackingToken: 'long-tracking-token' })).status).toBe(429)
    expect(mocks.client).not.toHaveBeenCalled()
  })
})

describe('visitor descriptions and timeline', () => {
  it.each([
    ['Mozilla/5.0 (iPad; CPU OS 16_0) Version/16.0 Mobile Safari/604.1', 'Tablet · iOS · Safari'],
    ['Mozilla/5.0 (Linux; Android 13) Chrome/120.0 Mobile Safari/537.36 SamsungBrowser/23.0', 'Phone · Android · Samsung Internet'],
    ['Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36 Edg/120.0', 'Computer · Windows · Edge'],
    ['Mozilla/5.0 (iPhone) AppleWebKit/605.1 FxiOS/120 Mobile Safari/605.1', 'Phone · iOS · Firefox'],
    ['facebookexternalhit/1.1', 'Likely automated link preview or crawler'],
    [null, 'Device details unavailable'],
  ])('describes %s', (ua, expected) => expect(describeTrackingVisitor(ua)).toBe(expected))
  it('does not duplicate a status entry when timestamps differ by milliseconds', () => {
    expect(buildTrackingActivity([], [{ id: 's', created_at: '2026-12-09T10:00:00.105Z', message: 'Status changed' }], '2026-12-09T10:00:00.100Z', 'In repair')).toHaveLength(1)
  })
})
