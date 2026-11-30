import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { alertDismissalId, RepairListAlert } from '@/lib/repair-list-alerts'
vi.mock('next/link', () => ({ default: ({ children, ...props }: any) => React.createElement('a', props, children) }))
import RepairListUpdates from '@/components/RepairListUpdates'

const alert = (id: string, revision = 'v1', urgent = false): RepairListAlert => ({ id: `enquiry:${id}`, revision, title: `Quote ${id}`, detail: 'Customer update', href: '/app/enquiries', tone: 'purple', order: 1, urgent })
let root: TestRenderer.ReactTestRenderer
let saved: Set<string>
let listeners: Record<string, () => void>
const fetchMock = vi.fn()
const text = (node: any): string => typeof node === 'string' ? node : (node?.children || []).map(text).join('')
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

describe('compact repair list updates', () => {
  it('starts collapsed and shows only four rows when expanded', async () => {
    await mount(['one', 'two', 'three', 'four', 'five'].map(id => alert(id)))
    expect(content()).toContain('Updates · 5 new'); expect(content()).not.toContain('Quote one')
    await click('Updates · 5 new')
    expect(content()).toContain('Quote one'); expect(content()).not.toContain('Quote five')
    await click('Show all 5 updates'); expect(content()).toContain('Quote five')
  })
  it('persists a dismissal after remount and can restore it', async () => {
    await mount(); await click('Updates · 1 new'); await click('Dismiss Quote one')
    expect(content()).toContain('Updates · 0 new'); expect(saved.has(alertDismissalId(alert('one')))).toBe(true)
    act(() => root.unmount()); await mount()
    expect(content()).toContain('Updates · 0 new')
    await click('Show dismissed (1)'); await click('Restore Quote one')
    expect(content()).toContain('Updates · 1 new')
  })
  it('shows new activity for a previously dismissed enquiry', async () => {
    saved.add(alertDismissalId(alert('one')))
    await mount(); expect(content()).toContain('Updates · 0 new')
    await act(async () => root.update(React.createElement(RepairListUpdates, { alerts: [alert('one', 'new-reply')] })))
    expect(content()).toContain('Updates · 1 new')
  })
  it('clears only the captured updates, leaving a new update that arrives while saving', async () => {
    await mount(); await click('Updates · 1 new')
    let finish: (value: any) => void = () => {}
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    act(() => { button('Dismiss all 1 current updates').props.onClick() })
    await act(async () => root.update(React.createElement(RepairListUpdates, { alerts: [alert('one'), alert('two')] })))
    await act(async () => finish({ ok: true }))
    expect(content()).toContain('Updates · 1 new'); expect(content()).toContain('Quote two')
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).ids).toEqual([alertDismissalId(alert('one'))])
  })
  it('supports undo without removing a newer event version', async () => {
    await mount(); await click('Updates · 1 new'); await click('Dismiss Quote one')
    await act(async () => root.update(React.createElement(RepairListUpdates, { alerts: [alert('one', 'new-reply')] })))
    await click('Undo')
    expect(content()).toContain('Updates · 1 new')
    expect(saved.size).toBe(0)
  })
  it('keeps customer arrivals visible when the other updates are collapsed', async () => {
    await mount([alert('arrival', 'v1', true), alert('other')])
    expect(content()).toContain('Quote arrival'); expect(content()).not.toContain('Quote other')
    await click('Dismiss Quote arrival'); expect(content()).not.toContain('Dismiss Quote arrival')
  })
  it('does not pretend a failed dismissal succeeded', async () => {
    await mount(); await click('Updates · 1 new')
    fetchMock.mockResolvedValueOnce({ ok: false })
    await click('Dismiss Quote one')
    expect(content()).toContain('Updates · 1 new'); expect(content()).toContain('Could not dismiss')
  })
  it('ignores a stale background read after a dismissal', async () => {
    await mount(); await click('Updates · 1 new')
    let finish: (value: any) => void = () => {}
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    act(() => listeners.focus())
    await click('Dismiss Quote one')
    await act(async () => finish({ ok: true, json: async () => ({ ids: [] }) }))
    expect(content()).toContain('Updates · 0 new')
  })
})
