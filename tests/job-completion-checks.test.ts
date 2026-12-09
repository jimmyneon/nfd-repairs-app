import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { describe, it, expect } from 'vitest'
import {
  completionChanges,
  emptyCompletionDraft,
  type CompletionDraft,
} from '@/lib/job-completion-checks'
import JobCompletionChecks from '@/components/JobCompletionChecks'
const ready: CompletionDraft = {
  price: '120.00',
  noCharge: false,
  noChargeReason: '',
  payment: '',
}
describe('mandatory repair completion checks', () => {
  it.each(['READY_TO_COLLECT', 'COLLECTED'])(
    'requires a real price before %s',
    (status) => {
      for (const price of ['', '0', '-1', '12abc', 'Infinity', '12.345'])
        expect(
          completionChanges({}, status, { ...ready, price }).error,
        ).toContain('repair total')
      expect(
        completionChanges({}, status, { ...ready, payment: 'paid' }).patch
          .price_total,
      ).toBe(120)
    },
  )
  it('allows an explicit, explained no-charge warranty repair', () => {
    expect(
      completionChanges({}, 'READY_TO_COLLECT', { ...ready, noCharge: true })
        .error,
    ).toContain('reason')
    expect(
      completionChanges({}, 'READY_TO_COLLECT', {
        ...ready,
        noCharge: true,
        noChargeReason: 'Warranty',
      }).patch.price_total,
    ).toBe(0)
  })
  it('requires a payment choice before collection and preserves unpaid balances', () => {
    expect(completionChanges({}, 'COLLECTED', ready).error).toContain('balance')
    expect(
      completionChanges({}, 'COLLECTED', { ...ready, payment: 'paid' }).patch
        .payment_received,
    ).toBe(true)
    expect(
      completionChanges({}, 'COLLECTED', { ...ready, payment: 'unpaid' }).patch,
    ).not.toHaveProperty('payment_received')
    expect(
      completionChanges({ payment_received: true }, 'COLLECTED', {
        ...ready,
        payment: 'unpaid',
      }).error,
    ).toContain('already marked paid')
  })
  it('settles an explicitly free collection without inventing a cash payment', () => {
    expect(
      completionChanges({}, 'COLLECTED', {
        ...ready,
        noCharge: true,
        noChargeReason: 'Approved warranty work',
      }).patch,
    ).toEqual({ price_total: 0, payment_received: true })
  })
  it('does not interfere with other statuses or auto-fill missing prices', () => {
    expect(emptyCompletionDraft({ price_total: 0 }).price).toBe('')
    expect(
      completionChanges({}, 'IN_REPAIR', emptyCompletionDraft({})),
    ).toEqual({ patch: {}, error: '' })
  })
  it('shows price and payment controls together, without preselecting a payment answer', () => {
    let value = emptyCompletionDraft({ price_total: 80 }),
      root: TestRenderer.ReactTestRenderer
    const render = () =>
      React.createElement(JobCompletionChecks, {
        status: 'COLLECTED',
        value,
        onChange: (next: CompletionDraft) => {
          value = next
          root.update(render())
        },
      })
    act(() => {
      root = TestRenderer.create(render())
    })
    expect(root!.root.findByProps({ type: 'number' }).props.value).toBe('80')
    expect(
      root!.root
        .findByProps({ 'aria-label': 'Payment received' })
        .findAllByType('button')
        .every((button) => !button.props['aria-pressed']),
    ).toBe(true)
    act(() => root!.root.findByProps({ 'aria-label': 'Payment received' }).findAllByType('button')[0].props.onClick())
    expect(value.payment).toBe('paid')
    act(() => root!.unmount())
  })
})
