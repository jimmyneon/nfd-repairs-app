import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { applyQuickRepair, QUICK_REPAIRS } from '@/lib/quick-repairs'

const mocks = vi.hoisted(() => ({ push: vi.fn(), prefetch: vi.fn(), query: '', existingJob: null as any }))
const router = { push: mocks.push, prefetch: mocks.prefetch }
vi.mock('next/navigation', () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams(mocks.query) }))
vi.mock('next/link', () => ({ default: ({ children, ...props }: any) => React.createElement('a', props, children) }))
vi.mock('@/lib/supabase-browser', () => ({ createClient: () => ({ from: () => {
  const query: any = { select: () => query, eq: () => query, single: async () => ({ data: mocks.existingJob, error: null }) }
  return query
} }) }))
vi.mock('@/components/QuoteLookupModal', () => ({ default: () => null }))
vi.mock('@/components/CustomerSearchModal', () => ({ default: () => null }))
vi.mock('@/components/ConversationPreview', () => ({ default: () => null }))
vi.mock('@/components/SlideUpPanel', () => ({ default: ({ isOpen, children, onClose }: any) => isOpen
  ? React.createElement('aside', {}, React.createElement('button', { onClick: onClose }, 'Close picker'), children) : null }))
vi.mock('@/components/FormErrorToast', () => ({ default: ({ errors, show }: any) => show
  ? React.createElement('div', { role: 'alert' }, Object.values(errors).join(' ')) : null }))

import Page from '@/app/app/jobs/create/page'
import CustomerConfirmPage from '@/app/app/jobs/create/customer-confirm/page'

let root: TestRenderer.ReactTestRenderer | null = null
let session: Map<string, string>
let local: Map<string, string>
let listeners: Record<string, () => void>
const storage = (map: Map<string, string>) => ({
  getItem: (key: string) => map.get(key) ?? null,
  setItem: (key: string, value: string) => { map.set(key, String(value)) },
  removeItem: (key: string) => { map.delete(key) },
})
const text = (node: any): string => typeof node === 'string' ? node : (node?.children || []).map(text).join('')
const button = (label: string) => {
  const result = root!.root.findAllByType('button').find(node => text(node) === label || node.props['aria-label'] === label)
  if (!result) throw Error('Missing button: ' + label)
  return result
}
const field = (name: string) => root!.root.findAll(node => ['input', 'select', 'textarea'].includes(node.type as string) && node.props.name === name)[0]
const change = async (name: string, value: string) => { await act(async () => field(name).props.onChange({ target: { name, value, type: field(name).props.type || 'text' } })) }
const click = async (label: string) => { await act(async () => button(label).props.onClick()) }
const mount = async () => { await act(async () => { root = TestRenderer.create(React.createElement(Page)) }) }
const choose = async (label: string) => { await click('Quick repairs'); await click(label) }
const submit = async () => { await act(async () => root!.root.findByType('form').props.onSubmit({ preventDefault() {} })) }

beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers()
  mocks.query = ''; mocks.existingJob = null
  mocks.push.mockReset()
  session = new Map(); local = new Map(); listeners = {}
  vi.stubGlobal('localStorage', storage(local))
  vi.stubGlobal('sessionStorage', storage(session))
  vi.stubGlobal('window', {
    addEventListener: (event: string, callback: () => void) => { listeners[event] = callback },
    removeEventListener: vi.fn(), scrollTo: vi.fn(),
  })
  vi.stubGlobal('document', { querySelector: vi.fn(() => null) })
  vi.stubGlobal('alert', vi.fn())
})
afterEach(() => {
  if (root) act(() => root!.unmount()); root = null
  vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals()
})

