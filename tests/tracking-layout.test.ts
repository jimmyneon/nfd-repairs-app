import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
vi.mock('@/components/CustomerInvoice', () => ({
  default: () => React.createElement('section', null, 'Your invoice'),
}))
vi.mock('@/components/ImHereButton', () => ({
  default: () => React.createElement('button', null, "I'm here"),
}))
vi.mock('@/components/QRCodeDisplay', () => ({ default: () => null }))
import Tracking from '@/app/t/[token]/TrackingPageClient'
import CustomerPaymentSummary from '@/components/CustomerPaymentSummary'
let root: TestRenderer.ReactTestRenderer,
  job: any,
  fetcher: any,
  reports: any[],
  expired: boolean,
  visitEvents: any[],
  workEntries: any[]
beforeEach(() => {
  vi.useFakeTimers()
  reports = []
  visitEvents = []
  workEntries = []
  expired = false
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
    if (expired && url === '/api/tracking/long-tracking-token')
      return { ok: false, status: 410 }
    let data: any = {
      job,
      events: visitEvents.length
        ? visitEvents
        : [{ status: 'RECEIVED', created_at: '2026-12-07T10:00:00Z' }],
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
    if (url.endsWith('/diagnostic-reports')) data = { reports }
    if (url.endsWith('/work-log')) data = { entries: workEntries }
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
function visible(node: TestRenderer.ReactTestInstance): boolean {
  for (
    let current: TestRenderer.ReactTestInstance | null = node;
    current;
    current = current.parent
  )
    if (current.props.hidden) return false
  return true
}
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
    expect(
      visible(
        root.root.findByProps({ 'aria-label': 'Published diagnostic report' }),
      ),
    ).toBe(false)
    expect(content).toContain('Collection QR Code')
  })
  it('keeps secondary tools in one closed options list', async () => {
    await mount()
    const options = root.root.findByProps({
      'aria-controls': 'tracking-options',
    })
    expect(options.props['aria-expanded']).toBe(false)
    expect(root.root.findByProps({ id: 'tracking-options' }).props.hidden).toBe(
      true,
    )
    act(() => options.props.onClick())
    expect(root.root.findByProps({ id: 'tracking-options' }).props.hidden).toBe(
      false,
    )
    expect(text()).toContain('Your invoice')
    expect(text()).toContain('Collection QR Code')
  })
  it('opens visible aftercare directly and keeps unfinished text when options close', async () => {
    job.status = 'COLLECTED'
    await mount()
    const primary = root.root
      .findAllByType('button')
      .find((button) => button.children.includes('Get help with my repair'))!
    await act(async () => primary.props.onClick())
    expect(root.root.findByProps({ id: 'tracking-options' }).props.hidden).toBe(
      true,
    )
    expect(visible(root.root.findAllByType('form')[0])).toBe(true)
    expect(root.root.findAllByType('form')).toHaveLength(1)
    act(() =>
      root.root.findAllByType('textarea')[0].props.onChange({
        target: { value: 'Please keep this warranty message' },
      }),
    )
    const options = () =>
      root.root.findByProps({ 'aria-controls': 'tracking-options' })
    act(() => options().props.onClick())
    act(() => options().props.onClick())
    expect(root.root.findAllByType('textarea')[0].props.value).toContain(
      'Please keep',
    )
    expect(
      fetcher.mock.calls.filter(
        ([, options]: any) => options?.method === 'POST',
      ),
    ).toHaveLength(1)
  })
  it('keeps all journey stages and dates visible outside More', async () => {
    await mount()
    const journey = root.root.findByProps({ id: 'repair-journey' })
    expect(journey.props.hidden).toBeUndefined()
    expect(visible(journey)).toBe(true)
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

const publishedReport = {
  id: 'published-report',
  title: 'Diagnostic Report',
  report_text: 'Tested charging circuit.',
  conclusion: 'Charging IC needs replacing.',
  recommendations: 'Replacement recommended.',
  outcome: '',
  published_at: '2026-12-09T10:00:00Z',
}
describe('customer tools across every saved stage', () => {
  it.each([
    'QUOTE_REQUESTED',
    'QUOTE_APPROVED',
    'AWAITING_DEVICE',
    'DROPPED_OFF',
    'RECEIVED',
    'DIAGNOSTIC',
    'AWAITING_CUSTOMER',
    'AWAITING_DEPOSIT',
    'PARTS_ORDERED',
    'PARTS_ARRIVED',
    'AWAITING_WORKSHOP',
    'IN_REPAIR',
    'DELAYED',
    'READY_TO_COLLECT',
    'IN_STORAGE',
    'COLLECTED',
    'COMPLETED',
    'CANCELLED',
  ])(
    '%s shows progress and contact, with stage-appropriate actions',
    async (status) => {
      job.status = status
      await mount()
      expect(
        visible(root.root.findByProps({ 'aria-label': 'Contact the shop' })),
      ).toBe(true)
      // The journey timeline is hidden once the visit is finished — aftercare
      // and the invoice matter then, not progress.
      const journey = root.root.findAllByProps({ id: 'repair-journey' })
      expect(journey).toHaveLength(
        ['COLLECTED', 'COMPLETED'].includes(status) ? 0 : 1,
      )
      if (journey.length) expect(visible(journey[0])).toBe(true)
      const collection = ['READY_TO_COLLECT', 'IN_STORAGE'].includes(status)
      const arrival = root.root
        .findAllByType('button')
        .filter((button) => button.children.includes("I'm here"))
      expect(arrival).toHaveLength(collection ? 1 : 0)
      const pay = root.root
        .findAllByType('a')
        .find((link) => String(link.props.href).includes('/pay?'))
      if (pay)
        expect(visible(pay)).toBe(
          ['AWAITING_DEPOSIT', 'READY_TO_COLLECT', 'IN_STORAGE'].includes(
            status,
          ),
        )
      const aftercare = root.root.findAllByProps({
        'aria-label': 'Warranty and aftercare',
      })
      expect(aftercare).toHaveLength(
        ['COLLECTED', 'COMPLETED'].includes(status) ? 1 : 0,
      )
      if (aftercare.length) expect(visible(aftercare[0])).toBe(true)
      const invoice = root.root
        .findAllByType('section')
        .find((section) => section.children.includes('Your invoice'))!
      expect(visible(invoice)).toBe(['COLLECTED', 'COMPLETED'].includes(status))
    },
  )
  it('shows published findings without More and stops claiming diagnostics are in progress', async () => {
    job.status = 'DIAGNOSTIC'
    reports = [publishedReport]
    await mount()
    expect(text()).toContain('Diagnostic report ready')
    expect(text()).not.toContain("We're checking your device")
    expect(text()).not.toContain('Estimated stage progress')
    const reportButton = root.root
      .findAllByType('button')
      .find((button) =>
        button
          .findAllByType('span')
          .some((span) => span.children.includes('View diagnostic report')),
      )!
    expect(visible(reportButton)).toBe(true)
    act(() => reportButton.props.onClick())
    expect(
      visible(root.root.findByProps({ 'aria-label': 'Diagnostic Report' })),
    ).toBe(true)
    expect(text()).toContain('Charging IC needs replacing.')
    expect(
      root.root
        .findAllByType('button')
        .filter((button) => button.children.includes("I'm here")),
    ).toHaveLength(0)
  })
  it('keeps an earlier report visible without completing diagnostics on a return visit', async () => {
    job.status = 'DIAGNOSTIC'
    job.status_changed_at = '2026-12-09T12:00:00Z'
    reports = [publishedReport]
    await mount()
    expect(text()).not.toContain('Diagnostic report ready')
    expect(text()).toContain("We're checking your device")
    expect(
      visible(
        root.root.findByProps({ 'aria-label': 'Published diagnostic report' }),
      ),
    ).toBe(true)
  })
  it('does not claim diagnostics are done when there is no published report', async () => {
    job.status = 'DIAGNOSTIC'
    await mount()
    expect(text()).not.toContain('Diagnostic report ready')
    expect(text()).toContain("We're checking your device")
    expect(
      visible(
        root.root.findByProps({ 'aria-label': 'Published diagnostic report' }),
      ),
    ).toBe(false)
  })
  it('refreshes published reports on demand without recording another visit', async () => {
    job.status = 'DIAGNOSTIC'
    await mount()
    reports = [publishedReport]
    await act(async () =>
      root.root
        .findByProps({ 'aria-label': 'Refresh repair status' })
        .props.onClick(),
    )
    expect(text()).toContain('Diagnostic report ready')
    reports = []
    await act(async () =>
      root.root
        .findByProps({ 'aria-label': 'Refresh repair status' })
        .props.onClick(),
    )
    expect(text()).not.toContain('Diagnostic report ready')
    expect(
      fetcher.mock.calls.filter(
        ([, options]: any) => options?.method === 'POST',
      ),
    ).toHaveLength(1)
  })
  it('keeps aftercare, invoice, published report, shop sharing and new bookings visible after expiry', async () => {
    expired = true
    reports = [publishedReport]
    await mount()
    expect(
      visible(
        root.root.findByProps({ 'aria-label': 'Warranty and aftercare' }),
      ),
    ).toBe(true)
    expect(
      visible(root.root.findByProps({ 'aria-label': 'Contact the shop' })),
    ).toBe(true)
    expect(
      visible(
        root.root.findByProps({ 'aria-label': 'Published diagnostic report' }),
      ),
    ).toBe(true)
    expect(text()).toContain('Book another repair')
    expect(text()).toContain('Share the shop with someone')
    expect(text()).not.toContain("I'm here")
  })
})

describe('related repair recommendations', () => {
  it('shows other services during a phone repair', async () => {
    job.device_make = 'Apple'
    job.device_model = 'iPhone 13'
    job.status = 'IN_REPAIR'
    await mount()
    const panel = root.root.findByProps({ 'aria-label': 'Other repair services' })
    const panelText = panel.findAllByType('p').map(node => node.props.children).join(' ')
    expect(panelText).toContain('Laptops, PCs & Macs')
    expect(panelText).toContain('Games consoles')
    expect(panelText).not.toMatch(/\bPhones\b/)
    expect(text()).toContain('Book another repair')
  })
})

describe('sharing shop details', () => {
  it('shares the public shop website rather than the private repair link', async () => {
    const share = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { share })
    job.status = 'COMPLETED'
    await mount()
    const button = root.root
      .findAllByType('button')
      .find((button) =>
        button.children.includes('Share the shop with someone'),
      )!
    await act(async () => button.props.onClick())
    expect(share).toHaveBeenCalledWith({
      title: 'New Forest Device Repairs',
      text: 'Device repairs in Lymington',
      url: 'https://nfdr.uk/',
    })
  })
  it('copies the public website if native sharing is unavailable', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    job.status = 'COMPLETED'
    await mount()
    const button = root.root
      .findAllByType('button')
      .find((button) =>
        button.children.includes('Share the shop with someone'),
      )!
    await act(async () => button.props.onClick())
    expect(writeText).toHaveBeenCalledWith('https://nfdr.uk/')
    expect(text()).toContain('Shop website copied')
  })
})

describe('unsuccessful repairs and return visits on customer tracking', () => {
  it.each(['READY_TO_COLLECT', 'IN_STORAGE', 'COLLECTED', 'COMPLETED'])(
    'explains an unrepaired %s without implying success',
    async (status) => {
      job.status = status
      job.repair_outcome = 'unrepaired'
      await mount()
      expect(text()).toMatch(/could not complete|without a successful repair/)
      expect(text()).not.toContain("Hope everything's working perfectly")
      if (['READY_TO_COLLECT', 'IN_STORAGE'].includes(status))
        expect(text()).toContain('Ready to collect — not repaired')
    },
  )
  it('drops old readiness and agreement while polling the same link after a warranty return', async () => {
    job.status = 'COLLECTED'
    visitEvents = [
      { status: 'COLLECTED', created_at: '2026-12-07T11:00:00Z' },
      { status: 'READY_TO_COLLECT', created_at: '2026-12-07T10:00:00Z' },
    ]
    await mount()
    expect(text()).toContain('Repair complete')
    job = {
      ...job,
      status: 'DIAGNOSTIC',
      tracking_visit_started_at: '2026-12-09T10:00:00Z',
      status_changed_at: '2026-12-09T11:00:00Z',
      repair_agreed_at: '2026-12-07T09:00:00Z',
      repair_outcome: null,
    }
    visitEvents.unshift(
      { status: 'DIAGNOSTIC', created_at: '2026-12-09T11:00:00Z' },
      { status: 'RECEIVED', created_at: '2026-12-09T10:00:00Z' },
    )
    reports = [{ ...publishedReport, published_at: '2026-12-07T09:00:00Z' }]
    await act(async () => {
      vi.advanceTimersByTime(30000)
    })
    expect(text()).toContain('Your device is back with us')
    expect(text()).toContain('Not ready to collect yet')
    expect(text()).not.toContain('Starting Soon')
    expect(text()).not.toContain('Diagnostic report ready')
    expect(text()).not.toContain('07 Dec')
    expect(
      root.root
        .findAllByType('button')
        .filter((button) => button.children.includes("I'm here")),
    ).toHaveLength(0)
    expect(
      root.root
        .findByProps({ id: 'repair-journey' })
        .findAllByProps({ 'aria-current': 'step' })[0]
        .findAllByType('p')[0].children,
    ).toContain('Diagnostic')
    expect(
      fetcher.mock.calls.filter(
        ([, options]: any) => options?.method === 'POST',
      ),
    ).toHaveLength(1)
    const previous = root.root
      .findAllByType('button')
      .find((button) =>
        button
          .findAllByType('span')
          .some((span) => span.children.includes('View diagnostic report')),
      )!
    act(() => previous.props.onClick())
    expect(text()).toContain('Report from an earlier visit')
  })
  it('labels old workshop updates as previous visits instead of current readiness', async () => {
    job.status = 'RECEIVED'
    job.tracking_visit_started_at = '2026-12-09T10:00:00Z'
    workEntries = [
      {
        id: 'old',
        body: 'Ready for collection from the previous visit',
        category: 'tests',
        published_at: '2026-12-07T09:00:00Z',
        created_at: '2026-12-07T09:00:00Z',
        hasPhoto: false,
      },
    ]
    await mount()
    expect(text()).toContain('Updates from previous visits')
    const old = root.root
      .findAllByType('details')
      .find((details) =>
        details
          .findAllByType('summary')
          .some((summary) =>
            summary.children.some(
              (child) =>
                typeof child === 'string' &&
                child.includes('Updates from previous visits'),
            ),
          ),
      )!
    expect(old.props.open).not.toBe(true)
    expect(
      old
        .findAllByType('p')
        .some((p) =>
          p.children.includes('Ready for collection from the previous visit'),
        ),
    ).toBe(true)
  })
})
