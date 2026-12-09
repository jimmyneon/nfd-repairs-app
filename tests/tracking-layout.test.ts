import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
vi.mock('@/components/CustomerInvoice', () => ({
  default: () => React.createElement('section', null, 'Your invoice'),
}))
vi.mock('@/components/CustomerDiagnosticReports', () => ({
  default: () => React.createElement('section', null, 'Diagnostic Report'),
}))
vi.mock('@/components/ImHereButton', () => ({
  default: () => React.createElement('button', null, "I'm here"),
}))
vi.mock('@/components/QRCodeDisplay', () => ({ default: () => null }))
import Tracking from '@/app/t/[token]/TrackingPageClient'
import CustomerPaymentSummary from '@/components/CustomerPaymentSummary'
let root: TestRenderer.ReactTestRenderer, job: any, fetcher: any
beforeEach(() => {
  vi.useFakeTimers()
  job = {
    status: 'IN_REPAIR',
    device_make: 'Apple',
    device_model: 'iPad 9',
    issue: 'Screen replacement',
    device_in_shop: true,
    terms_accepted: true,
    created_at: '2026-12-07T10:00:00Z',
    parts_required: true,
  }
  fetcher = vi.fn(async (url: string, options: any) => {
    if (options?.method === 'POST') return { ok: true }
    let data: any = {
      job,
      events: [{ status: 'RECEIVED', created_at: '2026-12-07T10:00:00Z' }],
      views: [],
    }
    if (url.includes('/payments/due'))
      data = {
        total_pence: 10000,
        paid_pence: 2000,
        balance_due_pence: 8000,
        deposit_due_pence: 0,
        fully_paid: false,
        can_pay: true,
      }
    if (url.endsWith('/work-log')) data = { entries: [] }
    if (url.endsWith('/aftercare')) data = { available: true, reviewLinks: [] }
    return { ok: true, json: async () => data }
  })
  vi.stubGlobal('fetch', fetcher)
})
afterEach(() => {
  if (root) act(() => root.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
const mount = async () =>
  act(async () => {
    root = TestRenderer.create(
      React.createElement(Tracking, {
        resolvedToken: 'long-tracking-token',
        shortToken: 'short',
      }),
    )
  })
const text = () => JSON.stringify(root.toJSON())
describe('tracking page information hierarchy and preserved tools', () => {
  it('puts status and next steps ahead of documents and contact options, with no links inside buttons', async () => {
    await mount()
    const content = text()
    expect(content.indexOf('Current repair status')).toBeLessThan(
      content.indexOf('Your invoice'),
    )
    expect(content.indexOf('What happens next')).toBeLessThan(
      content.indexOf('Contact details and updates'),
    )
    expect(
      root.root
        .findAllByType('button')
        .every((button) => button.findAllByType('a').length === 0),
    ).toBe(true)
    expect(content).toContain('Diagnostic Report')
    expect(content).toContain('Collection QR Code')
  })
  it('keeps secondary tools in one closed options list', async () => {
    await mount()
    const options = root.root.findByProps({ 'aria-controls': 'tracking-options' })
    expect(options.props['aria-expanded']).toBe(false)
    expect(root.root.findByProps({ id: 'tracking-options' }).props.hidden).toBe(true)
    act(() => options.props.onClick())
    expect(root.root.findByProps({ id: 'tracking-options' }).props.hidden).toBe(false)
    expect(text()).toContain('Your invoice')
    expect(text()).toContain('Collection QR Code')
  })
  it('opens aftercare from the primary action and keeps unfinished text when options close', async () => {
    job.status = 'COLLECTED'
    await mount()
    const primary = root.root.findAllByType('button').find(button => button.children.includes('Get help with my repair'))!
    await act(async () => primary.props.onClick())
    expect(root.root.findByProps({ id: 'tracking-options' }).props.hidden).toBe(false)
    expect(root.root.findAllByType('form')).toHaveLength(1)
    act(() => root.root.findAllByType('textarea')[0].props.onChange({ target: { value: 'Please keep this warranty message' } }))
    const options = () => root.root.findByProps({ 'aria-controls': 'tracking-options' })
    act(() => options().props.onClick()); act(() => options().props.onClick())
    expect(root.root.findAllByType('textarea')[0].props.value).toContain('Please keep')
    expect(fetcher.mock.calls.filter(([, options]: any) => options?.method === 'POST')).toHaveLength(1)
  })
  it('keeps all journey stages and dates behind one accessible disclosure', async () => {
    await mount()
    const button = root.root.findByProps({ 'aria-controls': 'repair-journey' })
    expect(button.props['aria-expanded']).toBe(false)
    expect(root.root.findByProps({ id: 'repair-journey' }).props.hidden).toBe(
      true,
    )
    act(() => button.props.onClick())
    expect(root.root.findByProps({ id: 'repair-journey' }).props.hidden).toBe(
      false,
    )
    expect(text()).toContain('Parts Ordered')
    expect(text()).toContain('Ready to Collect')
    expect(text()).toContain('Dec')
  })
  it.each(['COLLECTED', 'COMPLETED'])(
    'keeps aftercare and documents without collection tools after %s',
    async (status) => {
      job.status = status
      await mount()
      expect(text()).toContain('Get help with my repair')
      expect(text()).toContain('Your invoice')
      expect(text()).not.toContain('Collection QR Code')
      expect(text()).not.toContain("I'm here")
    },
  )
  it('preserves Fast Drop-Off and only offers arrival at ready-to-collect', async () => {
    job.status = 'AWAITING_DEVICE'
    job.device_in_shop = false
    job.terms_accepted = false
    await mount()
    expect(text()).toContain('Set Up Fast Drop-Off')
    expect(text()).not.toContain("I'm here")
    job.status = 'READY_TO_COLLECT'
    await act(async () => {
      vi.advanceTimersByTime(30000)
    })
    expect(text()).toContain("I'm here")
    expect(text()).not.toContain('Not ready to collect yet')
  })
})
describe('customer payment details', () => {
  it('shows real deposit credit and an independent payment link', async () => {
    await act(async () => {
      root = TestRenderer.create(
        React.createElement(CustomerPaymentSummary, {
          token: 'long-tracking-token',
        }),
      )
    })
    expect(text()).toContain('£20.00')
    expect(text()).toContain('£80.00')
    expect(root.root.findByType('a').props.href).toContain(
      'long-tracking-token',
    )
  })
  it('never requests a zero payment or shows a payment button after full payment', async () => {
    fetcher.mockResolvedValue({
      ok: true,
      json: async () => ({ total_pence: 0, can_pay: false }),
    })
    await act(async () => {
      root = TestRenderer.create(
        React.createElement(CustomerPaymentSummary, {
          token: 'long-tracking-token',
        }),
      )
    })
    expect(root.toJSON()).toBeNull()
    fetcher.mockResolvedValue({
      ok: true,
      json: async () => ({
        total_pence: 10000,
        fully_paid: true,
        can_pay: true,
      }),
    })
    await act(async () => {
      vi.advanceTimersByTime(30000)
    })
    expect(text()).toContain('Paid in full')
    expect(root.root.findAllByType('a')).toHaveLength(0)
  })
})
