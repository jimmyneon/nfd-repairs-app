import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import RepairPriceSuggestions from '@/components/RepairPriceSuggestions'

const props = { deviceType: 'phone', make: 'Apple', model: 'iPhone 12', issue: 'Screen Replacement', onAccept: vi.fn() }
const data = { website: [{ id: 'lcd', label: 'Budget LCD', price: 70, detail: 'Screen replacement' }, { id: 'oled', label: 'Premium OLED', price: 105, detail: 'Screen replacement' }, { id: 'quote', label: 'Genuine display', price: null, detail: 'Quote required' }], history: [{ id: 'old', label: 'Screen', price: 80, count: 2, lastUsed: '2026-11-01', detail: 'Previous job price' }], websiteUnavailable: false, historyUnavailable: false }
let root: TestRenderer.ReactTestRenderer
const fetchMock = vi.fn()
const content = () => JSON.stringify(root.toJSON())
const mount = async (p = props) => { await act(async () => { root = TestRenderer.create(React.createElement(RepairPriceSuggestions, p)) }) }
const advance = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(450) }) }

beforeEach(() => { vi.useFakeTimers(); props.onAccept.mockClear(); fetchMock.mockReset(); fetchMock.mockResolvedValue({ ok: true, json: async () => data }); vi.stubGlobal('fetch', fetchMock) })
afterEach(() => { if (root) act(() => root.unmount()); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('price suggestion controls', () => {
  it('shows title and price without descriptions, usage counts or last-used dates', async () => {
    await mount(); await advance()
    expect(content()).toContain('Premium OLED'); expect(content()).toContain('£105.00')
    expect(content()).not.toContain('Screen replacement'); expect(content()).not.toContain('Previous job price')
    expect(content()).not.toContain('Last used'); expect(content()).not.toContain('Choose a price below')
    expect(props.onAccept).not.toHaveBeenCalled()
  })
  it('refreshes on return to the form and on request without accepting a price', async () => {
    const listeners = new Map<string, () => void>()
    vi.stubGlobal('window', { addEventListener: (name: string, fn: () => void) => listeners.set(name, fn), removeEventListener: (name: string) => listeners.delete(name) })
    await mount(); await advance()
    await act(async () => listeners.get('focus')!()); await advance()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await act(async () => root.root.findByProps({ 'aria-label': 'Refresh prices' }).props.onClick()); await advance()
    expect(fetchMock).toHaveBeenCalledTimes(3); expect(props.onAccept).not.toHaveBeenCalled()
    act(() => root.unmount()); expect(listeners.has('focus')).toBe(false)
  })
  it('looks up automatically but only passes a price back after an explicit acceptance', async () => {
    await mount(); await advance()
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(props.onAccept).not.toHaveBeenCalled()
    expect(content()).toContain('Premium OLED')
    const choices = root.root.findAllByType('button').filter(x => String(x.props['aria-label']).startsWith('Use '))
    expect(choices).toHaveLength(3)
    await act(async () => choices[1].props.onClick())
    expect(props.onAccept).toHaveBeenCalledOnce()
    expect(props.onAccept).toHaveBeenCalledWith('105')
  })
  it('does not request prices for a bare prefix', async () => {
    await mount({ ...props, model: 'iPhone ' }); await advance()
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('hides old suggestions immediately when the model changes', async () => {
    await mount(); await advance(); expect(content()).toContain('Budget LCD')
    await act(async () => root.update(React.createElement(RepairPriceSuggestions, { ...props, model: 'iPhone 13' })))
    expect(content()).not.toContain('Budget LCD')
    expect(content()).toContain('Checking website')
    expect(props.onAccept).not.toHaveBeenCalled()
  })
  it('ignores a late response for the previous model', async () => {
    let resolve: (value: any) => void = () => {}
    fetchMock.mockImplementationOnce(() => new Promise(r => { resolve = r }))
    await mount(); await advance()
    await act(async () => root.update(React.createElement(RepairPriceSuggestions, { ...props, model: 'iPhone 13' })))
    await act(async () => resolve({ ok: true, json: async () => data }))
    expect(content()).not.toContain('Budget LCD')
  })
  it('keeps history available when the website fails', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ...data, website: [], websiteUnavailable: true }) })
    await mount(); await advance()
    expect(content()).toContain('Website prices are temporarily unavailable')
    expect(content()).toContain('Screen')
    expect(content()).not.toContain('Previous job price')
    expect(props.onAccept).not.toHaveBeenCalled()
  })
  it('handles lookup failure and retries without changing the price', async () => {
    fetchMock.mockRejectedValueOnce(new Error('Offline'))
    await mount(); await advance()
    expect(content()).toContain('You can still enter your own price')
    await act(async () => root.root.findAllByType('button').find(b => b.children.includes('Try again'))!.props.onClick()); await advance()
    expect(content()).toContain('Budget LCD')
    expect(props.onAccept).not.toHaveBeenCalled()
  })
})
