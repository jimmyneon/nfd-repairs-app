import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TrackingActivity from '@/components/TrackingActivity'
vi.mock('@/components/CustomerInvoice', () => ({ default: () => null }))
vi.mock('@/components/CustomerDiagnosticReports', () => ({ default: () => null }))
vi.mock('@/components/QRCodeDisplay', () => ({ default: () => null }))
vi.mock('@/components/ImHereButton', () => ({ default: () => null }))
import TrackingPageClient from '@/app/t/[token]/TrackingPageClient'

const data = {
  totalVisits: 2, visitsLast24h: 1, viewsSinceUpdate: 1,
  lastVisitAt: '2026-12-09T11:00:00Z', lastUpdateAt: '2026-12-09T10:00:00Z',
  entries: [
    { id: 'v1', kind: 'visit', title: 'Tracking link viewed', timestamp: '2026-12-09T11:00:00Z', detail: 'Phone · iOS · Safari' },
    { id: 'u1', kind: 'update', title: 'Repair status updated', timestamp: '2026-12-09T10:00:00Z', detail: 'Status changed to In Repair' },
  ],
}
let root: TestRenderer.ReactTestRenderer
let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { visibilityState: 'visible' })
  fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => data })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  if (root) act(() => root.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
const button = (label: string) => root.root.findAllByType('button').find(b => b.children.some(child => typeof child === 'string' && child.trim() === label))!
const rendered = () => JSON.stringify(root.toJSON())

describe('staff tracking log', () => {
  it('reads activity and filters visits/status updates without opening the customer link', async () => {
    await act(async () => { root = TestRenderer.create(React.createElement(TrackingActivity, { jobId: 'job-a' })) })
    expect(rendered()).toContain('Phone · iOS · Safari')
    expect(rendered()).toContain('Link viewed 1 time since that update')
    act(() => button('Visits').props.onClick())
    expect(rendered()).not.toContain('Status changed to In Repair')
    act(() => button('Status updates').props.onClick())
    expect(rendered()).toContain('Status changed to In Repair')
    expect(rendered()).not.toContain('Phone · iOS · Safari')
    await act(async () => button('Refresh').props.onClick())
    await act(async () => { vi.advanceTimersByTime(30000) })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock.mock.calls.every(([url, options]) => url === '/api/jobs/job-a/tracking-activity' && !options?.method)).toBe(true)
  })
  it('shows a retryable failure rather than no visits when loading fails', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false })
    await act(async () => { root = TestRenderer.create(React.createElement(TrackingActivity, { jobId: 'job-a' })) })
    expect(root.root.findByProps({ role: 'alert' }).children.join('')).toContain('Could not load')
    await act(async () => button('Refresh').props.onClick())
    expect(rendered()).toContain('Phone · iOS · Safari')
    expect(root.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
  })
  it('cleans up polling on close', async () => {
    await act(async () => { root = TestRenderer.create(React.createElement(TrackingActivity, { jobId: 'job-a' })) })
    act(() => root.unmount())
    await act(async () => { vi.advanceTimersByTime(60000) })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('customer tracking visit counting', () => {
  const mountCustomer = async () => {
    fetchMock.mockImplementation(async (_url: string, options?: RequestInit) => options?.method === 'POST'
      ? { ok: true }
      : { ok: true, json: async () => ({
        job: { status: 'IN_REPAIR', device_make: 'Apple', device_model: 'iPhone 13', issue: 'Screen replacement',
          created_at: '2026-12-09T09:00:00Z', status_changed_at: '2026-12-09T10:00:00Z', terms_accepted: true },
        events: [], views: [], visitCounts: { totalVisits: 1, visitsLastHour: 1, visitsLast24h: 1 },
      }) })
    await act(async () => { root = TestRenderer.create(React.createElement(TrackingPageClient, { resolvedToken: 'long-tracking-token', shortToken: 'short' })) })
  }
  it('records one initial visit; automatic and manual refreshes only read', async () => {
    await mountCustomer()
    await act(async () => { vi.advanceTimersByTime(90000) })
    const refreshButton = root.root.findAllByType('button').find(b => b.props.onClick?.name === 'handleManualRefresh')!
    expect(refreshButton).toBeTruthy()
    await act(async () => refreshButton.props.onClick())
    expect(fetchMock.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1)
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/tracking/long-tracking-token')).toHaveLength(5)
  })
  it('allows retrying Refresh after a failed read without recording another visit', async () => {
    await mountCustomer()
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503 })
    const refresh = () => root.root.findByProps({ 'aria-label': 'Refresh repair status' })
    await act(async () => refresh().props.onClick())
    expect(refresh().props.disabled).toBe(true)
    await act(async () => { vi.advanceTimersByTime(801) })
    expect(refresh().props.disabled).toBe(false)
    expect(fetchMock.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1)
  })
  it('records a visit for a different tracking token when navigating', async () => {
    await mountCustomer()
    await act(async () => root.update(React.createElement(TrackingPageClient, { resolvedToken: 'another-long-token', shortToken: 'other' })))
    const posts = fetchMock.mock.calls.filter(([, options]) => options?.method === 'POST')
    expect(posts).toHaveLength(2)
    expect(JSON.parse(posts[1][1].body)).toEqual({ trackingToken: 'another-long-token' })
  })
  it('still loads the customer status if visit recording fails', async () => {
    fetchMock.mockImplementation(async (_url: string, options?: RequestInit) => {
      if (options?.method === 'POST') throw new Error('Visit logger unavailable')
      return { ok: false, status: 404 }
    })
    await act(async () => { root = TestRenderer.create(React.createElement(TrackingPageClient, { resolvedToken: 'long-tracking-token', shortToken: 'short' })) })
    expect(fetchMock).toHaveBeenCalledWith('/api/tracking/long-tracking-token', { cache: 'no-store' })
    expect(rendered()).toContain('Repair link not found')
  })
  it('recovers an already-open expired page when staff reactivate its repair', async () => {
    let expired = true
    fetchMock.mockImplementation(async (url: string, options?: RequestInit) => {
      if (options?.method === 'POST') return { ok: true }
      if (url.endsWith('/aftercare')) return { ok: true, json: async () => ({ available: false, reviewLinks: [] }) }
      if (expired) return { ok: false, status: 410 }
      return { ok: true, json: async () => ({ job: { status: 'IN_REPAIR', device_make: 'Apple', device_model: 'iPad 9', issue: 'Screen', created_at: '2026-12-09T09:00:00Z', device_in_shop: true }, events: [], views: [] }) }
    })
    await act(async () => { root = TestRenderer.create(React.createElement(TrackingPageClient, { resolvedToken: 'long-tracking-token', shortToken: 'short' })) })
    expect(rendered()).toContain('Need an update or a hand with the link?')
    expired = false
    await act(async () => { vi.advanceTimersByTime(30000) })
    expect(rendered()).toContain('iPad 9')
    expect(rendered()).toContain('Not ready to collect yet')
    expect(rendered()).not.toContain('Need an update or a hand with the link?')
    expect(fetchMock.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1)
  })
})
