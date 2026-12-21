import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
const m = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, calls: [] as any[], errorTable: '', allowed: true, client: vi.fn(), send: vi.fn(), rpc: vi.fn(), auth: vi.fn(), hours: true }))
vi.mock('@/lib/resilience', async () => ({ ...await vi.importActual<any>('@/lib/resilience'), createServiceClient: m.client, sendSms: m.send, isWithinShopSendingHours: async () => m.hours }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: async () => ({ allowed: m.allowed }), getClientIP: () => 'test' }))
vi.mock('@/lib/api-auth', () => ({ requireStaffUser: m.auth }))
import { GET as aftercare, POST as report } from '@/app/api/tracking/[token]/aftercare/route'
import { POST as contact } from '@/app/api/tracking/[token]/contacts/route'
import { GET as staffContacts } from '@/app/api/jobs/[jobId]/contacts/route'
import { POST as unsubscribe } from '@/app/api/repair-contact/[token]/route'
import { deliverJobContactUpdates, contactUpdateMessage } from '@/lib/job-contact-updates'
const token = 'long-customer-token', jobId = '11111111-1111-4111-8111-111111111111', id = '22222222-2222-4222-8222-222222222222'
beforeEach(() => {
  vi.clearAllMocks(); m.calls = []; m.errorTable = ''; m.allowed = true; m.hours = true
  m.send.mockResolvedValue({ ok: true, queued: true, relayMessageId: 'relay-1' }); m.rpc.mockResolvedValue({ data: { success: true, receiveUpdates: true }, error: null }); m.auth.mockResolvedValue({ response: null })
  m.tables = {
    jobs: [{ id: jobId, tracking_token: token, job_ref: 'TEST-REPAIR', status: 'COLLECTED', customer_name: 'Private customer', customer_phone: '07700900111', customer_email: 'private@example.test', device_make: 'Apple', device_model: 'iPhone 13', tracking_link_expires_at: '2020-01-01', status_changed_at: '2026-12-09T10:00:00Z' }],
    admin_settings: [{ key: 'google_review_link', value: 'https://g.page/r/shop/review' }, { key: 'trustpilot_review_link', value: 'https://www.trustpilot.com/evaluate/shop.test' }],
    warranty_tickets: [], warranty_ticket_events: [], job_events: [], notifications: [], job_contact_challenges: [], job_authorised_contacts: [], job_contact_updates: [],
  }
  m.client.mockImplementation(() => ({ rpc: m.rpc, from: (table: string) => {
    let columns = '*', options: any = {}, insert: any = null, update: any = null, applied = false
    const filters: ((row: any) => boolean)[] = [], call: any = { table, columns, filters: [], insert, update }; m.calls.push(call)
    const result = () => {
      if (m.errorTable === table) return { data: null, error: { message: 'Unavailable' } }
      let rows = m.tables[table] || []
      if (insert && !applied) { rows.push({ id, ticket_ref: 'WRT-TEST', ...insert }); applied = true }
      rows = rows.filter(row => filters.every(filter => filter(row)))
      if (update && !applied) { rows.forEach(row => Object.assign(row, update)); applied = true }
      return { data: options.head ? null : rows.map(row => columns === '*' ? { ...row } : Object.fromEntries(columns.split(',').map(col => [col.trim(), row[col.trim()]]))), count: rows.length, error: null }
    }
    const q: any = {
      select: (cols: string, opts?: any) => { columns = cols; options = opts || {}; call.columns = cols; return q },
      eq: (col: string, value: any) => { filters.push(row => row[col] === value); call.filters.push([col,value]); return q },
      gte: (col: string, value: any) => { filters.push(row => row[col] >= value); return q },
      in: (col: string, values: any[]) => { filters.push(row => values.includes(row[col])); return q },
      is: (col: string, value: any) => { filters.push(row => row[col] === value); return q }, order: () => q, limit: () => q,
      insert: (row: any) => { insert = row; call.insert = row; return q }, update: (row: any) => { update = row; call.update = row; return q },
      maybeSingle: async () => { const r = result(); return { ...r, data: r.data?.[0] || null } }, single: async () => { const r = result(); return { ...r, data: r.data?.[0] || null } }, then: (resolve: any) => Promise.resolve(result()).then(resolve),
    }; return q
  } }))
})
const req = (body?: any) => new NextRequest('https://example.test/api/test', body ? { method: 'POST', body: JSON.stringify(body) } : undefined)
const params = { params: { token } }, problem = { description: 'The new screen flickers sometimes', started: 'This morning', tried: 'Restarted', requestId: id }
const permission = { action: 'request-code', operation: 'add', name: 'Pat', phone: '07700900333', permission: true, receiveUpdates: true }
const active = () => { m.tables.jobs[0].status = 'IN_REPAIR'; m.tables.jobs[0].tracking_link_expires_at = null }
describe('warranty and reviews', () => {
  it('keeps aftercare after tracking expiry and returns only review links', async () => {
    const response = await aftercare(req(), params), data = await response.json()
    expect(data.available).toBe(true); expect(data.reviewLinks).toHaveLength(2); expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(JSON.stringify(data)).not.toMatch(/Private customer|private@example|07700900|TEST-REPAIR/)
  })
  it.each([{ skip_review_request: true }, { customer_flag: 'awkward' }, { customer_flag: 'sensitive' }, { repair_outcome: 'unrepaired' }])('keeps help available without asking for reviews: %j', async exclusion => {
    Object.assign(m.tables.jobs[0], exclusion)
    expect(await (await aftercare(req(), params)).json()).toMatchObject({ available: true, reviewLinks: [] })
    expect((await report(req(problem), params)).status).toBe(201)
  })
  it('saves a ticket against the token job, ignoring browser-supplied identities', async () => {
    const response = await report(req({ ...problem, customer_name: 'Forged', jobId: 'other' }), params)
    expect(response.status).toBe(201); expect(m.tables.warranty_tickets[0]).toMatchObject({ matched_job_id: jobId, customer_name: 'Private customer', customer_phone: '07700900111', status: 'NEW' })
    expect(m.tables.notifications[0].link).toBe(`/app/warranty/${id}`); expect(JSON.stringify(await response.json())).not.toMatch(/Private customer|private@example|07700900/)
  })
  it('retries without creating duplicate tickets', async () => { await report(req(problem), params); await report(req(problem), params); expect(m.tables.warranty_tickets).toHaveLength(1); expect(m.tables.notifications).toHaveLength(1) })
  it('does not report success on storage failure', async () => { m.errorTable = 'warranty_tickets'; expect((await report(req(problem), params)).status).toBe(503); expect(m.tables.notifications).toHaveLength(0) })
  it('rejects short links and malformed reports and hides aftercare for active jobs', async () => {
    expect((await report(req(problem), { params: { token: 'short' } })).status).toBe(400); expect((await report(req({ ...problem, description: 'x' }), params)).status).toBe(400)
    active(); expect(await (await aftercare(req(), params)).json()).toMatchObject({ available: false }); expect((await report(req(problem), params)).status).toBe(409)
  })
})
describe('code-confirmed contact', () => {
  it('sends a code only to the original booking number and stores no permission yet', async () => {
    active(); const response = await contact(req(permission), params), data = await response.json()
    expect(response.status).toBe(200); expect(data.challengeId).toBe(id); expect(m.send.mock.calls[0][0]).toBe('07700900111')
    const code = m.send.mock.calls[0][1].match(/\b\d{6}\b/)[0], challenge = m.tables.job_contact_challenges[0]
    expect(challenge).toMatchObject({ phone: '+447700900333', receive_updates: true }); expect(challenge.code_hash).toBe(crypto.createHash('sha256').update(`${challenge.salt}:${code}`).digest('hex'))
    expect(JSON.stringify(challenge)).not.toContain(code); expect(JSON.stringify(data)).not.toMatch(/07700900111|code_hash|salt/); expect(m.tables.job_authorised_contacts).toHaveLength(0)
  })
  it('requires permission and permits the no-texts choice', async () => {
    active(); expect((await contact(req({ ...permission, permission: false }), params)).status).toBe(400); expect((await contact(req({ ...permission, receiveUpdates: false }), params)).status).toBe(200); expect(m.tables.job_contact_challenges[0].receive_updates).toBe(false)
  })
  it('verifies only the saved challenge and ignores new target details', async () => {
    active(); await contact(req(permission), params); const code = m.send.mock.calls[0][1].match(/\b\d{6}\b/)[0]
    expect((await contact(req({ action: 'verify', challengeId: id, code, phone: '07700900999', receiveUpdates: false }), params)).status).toBe(200)
    expect(m.rpc).toHaveBeenCalledWith('verify_job_contact_permission', { p_job_id: jobId, p_challenge_id: id, p_code_hash: m.tables.job_contact_challenges[0].code_hash })
  })
  it('enforces failed verification, request limits and unavailable SMS', async () => {
    active(); await contact(req(permission), params); m.rpc.mockResolvedValue({ data: { success: false, error: 'Incorrect code' }, error: null })
    expect((await contact(req({ action: 'verify', challengeId: id, code: '111111' }), params)).status).toBe(400)
    m.allowed = false; expect((await contact(req(permission), params)).status).toBe(429); m.allowed = true; m.send.mockResolvedValue({ ok: false }); expect((await contact(req(permission), params)).status).toBe(503)
  })
  it('allows permission-only landlines but not automatic texts to them', async () => { active(); expect((await contact(req({ ...permission, phone: '01590678901' }), params)).status).toBe(400); expect((await contact(req({ ...permission, phone: '01590678901', receiveUpdates: false }), params)).status).toBe(200) })
  it('requires staff sign-in before seeing nominated numbers', async () => { m.auth.mockResolvedValue({ response: NextResponse.json({}, { status: 401 }) }); expect((await staffContacts(req(), { params: { jobId } })).status).toBe(401); expect(m.client).not.toHaveBeenCalled() })
})
describe('optional progress texts', () => {
  const setup = () => { active(); m.tables.job_authorised_contacts = [{ id, job_id: jobId, phone: '+447700900333', receive_updates: true, revoked_at: null, unsubscribe_token: 'a'.repeat(64) }]; m.tables.job_contact_updates = [{ id: 'update', job_id: jobId, contact_id: id, job_status: 'IN_REPAIR', status_at: '2026-12-09T10:00:00Z', state: 'pending', attempts: 0 }] }
  it('sends to the nominated number once without private notes or owner links', async () => {
    setup(); await deliverJobContactUpdates(m.client()); await deliverJobContactUpdates(m.client()); expect(m.send).toHaveBeenCalledTimes(1); expect(m.send.mock.calls[0][0]).toBe('+447700900333')
    expect(m.send.mock.calls[0][1]).toContain('/repair-contact/'); expect(m.send.mock.calls[0][1]).not.toMatch(/Private customer|07700900111|long-customer-token|private@example|£|payment/); expect(m.tables.job_contact_updates[0].state).toBe('queued')
  })
  it('honours opt-out, withdrawal and stale status changes before sending', async () => {
    for (const change of ['optout','withdraw','stale']) { setup(); if (change === 'optout') m.tables.job_authorised_contacts[0].receive_updates = false; if (change === 'withdraw') m.tables.job_authorised_contacts[0].revoked_at = 'today'; if (change === 'stale') m.tables.jobs[0].status = 'COLLECTED'; await deliverJobContactUpdates(m.client()); expect(m.tables.job_contact_updates[0].state).toBe('skipped') }
    expect(m.send).not.toHaveBeenCalled()
  })
  it('leaves updates pending outside allowed hours', async () => { setup(); m.hours = false; await deliverJobContactUpdates(m.client()); expect(m.send).not.toHaveBeenCalled(); expect(m.tables.job_contact_updates[0].state).toBe('pending') })
  it('lets the recipient stop texts using only their own token', async () => { setup(); expect((await unsubscribe(req({}), { params: { token: 'a'.repeat(64) } })).status).toBe(200); expect(m.tables.job_authorised_contacts[0]).toMatchObject({ receive_updates: false, revoked_at: null }); expect(m.tables.jobs[0].customer_phone).toBe('07700900111'); expect((await unsubscribe(req({}), { params: { token: 'short' } })).status).toBe(400) })
  it('does not grant collection authority through ready texts', () => { expect(contactUpdateMessage({ status: 'READY_TO_COLLECT', device_make: 'Apple', device_model: 'iPhone 13' }, 'a'.repeat(64))).toContain('check collection arrangements with the customer') })
})
