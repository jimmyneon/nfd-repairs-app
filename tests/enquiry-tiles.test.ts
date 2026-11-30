import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import EnquiryInboxList from '@/components/EnquiryInboxList'
const enquiry = { id: 'one', enquiry_ref: 'ENQ-1', enquiry_type: 'repair_quote', customer_name: 'Customer', status: 'pending', created_at: '2026-11-30', device_model: 'iPhone 12', repair_type: 'Screen', quoted_price: 80 }
let root: TestRenderer.ReactTestRenderer
const onOpen = vi.fn(), onSelect = vi.fn()
const mount = (selectedIds = new Set<string>()) => act(() => { root = TestRenderer.create(React.createElement(EnquiryInboxList, { enquiries: [enquiry], selectedIds, busy: false, onOpen, onSelect, summary: () => 'iPhone 12', stage: () => 'Quote needed' })) })
const tile = () => root.root.findByType('button')
const event = () => ({ preventDefault: vi.fn(), button: 0, isPrimary: true, clientX: 0, clientY: 0 })
beforeEach(() => { vi.useFakeTimers(); onOpen.mockClear(); onSelect.mockClear() })
afterEach(() => { if (root) act(() => root.unmount()); vi.clearAllTimers(); vi.useRealTimers() })
describe('square enquiry tile gestures', () => {
  it('opens details on a tap with no bulk controls', () => {
    mount(); const e = event()
    act(() => { tile().props.onPointerDown(e); tile().props.onPointerUp(e); tile().props.onClick(e) })
    expect(onOpen).toHaveBeenCalledWith(enquiry); expect(onSelect).not.toHaveBeenCalled()
    expect(tile().props['aria-pressed']).toBeUndefined()
    expect(root.root.findByType('article').props.className).toContain('aspect-square')
  })
  it('selects on a hold and suppresses the resulting click', () => {
    mount(); const e = event()
    act(() => { tile().props.onPointerDown(e); vi.advanceTimersByTime(500); tile().props.onPointerUp(e); tile().props.onClick(e) })
    expect(onSelect).toHaveBeenCalledTimes(1); expect(onSelect).toHaveBeenCalledWith('one'); expect(onOpen).not.toHaveBeenCalled()
  })
  it('cancels a hold when scrolling and does not open a tile accidentally', () => {
    mount(); const e = event()
    act(() => { tile().props.onPointerDown(e); tile().props.onPointerMove({ ...e, clientY: 30 }); vi.advanceTimersByTime(600); tile().props.onPointerUp(e); tile().props.onClick(e) })
    expect(onSelect).not.toHaveBeenCalled(); expect(onOpen).not.toHaveBeenCalled()
  })
  it('lets taps toggle selections once selection mode has been entered', () => {
    mount(new Set(['one'])); act(() => tile().props.onClick(event()))
    expect(onSelect).toHaveBeenCalledWith('one'); expect(onOpen).not.toHaveBeenCalled()
    expect(tile().props['aria-pressed']).toBe(true)
  })
  it('supports right click and keyboard selection', () => {
    mount(); act(() => tile().props.onContextMenu(event()))
    expect(onSelect).toHaveBeenCalledWith('one')
    onSelect.mockClear(); act(() => tile().props.onKeyDown({ ...event(), key: ' ', shiftKey: true }))
    expect(onSelect).toHaveBeenCalledWith('one')
  })
  it('cleans up a pending hold on unmount', () => {
    mount(); act(() => tile().props.onPointerDown(event())); act(() => root.unmount()); act(() => vi.advanceTimersByTime(600))
    expect(onSelect).not.toHaveBeenCalled()
  })
})
