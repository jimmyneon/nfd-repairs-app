import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'

const state = vi.hoisted(() => ({
  rows: [] as any[], updates: [] as any[], fail: false, stale: false,
  refresh: null as null | (() => void),
}))
vi.mock('next/link', () => ({ default: ({ children, ...props }: any) => React.createElement('a', props, children) }))
vi.mock('@/components/ConversationThread', () => ({ default: () => null }))
vi.mock('@/components/SlideUpPanel', () => ({ default: ({ isOpen, children }: any) => isOpen ? React.createElement('aside', { 'data-detail': true }, children) : null }))
vi.mock('@/lib/supabase-browser', () => ({ createClient: () => ({
  channel: () => {
    const channel = { on: (_event: any, _options: any, callback: any) => { state.refresh = callback; return channel }, subscribe: () => channel, unsubscribe: vi.fn() }
    return channel
  },
  from: (table: string) => {
    let payload: any
    const filters: Record<string, unknown> = {}
    const query: any = {
      select: () => query, order: () => query,
      eq: (key: string, value: unknown) => { filters[key] = value; return query },
      is: (key: string, value: unknown) => { filters[key] = value; return query },
      update: (value: any) => { payload = value; return query },
      range: async (start: number, end: number) => ({ data: state.rows.slice(start, end + 1).map(row => ({ ...row })), error: null }),
      maybeSingle: async () => {
        state.updates.push({ payload, filters })
        if (state.fail) return { data: null, error: { message: 'Database unavailable' } }
        const row = state.rows.find(row => row.id === filters.id && row.updated_at === filters.updated_at)
        if (state.stale || !row) return { data: null, error: null }
        Object.assign(row, payload)
        return { data: { ...row }, error: null }
      },
      then: (resolve: any) => {
        if (payload) {
          state.updates.push({ payload, filters })
          if (!state.fail) Object.assign(state.rows.find(row => row.id === filters.id), payload)
        }
        return Promise.resolve({ data: table === 'sms_templates' ? [] : null, error: state.fail ? { message: 'Database unavailable' } : null }).then(resolve)
      },
    }
    return query
  },
}) }))

import Page from '@/app/app/enquiries/page'
let root: TestRenderer.ReactTestRenderer | null = null
const row = (id: string, extra: any = {}) => ({
  id, enquiry_ref: `REF-${id}`, customer_name: `Customer ${id}`, enquiry_type: 'repair_quote',
  status: 'pending', customer_phone: '07123456789', customer_email: null,
  device_make: 'Apple', device_model: 'iPhone', repair_type: 'Screen',
  created_at: '2026-11-28T10:00:00Z', updated_at: '2026-11-29T10:00:00Z', quoted_price: 80,
  ...extra,
})
const text = (node: any): string => typeof node === 'string' ? node : (node?.children || []).map(text).join('')
const button = (label: string) => {
  const found = root!.root.findAllByType('button').find(node => text(node).includes(label) || String(node.props['aria-label'] || '').includes(label))
  if (!found) throw Error('Missing button: ' + label)
  return found
}
const ids = () => root!.root.findAllByType('article').map(node => node.props['data-enquiry-id'])
const click = async (label: string) => { await act(async () => { await button(label).props.onClick() }) }
const tile = (id: string) => root!.root.findAllByType('article').find(node => node.props['data-enquiry-id'] === id)!.findByType('button')
const open = async (id: string) => { await act(async () => tile(id).props.onClick({ preventDefault() {} })) }
const hold = async (id: string) => { await act(async () => { tile(id).props.onPointerDown({ button: 0, isPrimary: true, clientX: 0, clientY: 0 }); await vi.advanceTimersByTimeAsync(500) }) }
const mount = async () => { await act(async () => { root = TestRenderer.create(React.createElement(Page)) }) }

