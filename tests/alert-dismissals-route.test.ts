import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { alertDismissalId } from '@/lib/repair-list-alerts'
const state = vi.hoisted(() => ({ user: 'one', authorised: true, fail: false, calls: [] as any[], rows: new Map<string, any>() }))
vi.mock('@/lib/api-auth', () => ({ requireStaffUser: async () => ({ user: { id: state.user }, response: state.authorised ? null : NextResponse.json({}, { status: 401 }) }) }))
vi.mock('@/lib/resilience', () => ({ createServiceClient: () => ({ from: (table: string) => {
  state.calls.push(table)
  const filters: any = {}; let deleting = false
  const query: any = {
    select: () => query, eq: (key: string, value: string) => { filters[key] = value; return query }, order: () => query,
    range: async () => ({ data: [...state.rows.values()].filter(row => row.user_id === filters.user_id), error: state.fail ? {} : null }),
    upsert: async (rows: any[]) => { if (!state.fail) rows.forEach(row => state.rows.set(row.user_id + row.alert_id, row)); return { error: state.fail ? {} : null } },
    delete: () => { deleting = true; return query },
    in: async (_key: string, ids: string[]) => { if (deleting && !state.fail) ids.forEach(id => state.rows.delete(filters.user_id + id)); return { error: state.fail ? {} : null } },
  }; return query
} }) }))
import { GET, POST, DELETE } from '@/app/api/jobs/alert-dismissals/route'
const old = alertDismissalId({ id: 'enquiry:one', revision: 'v1' })
const newer = alertDismissalId({ id: 'enquiry:one', revision: 'v2' })
const request = (method = 'GET', body?: unknown) => new NextRequest('http://localhost/api/jobs/alert-dismissals', { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
beforeEach(() => { state.user = 'one'; state.authorised = true; state.fail = false; state.calls = []; state.rows.clear() })
describe('persistent staff alert preferences', () => {
  it('requires staff authentication for every operation', async () => {
    state.authorised = false
    expect((await GET(request())).status).toBe(401)
    expect((await POST(request('POST', { ids: [old] }))).status).toBe(401)
    expect((await DELETE(request('DELETE', { ids: [old] }))).status).toBe(401)
    expect(state.calls).toEqual([])
  })
  it('persists preferences for the signed-in user and only touches the dismissal table', async () => {
    await POST(request('POST', { ids: [old], user_id: 'someone-else' }))
    const response = await GET(request())
    expect((await response.json()).ids).toEqual([old])
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect([...state.rows.values()][0].user_id).toBe('one')
    expect(state.calls.every(table => table === 'staff_alert_dismissals')).toBe(true)
  })
  it('cannot read or restore another staff member’s dismissals', async () => {
    await POST(request('POST', { ids: [old] }))
    state.user = 'two'
    expect((await (await GET(request())).json()).ids).toEqual([])
    await DELETE(request('DELETE', { ids: [old] }))
    expect(state.rows.size).toBe(1)
  })
  it('restores exactly the event selected without removing a newer dismissal', async () => {
    await POST(request('POST', { ids: [old, newer] }))
    await DELETE(request('DELETE', { ids: [old] }))
    expect((await (await GET(request())).json()).ids).toEqual([newer])
  })
  it.each([{ ids: [] }, { ids: ['invalid'] }, { ids: Array(101).fill(old) }, { ids: [old, null] }, {}])('rejects invalid selections: %o', async body => {
    expect((await POST(request('POST', body))).status).toBe(400)
    expect(state.calls).toEqual([])
  })
  it('reports failed saves without claiming the alert was dismissed', async () => {
    state.fail = true
    expect((await POST(request('POST', { ids: [old] }))).status).toBe(500)
    expect(state.rows.size).toBe(0)
  })
})