describe('quick repair intake', () => {
  it('keeps the ten shortcuts behind one button and closing changes nothing', async () => {
    await mount()
    expect(root!.root.findAllByType('aside')).toHaveLength(0)
    expect(text(root!.toJSON())).not.toContain('PS5 HDMI port replacement')
    await click('Quick repairs')
    expect(root!.root.findByType('aside').findAllByType('button')).toHaveLength(11) // ten repairs + close
    await click('Close picker')
    expect(field('device_type').props.value).toBe('')
  })

  it('fills a PS5 HDMI repair in one choice and leaves the current price to staff', async () => {
    await mount(); await choose('PS5 HDMI port replacement')
    expect(field('device_type').props.value).toBe('console')
    expect(field('device_make').props.value).toBe('Sony PlayStation')
    expect(field('device_model').props.value).toBe('PS5')
    expect(field('issue').props.value).toBe('HDMI Port Repair')
    expect(field('price_total').props.value).toBe('')
    expect(root!.root.findAllByType('aside')).toHaveLength(0)
  })

  it('requires the actual iPhone model instead of inventing one', async () => {
    await mount(); await choose('iPhone battery')
    expect(field('device_make').props.value).toBe('Apple')
    expect(field('device_model').props.value).toBe('')
    expect(field('issue').props.value).toBe('Battery Replacement')
    await submit()
    expect(mocks.push).not.toHaveBeenCalled()
    expect(text(root!.toJSON())).toContain('Device model is required')
  })

  it('requires the make for a charging-port service without assuming the brand', async () => {
    await mount(); await choose('Phone charging port service')
    expect(field('device_type').props.value).toBe('phone')
    expect(field('device_make').props.value).toBe('')
    await submit()
    expect(mocks.push).not.toHaveBeenCalled()
    expect(text(root!.toJSON())).toContain('Device make is required')
  })

  it('keeps a custom thermal-service issue visible and editable', async () => {
    await mount(); await choose('PS5 cleaning / thermal service')
    expect(field('issue').type).toBe('input')
    expect(field('issue').props.value).toBe('Cleaning / Thermal Service')
    await change('issue', 'Cleaning / Thermal Service and fan check')
    expect(field('issue').props.value).toContain('fan check')
  })

  it('switches from name-only quick drop-off to a repair with full details', async () => {
    local.set('superQuickMode', 'true')
    await mount(); await choose('iPad screen')
    expect(field('device_type').props.value).toBe('tablet')
    expect(field('issue').props.value).toBe('Screen Replacement')
    expect(field('device_model').props.required).toBe(true)
    expect(local.get('superQuickMode')).toBe('false')
  })

  it('preserves customer information and operational choices but clears an unrelated quote price/link', async () => {
    session.set('job_create_form_state', JSON.stringify({ customerName: 'Saved Customer', customerPhone: '07123456789', formData: {
      device_type: 'phone', device_make: 'Apple', device_model: 'iPhone 12', issue: 'Screen Replacement',
      description: 'Check frame', technician_notes: 'Customer waiting', repair_type: '', price_total: '100',
      linked_quote_id: 'old-quote', requires_parts_order: true, device_left_with_us: false, passcode_requirement: 'recommended',
    } }))
    await mount(); await choose('PS5 HDMI port replacement'); await change('price_total', '89'); await submit()
    const saved = JSON.parse(session.get('job_create_form_state')!)
    expect(saved.customerName).toBe('Saved Customer')
    expect(saved.customerPhone).toBe('07123456789')
    expect(saved.formData).toMatchObject({ linked_quote_id: null, requires_parts_order: true, device_left_with_us: false, description: 'Check frame' })
    expect(new URL(mocks.push.mock.calls[0][0], 'https://example.test').searchParams.get('linked_quote_id')).toBe('')
  })
})

