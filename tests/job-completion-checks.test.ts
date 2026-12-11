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
  outcome: 'repaired',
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
    ).toEqual({
      price_total: 0,
      payment_received: true,
      repair_outcome: 'repaired',
    })
  })
  it('does not ask for the price again when it is already set', () => {
    expect(emptyCompletionDraft({ price_total: 80 }).price).toBe('80')
    expect(
      emptyCompletionDraft({ price_total: 0, quoted_price: 45 }).price,
    ).toBe('45')
    let root: TestRenderer.ReactTestRenderer
    act(() => {
      root = TestRenderer.create(
        React.createElement(JobCompletionChecks, {
          status: 'COLLECTED',
          value: emptyCompletionDraft({ price_total: 80 }),
          onChange: () => {},
          priceSet: true,
        }),
      )
    })
    // Price already entered → confirmed line, not another input to fill in
    expect(root!.root.findAllByProps({ type: 'number' })).toHaveLength(0)
    const texts = root!.root
      .findAllByType('p')
      .map((p) => p.children.join(''))
    expect(texts.some((t) => t.includes('Repair total: £80.00'))).toBe(true)
    act(() => root!.unmount())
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
    act(() =>
      root!.root
        .findByProps({ 'aria-label': 'Payment received' })
        .findAllByType('button')[0]
        .props.onClick(),
    )
    expect(value.payment).toBe('paid')
    act(() => root!.unmount())
  })
})

it('keeps Not Fixed selected from ready to collection and disables review requests', () => {
  const value = { ...ready, outcome: 'unrepaired' as const }
  expect(completionChanges({}, 'READY_TO_COLLECT', value).patch).toMatchObject({
    repair_outcome: 'unrepaired',
    skip_review_request: true,
  })
  expect(emptyCompletionDraft({ repair_outcome: 'unrepaired' }).outcome).toBe(
    'unrepaired',
  )
  expect(
    completionChanges({}, 'COLLECTED', { ...value, payment: 'paid' }).patch,
  ).toMatchObject({ repair_outcome: 'unrepaired' })
})
it('offers the same outcome controls before ready and collected, preserving the selection', () => {
  for (const status of ['READY_TO_COLLECT', 'COLLECTED']) {
    let value = emptyCompletionDraft({ price_total: 80 })
    let root: TestRenderer.ReactTestRenderer
    const render = () =>
      React.createElement(JobCompletionChecks, {
        status,
        value,
        onChange: (next: CompletionDraft) => {
          value = next
          root.update(render())
        },
      })
    act(() => {
      root = TestRenderer.create(render())
    })
    const buttons = root!.root
      .findByProps({ 'aria-label': 'Repair outcome' })
      .findAllByType('button')
    act(() => buttons[1].props.onClick())
    expect(value.outcome).toBe('unrepaired')
    expect(buttons[1].props['aria-pressed']).toBe(true)
    act(() => root!.unmount())
  }
})