beforeEach(() => {
  vi.useFakeTimers()
  state.rows = [row('new'), row('accepted', { status: 'approved', proceed_with_repair: true }),
    row('waiting', { quote_sent_at: '2026-11-29T10:00:00Z' }),
    row('handled', { staff_handled_at: '2026-11-29T11:00:00Z' }),
    row('dismissed', { status: 'rejected' }), row('booked', { status: 'converted', converted_job_id: 'job' })]
  state.updates = []; state.fail = false; state.stale = false; state.refresh = null
  vi.stubGlobal('window', { location: { search: '' } })
  vi.stubGlobal('alert', vi.fn())
})
afterEach(() => { if (root) act(() => root!.unmount()); root = null; vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('enquiry inbox interactions', () => {
  it('lets staff correct a legacy message channel without changing its quote intent or handling', async () => {
    state.rows = [row('message', { enquiry_type: 'business', quote_source: null, intake_channel: null, help_type: 'Message for John' })]
    await mount(); await open('message'); await click('Edit details')
    await act(async () => root!.root.findByProps({ 'aria-label': 'Enquiry channel' }).props.onChange({ target: { value: 'phone' } }))
    await click('Save Changes')
    expect(state.rows[0].intake_channel).toBe('phone')
    expect(state.rows[0].quote_source).toBeNull()
    expect(state.rows[0].status).toBe('pending'); expect(state.rows[0].staff_handled_at).toBeUndefined()
    expect(text(root!.toJSON())).toContain('Phone message')
  })
  it('filters incoming type separately from channel without losing accepted phone quotes', async () => {
    state.rows = [row('message', { enquiry_type: 'business', quote_source: 'ai-desk-phone', help_type: 'Repair status query' }),
      row('phone-quote', { quote_source: 'ai-desk-quote-request', quoted_price: null }),
      row('website', { quote_source: 'instant_quote_form', quote_type: 'personalized', quoted_price: null }),
      row('accepted-phone', { status: 'approved', quote_source: 'ai-desk-phone' })]
    await mount()
    const filter = root!.root.findByProps({ 'aria-label': 'Filter enquiry stage' })
    expect(text(filter)).toContain('Phone calls (3)')
    expect(text(filter)).toContain('Phone messages (1)')
    expect(text(filter)).not.toContain('Text messages')
    await act(async () => filter.props.onChange({ target: { value: 'category:phone_message' } }))
    expect(ids()).toEqual(['message'])
    expect(text(root!.toJSON())).toContain('Phone message')
    await act(async () => filter.props.onChange({ target: { value: 'channel:phone' } }))
    expect(new Set(ids())).toEqual(new Set(['message', 'phone-quote', 'accepted-phone']))
    await act(async () => filter.props.onChange({ target: { value: 'category:personalised_quote' } }))
    expect(ids()).toEqual(['website'])
    await act(async () => filter.props.onChange({ target: { value: 'accepted' } }))
    expect(ids()).toEqual(['accepted-phone'])
  })
  it('opens on outstanding work and separates waiting and history', async () => {
    await mount()
    expect(ids()).toEqual(['accepted', 'new'])
    await click('Waiting')
    expect(ids()).toEqual(['waiting'])
    await click('History')
    expect(new Set(ids())).toEqual(new Set(['handled', 'dismissed', 'booked']))
  })
  it('moves dealt-with quotes out immediately, persists across reloads and preserves acceptance', async () => {
    await mount()
    await open('accepted'); await click('Mark dealt with')
    expect(ids()).toEqual(['new'])
    expect(state.rows.find(row => row.id === 'accepted')).toMatchObject({ status: 'approved', proceed_with_repair: true })
    expect(state.updates[0].payload).not.toHaveProperty('status')
    act(() => root!.unmount()); root = null
    await mount()
    expect(ids()).toEqual(['new'])
  })
  it('keeps records visible when saving fails or a new customer update wins the race', async () => {
    state.fail = true
    await mount()
    await open('accepted'); await click('Mark dealt with')
    expect(ids()).toContain('accepted')
    expect(text(root!.toJSON())).toContain('could not be updated or have new activity')
    expect(state.updates[0].filters.updated_at).toBe('2026-11-29T10:00:00Z')
    expect(state.rows[1].staff_handled_at).toBeUndefined()
  })
  it('detects a stale review without hiding a new reply', async () => {
    state.stale = true
    await mount()
    await open('accepted'); await click('Mark dealt with')
    expect(ids()).toContain('accepted')
    expect(state.rows[1].staff_handled_at).toBeUndefined()
  })
  it('can search history explicitly and return a handled quote to the inbox', async () => {
    await mount()
    await act(async () => root!.root.findByProps({ 'aria-label': 'Search enquiries by name, phone, device, repair or reference' }).props.onChange({ target: { value: 'Customer handled' } }))
    expect(ids()).toEqual([])
    await click('Search all enquiries')
    expect(ids()).toEqual(['handled'])
    await open('handled'); await click('Return to inbox')
    await click('To do')
    expect(ids()).toEqual(['handled'])
  })
  it('moves dismissed enquiries out and restores them without a deep link reopening the panel', async () => {
    ;(window as any).location.search = '?ref=REF-new'
    await mount()
    expect(root!.root.findAllByType('aside')).toHaveLength(1)
    await click('Dismiss Enquiry')
    expect(ids()).not.toContain('new')
    expect(root!.root.findAllByType('aside')).toHaveLength(0)
    await act(async () => state.refresh!())
    expect(root!.root.findAllByType('aside')).toHaveLength(0)
    await click('History')
    const archived = root!.root.findAllByType('article').find(node => node.props['data-enquiry-id'] === 'new')!
    await act(async () => archived.findAllByType('button')[0].props.onClick())
    await click('Restore Enquiry')
    await click('To do')
    expect(ids()).toContain('new')
  })
  it('shows one continuous grid and only enters bulk selection on a long press', async () => {
    state.rows = Array.from({ length: 65 }, (_, index) => row(`quote-${String(index).padStart(2, '0')}`))
    await mount()
    expect(ids()).toHaveLength(65)
    expect(root!.root.findAllByType('input').filter(node => node.props.type === 'checkbox')).toHaveLength(0)
    expect(root!.root.findAllByType('nav')).toHaveLength(0)
    expect(text(root!.toJSON())).not.toContain('Select all shown')
    await hold('quote-00')
    expect(text(root!.toJSON())).toContain('1 selected')
    await click('Select all shown'); await click('Dealt With')
    expect(state.updates).toHaveLength(65)
    expect(text(root!.toJSON())).not.toContain('Select all shown')
  })

  it('opens details on a normal tap and cancels bulk mode back to normal tapping', async () => {
    await mount(); await open('new')
    expect(root!.root.findAllByType('aside')).toHaveLength(1)
    // A separate mount represents closing the detail sheet.
    act(() => root!.unmount()); root = null
    await mount(); await hold('accepted')
    expect(root!.root.findAllByType('aside')).toHaveLength(0)
    await click('Cancel'); await open('new')
    expect(root!.root.findAllByType('aside')).toHaveLength(1)
  })

  it('saves internal notes without pretending to have replied or changing customer approval', async () => {
    await mount()
    const article = root!.root.findAllByType('article').find(node => node.props['data-enquiry-id'] === 'accepted')!
    await act(async () => article.findAllByType('button')[0].props.onClick())
    await act(async () => root!.root.findByProps({ placeholder: 'Add staff notes...' }).props.onChange({ target: { value: 'Need to check supplier stock' } }))
    await click('Save Notes')
    expect(state.updates[0].payload).toMatchObject({ staff_notes: 'Need to check supplier stock' })
    expect(state.updates[0].payload).not.toHaveProperty('status')
    expect(state.updates[0].payload).not.toHaveProperty('responded_at')
    expect(ids()).toContain('accepted')
  })
})