describe('customer-screen handover', () => {
  it('preloads the route, shows a busy state immediately and blocks duplicate submissions', async () => {
    await mount(); await choose('PS5 HDMI port replacement'); await change('price_total', '89')
    expect(mocks.prefetch).toHaveBeenCalledWith('/app/jobs/create/customer-confirm')
    const onSubmit = root!.root.findByType('form').props.onSubmit
    await act(async () => { await onSubmit({ preventDefault() {} }); await onSubmit({ preventDefault() {} }) })
    expect(mocks.push).toHaveBeenCalledTimes(1)
    expect(root!.root.findByType('form').props['aria-busy']).toBe(true)
    expect(button('Opening customer information…').props.disabled).toBe(true)
    expect(text(root!.toJSON())).toContain('Loading customer information…')
    const params = new URL(mocks.push.mock.calls[0][0], 'https://example.test').searchParams
    expect(Object.fromEntries(params)).toMatchObject({ device_model: 'PS5', issue: 'HDMI Port Repair', price_total: '89' })
  })

  it('retains the entered details and allows retry if navigation fails', async () => {
    mocks.push.mockImplementationOnce(() => { throw Error('Route unavailable') })
    await mount(); await choose('PS5 HDMI port replacement'); await change('price_total', '89'); await submit()
    expect(root!.root.findByType('form').props['aria-busy']).toBe(false)
    expect(text(root!.toJSON())).toContain('Your details are still here')
    expect(field('price_total').props.value).toBe('89')
    await submit()
    expect(mocks.push).toHaveBeenCalledTimes(2)
  })

  it('restores the saved repair after navigating back and does not leave the form disabled', async () => {
    await mount(); await choose('PS5 HDMI port replacement'); await change('price_total', '89'); await submit()
    act(() => root!.unmount()); root = null
    await mount()
    expect(field('device_model').props.value).toBe('PS5')
    expect(field('price_total').props.value).toBe('89')
    expect(root!.root.findByType('form').props['aria-busy']).toBe(false)
  })

  it('resets the busy state on browser cache restoration', async () => {
    await mount(); await choose('PS5 HDMI port replacement'); await submit()
    await act(async () => listeners.pageshow())
    expect(root!.root.findByType('form').props['aria-busy']).toBe(false)
  })

  it('keeps the warranty price at zero when handing over an existing job', async () => {
    mocks.query = 'jobId=existing-job'
    mocks.existingJob = { device_type: 'console', device_make: 'Sony PlayStation', device_model: 'PS5', issue: 'HDMI Port Repair', price_total: 89 }
    await mount(); await click('Mark as Warranty Repair'); await submit()
    const params = new URL(mocks.push.mock.calls[0][0], 'https://example.test').searchParams
    expect(params.get('jobId')).toBe('existing-job')
    expect(params.get('is_warranty')).toBe('true')
    expect(params.get('price_total')).toBe('0')
  })

  it('passes the selected repair into the actual customer wizard', async () => {
    await mount(); await choose('PS5 HDMI port replacement'); await change('price_total', '89'); await submit()
    mocks.query = mocks.push.mock.calls[0][0].split('?')[1]
    act(() => root!.unmount()); root = null
    session.set('quote_customer_data', JSON.stringify({ customer_name: 'Saved Customer', customer_phone: '07123456789', customer_email: '' }))
    await act(async () => { root = TestRenderer.create(React.createElement(CustomerConfirmPage)) })
    expect(text(root!.toJSON())).toContain('PS5')
    expect(text(root!.toJSON())).toContain('HDMI Port Repair')
    expect(text(root!.toJSON())).toContain('89')
    expect(text(root!.toJSON())).toContain('Saved Customer')
    // Shortcuts never accept the customer's agreement on their behalf.
    const agreement = root!.root.findAllByType('input').filter(node => node.props.type === 'checkbox')
    expect(agreement.length).toBeGreaterThan(0)
    expect(agreement.every(node => !node.props.checked)).toBe(true)
  })
})

describe('quick repair field replacement', () => {
  it('does not mutate the prior form or transfer an old price/quote link', () => {
    const current = { device_type: 'phone', device_make: 'Apple', device_model: 'iPhone 12', issue: 'Battery', price_total: '50', linked_quote_id: 'old', notes: 'Keep this note' }
    const updated = applyQuickRepair(current, QUICK_REPAIRS.find(repair => repair.id === 'ps5-hdmi')!)
    expect(updated).toMatchObject({ device_model: 'PS5', price_total: '', linked_quote_id: null, notes: 'Keep this note' })
    expect(current.price_total).toBe('50')
  })
})
