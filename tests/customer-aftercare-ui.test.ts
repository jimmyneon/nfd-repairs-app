import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CustomerAftercare from '@/components/CustomerAftercare'
import CustomerRepairContact from '@/components/CustomerRepairContact'
import RepairContactPreferences from '@/app/repair-contact/[token]/page'
vi.mock('@/components/CustomerInvoice', () => ({ default: () => null }))
vi.mock('@/components/CustomerDiagnosticReports', () => ({ default: () => null }))
vi.mock('@/components/QRCodeDisplay', () => ({ default: () => null }))
vi.mock('@/components/ImHereButton', () => ({ default: () => null }))
import TrackingPageClient from '@/app/t/[token]/TrackingPageClient'
let root: TestRenderer.ReactTestRenderer, fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ available: true, reviewLinks: [{ label: 'Google', url: 'https://g.page/r/shop/review' }, { label: 'Trustpilot', url: 'https://www.trustpilot.com/evaluate/shop.test' }] }) }); vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { if (root) act(() => root.unmount()); vi.unstubAllGlobals() })
const text = () => JSON.stringify(root.toJSON())
const click = (label: string) => root.root.findAllByType('button').find(b => b.children.some(child => typeof child === 'string' && child.trim() === label))!.props.onClick()
const submit = () => root.root.findByType('form').props.onSubmit({ preventDefault() {} })
describe('customer aftercare screen', () => {
  it('shows the problem button, message-first guidance and reviews without a positive-review condition', async () => {
    await act(async () => { root = TestRenderer.create(React.createElement(CustomerAftercare, { token: 'long-token' })) })
    expect(text()).toContain('send us a message before making a trip'); expect(text()).toContain('Get help with my repair')
    expect(root.root.findAllByType('a').map(a => a.props.href)).toContain('https://www.trustpilot.com/evaluate/shop.test'); expect(fetchMock.mock.calls.some(([,options]) => options?.method === 'POST')).toBe(false)
  })
  it('preserves report content and submission ID when retrying and then shows next steps', async () => {
    await act(async () => { root = TestRenderer.create(React.createElement(CustomerAftercare, { token: 'long-token' })) }); act(() => click('Get help with my repair'))
    act(() => root.root.findAllByType('textarea')[0].props.onChange({ target: { value: 'The screen is flickering after collection' } }))
    fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({ error: 'Please retry' }) }); await act(async () => { await submit() })
    expect(root.root.findAllByType('textarea')[0].props.value).toContain('flickering')
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ ticketRef: 'WRT-TEST' }) }); await act(async () => { await submit() })
    const posts = fetchMock.mock.calls.filter(([,options]) => options?.method === 'POST')
    expect(JSON.parse(posts[0][1].body).requestId).toBe(JSON.parse(posts[1][1].body).requestId); expect(text()).toContain('WRT-TEST'); expect(text()).toContain('help you arrange the next step')
  })
  it.each(['COLLECTED','COMPLETED','EXPIRED'])('keeps aftercare for %s and removes collection prompts', async status => {
    fetchMock.mockImplementation(async (url: string, options: any) => {
      if (url.endsWith('/aftercare')) return { ok: true, json: async () => ({ available: true, reviewLinks: [] }) }
      if (options?.method === 'POST') return { ok: true }
      if (status === 'EXPIRED') return { ok: false, status: 410 }
      return { ok: true, json: async () => ({ job: { status, device_make: 'Apple', device_model: 'iPhone 13', issue: 'Screen', created_at: '2026-12-09T09:00:00Z', terms_accepted: true }, events: [], views: [] }) }
    })
    await act(async () => { root = TestRenderer.create(React.createElement(TrackingPageClient, { resolvedToken: 'long-token', shortToken: 'short' })) })
    expect(text()).toContain('Need help with your repair?'); expect(text()).not.toContain('Collection QR Code'); expect(text()).not.toContain('Your repair is in safe hands')
  })
})
describe('verified contact screens', () => {
  it('offers a choice, requests a code, and verifies without sending editable target details again', async () => {
    await act(async () => { root = TestRenderer.create(React.createElement(CustomerRepairContact, { token: 'long-token' })) }); act(() => root.root.findAllByType('button')[0].props.onClick()); act(() => root.root.findAllByType('button').find(b => b.findAllByType('span').some(span => span.children.includes('Add another number for updates')))!.props.onClick())
    act(() => {
      root.root.findByType('select').props.onChange({ target: { value: 'permission' } }); root.root.findAllByType('input')[0].props.onChange({ target: { value: 'Pat' } }); root.root.findAllByType('input')[1].props.onChange({ target: { value: '07700900333' } }); root.root.findByProps({ type: 'checkbox' }).props.onChange({ target: { checked: true } })
    })
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ challengeId: 'challenge', message: 'Code requested' }) }); await act(async () => { await submit() })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ action: 'request-code', permission: true, receiveUpdates: false })
    act(() => root.root.findByProps({ autoComplete: 'one-time-code' }).props.onChange({ target: { value: '123456' } })); fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, message: 'Permission saved' }) }); await act(async () => { await submit() })
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ action: 'verify', challengeId: 'challenge', code: '123456' }); expect(text()).toContain('Permission saved')
  })
  it('does not unsubscribe from a link preview; the recipient must press Stop', async () => {
    await act(async () => { root = TestRenderer.create(React.createElement(RepairContactPreferences, { params: { token: 'a'.repeat(64) } })) }); expect(fetchMock).not.toHaveBeenCalled()
    fetchMock.mockResolvedValueOnce({ ok: true }); await act(async () => { await click('Stop repair update texts') }); expect(fetchMock).toHaveBeenCalledTimes(1); expect(text()).toContain('main customer’s updates are unchanged')
  })
})
