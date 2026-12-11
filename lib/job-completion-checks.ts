export type CompletionDraft = {
  price: string
  noCharge: boolean
  noChargeReason: string
  payment: '' | 'paid' | 'unpaid'
  outcome: 'repaired' | 'unrepaired'
}
export const emptyCompletionDraft = (job: {
  price_total?: number | null
  quoted_price?: number | null
  repair_outcome?: 'repaired' | 'unrepaired' | null
}): CompletionDraft => ({
  price:
    Number(job.price_total) > 0
      ? String(job.price_total)
      : Number(job.quoted_price) > 0
        ? String(job.quoted_price)
        : '',
  noCharge: false,
  noChargeReason: '',
  payment: '',
  outcome: job.repair_outcome === 'unrepaired' ? 'unrepaired' : 'repaired',
})
export function completionChanges(
  job: { payment_received?: boolean },
  status: string,
  draft: CompletionDraft,
) {
  if (!['READY_TO_COLLECT', 'COLLECTED'].includes(status))
    return { patch: {} as Record<string, unknown>, error: '' }
  if (!['repaired', 'unrepaired'].includes(draft.outcome))
    return { patch: {}, error: 'Please choose Fixed or Not Fixed.' }
  const validPrice = /^\d+(\.\d{1,2})?$/.test(draft.price.trim())
  const price = draft.noCharge ? 0 : Number(draft.price)
  if (
    !draft.noCharge &&
    (!validPrice || !Number.isFinite(price) || price <= 0 || price > 100000)
  )
    return {
      patch: {},
      error: 'Please enter the repair total, or choose No charge.',
    }
  if (draft.noCharge && !draft.noChargeReason.trim())
    return { patch: {}, error: 'Please add a reason for the no-charge repair.' }
  if (status === 'COLLECTED' && !draft.noCharge && !draft.payment)
    return {
      patch: {},
      error: 'Please confirm whether the balance has been paid.',
    }
  if (
    status === 'COLLECTED' &&
    draft.payment === 'unpaid' &&
    job.payment_received
  )
    return {
      patch: {},
      error:
        'This job is already marked paid. Check its payment record before changing that.',
    }
  return {
    patch: {
      price_total: price,
      repair_outcome: draft.outcome,
      ...(draft.outcome === 'unrepaired' ? { skip_review_request: true } : {}),
      ...(status === 'COLLECTED' && (draft.noCharge || draft.payment === 'paid')
        ? { payment_received: true }
        : {}),
    },
    error: '',
  }
}
