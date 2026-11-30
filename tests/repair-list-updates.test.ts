import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { alertDismissalId, RepairListAlert } from '@/lib/repair-list-alerts'
vi.mock('next/link', () => ({ default: ({ children, ...props }: any) => React.createElement('a', props, children) }))
vi.mock('@/components/SlideUpPanel', () => ({ default: ({ isOpen, children, onClose }: any) => isOpen
  ? React.createElement('aside', {}, React.createElement('button', { onClick: onClose }, 'Close updates'), children) : null }))
import RepairListUpdates from '@/components/RepairListUpdates'

const alert = (id: string, revision = 'v1', urgent = false): RepairListAlert => ({ id: `enquiry:${id}`, revision, title: `Quote ${id}`, detail: 'Customer update', href: '/app/enquiries', tone: 'purple', order: 1, urgent })
let root: TestRenderer.ReactTestRenderer
let saved: Set<string>
let listeners: Record<string, () => void>
const fetchMock = vi.fn()
const text = (node: any): string => typeof node === 'string' ? node : (Array.isArray(node) ? node : node?.children || []).map(text).join('')
const content = () => text(root.toJSON())
const button = (label: string) => root.root.findAllByType('button').find(node => text(node) === label || node.props['aria-label'] === label)!
const click = async (label: string) => { const found = button(label); if (!found) throw Error('Missing button: ' + label); await act(async () => found.props.onClick()) }
const mount = async (alerts = [alert('one')]) => { await act(async () => { root = TestRenderer.create(React.createElement(RepairListUpdates, { alerts })) }) }
beforeEach(() => {
  saved = new Set(); listeners = {}; fetchMock.mockReset()
  fetchMock.mockImplementation(async (_url, options = {}) => {
    const ids: string[] = options.body ? JSON.parse(options.body).ids : []
    ids.forEach(id => options.method === 'DELETE' ? saved.delete(id) : saved.add(id))
    return { ok: true, json: async () => ({ ids: [...saved] }) }
  })
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('window', { addEventListener: (name: string, callback: () => void) => { listeners[name] = callback }, removeEventListener: vi.fn() })
})
afterEach(() => { if (root) act(() => root.unmount()); vi.unstubAllGlobals() })

describe('toolbar updates and slide-up panel', () => {
  it('occupies only one toolbar button until opened, with no separate card', async () => {
    await mount(Array.from({ length: 9 }, (_, i) => alert(String(i))))
    expect(root.root.findAllByType('button')).toHaveLength(1)
    expect(root.root.findAllByType('aside')).toHaveLength(0)
    await click('Updates · 9 new')
    expect(content()).toContain('Quote 0'); expect(content()).not.toContain('Quote 8')
    await click('Show all 9 updates'); expect(content()).toContain('Quote 8')
    await click('Close updates')
    expect(root.root.findAllByType('button')).toHaveLength(1)
  })
  it('closes after the last dismissal without leaving an empty card or message', async () => {
    await mount(); await click('Updates · 1 new'); await click('Dismiss Quote one')
    expect(root.root.findAllByType('aside')).toHaveLength(0)
    expect(root.root.findAllByType('button')).toHaveLength(1)
    expect(button('Updates · 0 new')).toBeTruthy()
    expect(content()).not.toContain('dismissed')
    expect(saved.has(alertDismissalId(alert('one')))).toBe(true)
  })
  it('persists dismissal after remount and restores it inside the panel', async () => {
    saved.add(alertDismissalId(alert('one')))
    await mount(); expect(button('Updates · 0 new')).toBeTruthy()
    await click('Updates · 0 new'); await click('Dismissed (1)'); await click('Restore Quote one')
    expect(button('Updates · 1 new')).toBeTruthy()
    await click('New (1)'); expect(content()).toContain('Quote one')
  })
  it('shows a badge for new activity without automatically opening a panel', async () => {
    saved.add(alertDismissalId(alert('one')))
    await mount()
    await act(async () => root.update(React.createElement(RepairListUpdates, { alerts: [alert('one', 'new-reply')] })))
    expect(button('Updates · 1 new')).toBeTruthy()
    expect(root.root.findAllByType('aside')).toHaveLength(0)
  })
  it('clears only the captured updates when a new one arrives during saving', async () => {
    await mount(); await click('Updates · 1 new')
    let finish: (value: any) => void = () => {}
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    act(() => { button('Dismiss all').props.onClick() })
    await act(async () => root.update(React.createElement(RepairListUpdates, { alerts: [alert('one'), alert('two')] })))
    await act(async () => finish({ ok: true }))
    expect(button('Updates · 1 new')).toBeTruthy(); expect(content()).toContain('Quote two')
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).ids).toEqual([alertDismissalId(alert('one'))])
  })
  it('keeps undo inside the panel and does not hide a newer event version', async () => {
    await mount(); await click('Updates · 1 new'); await click('Dismiss Quote one')
    expect(content()).not.toContain('Undo')
    await act(async () => root.update(React.createElement(RepairListUpdates, { alerts: [alert('one', 'new-reply')] })))
    await click('Updates · 1 new'); await click('Undo last dismissal')
    expect(button('Updates · 1 new')).toBeTruthy(); expect(saved.size).toBe(0)
  })
  it('indicates a customer arrival and keeps bulk clearing separate from arrivals', async () => {
    await mount([alert('arrival', 'v1', true), alert('other')])
    expect(button('Updates · 2 new').props.className).toContain('bg-green-600')
    await click('Updates · 2 new'); await click('Dismiss other updates')
    expect(content()).toContain('Quote arrival'); expect(content()).not.toContain('Quote other')
    await click('Dismiss Quote arrival')
    expect(root.root.findAllByType('aside')).toHaveLength(0)
  })
  it('keeps failed dismissals visible with a retry', async () => {
    await mount(); await click('Updates · 1 new'); fetchMock.mockResolvedValueOnce({ ok: false })
    await click('Dismiss Quote one')
    expect(button('Updates · 1 new')).toBeTruthy(); expect(content()).toContain('Could not dismiss')
  })
  it('ignores a stale background read after dismissal', async () => {
    await mount(); await click('Updates · 1 new')
    let finish: (value: any) => void = () => {}
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    act(() => listeners.focus())
    await click('Dismiss Quote one')
    await act(async () => finish({ ok: true, json: async () => ({ ids: [] }) }))
    expect(button('Updates · 0 new')).toBeTruthy()
    expect(root.root.findAllByType('aside')).toHaveLength(0)
  })
})
