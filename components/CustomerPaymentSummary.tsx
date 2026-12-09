'use client'
import { useEffect, useState } from 'react'
import { repairPaymentLink } from '@/lib/utils'
export type TrackingPayment = {
  total_pence: number
  paid_pence: number
  deposit_due_pence: number
  balance_due_pence: number
  fully_paid: boolean
  can_pay: boolean
}
const pounds = (value: number) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(
    value / 100,
  )
export default function CustomerPaymentSummary({
  token,
  onPayment,
  embedded = false,
  onAvailableChange,
  collection = false,
  refreshKey = 0,
}: {
  token: string
  embedded?: boolean
  collection?: boolean
  refreshKey?: number
  onAvailableChange?: (available: boolean) => void
  onPayment?: (payment: TrackingPayment) => void
}) {
  const [payment, setPayment] = useState<TrackingPayment | null>(null),
    [error, setError] = useState(false)
  useEffect(() => {
    let active = true
    const load = () =>
      fetch(`/api/payments/due?token=${encodeURIComponent(token)}`, {
        cache: 'no-store',
      })
        .then(async (response) => {
          if (!response.ok) throw new Error()
          return response.json()
        })
        .then((data) => {
          if (active) {
            setPayment(data)
            onPayment?.(data)
            setError(false)
          }
        })
        .catch(() => {
          if (active) setError(true)
        })
    load()
    const timer = setInterval(load, 30000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [token, onPayment, refreshKey])
  useEffect(() => {
    onAvailableChange?.(!!error || !!(payment && payment.total_pence > 0))
  }, [error, payment, onAvailableChange])
  if (error)
    return (
      <p
        role="status"
        className="mt-3 text-xs text-gray-500 dark:text-gray-400"
      >
        Payment details are temporarily unavailable. Please refresh or text us
        if you need a hand.
      </p>
    )
  if (!payment || !(payment.total_pence > 0)) return null
  return (
    <div
      className={
        embedded
          ? 'text-sm'
          : 'mt-4 border-t border-gray-200 dark:border-gray-700 pt-4 text-sm'
      }
      aria-label="Repair payment"
    >
      <div className="flex justify-between gap-3 text-gray-900 dark:text-white">
        <span>Repair total</span>
        <span className="font-bold">{pounds(payment.total_pence)}</span>
      </div>
      {payment.fully_paid ? (
        <p className="mt-2 font-semibold text-green-700 dark:text-green-300">
          Paid in full — thank you.
        </p>
      ) : (
        <>
          {payment.paid_pence > 0 && (
            <p className="mt-2 text-gray-600 dark:text-gray-300">
              {pounds(payment.paid_pence)} already paid ·{' '}
              {pounds(payment.balance_due_pence)} remaining
            </p>
          )}
          {payment.can_pay && (
            <>
              <a
                href={repairPaymentLink({ tracking_token: token })}
                className={
                  collection
                    ? 'mt-3 block rounded-xl bg-primary px-5 py-4 text-center text-lg font-bold text-white hover:bg-primary-dark'
                    : 'mt-3 block rounded-xl border-2 border-primary px-4 py-3 text-center font-bold text-primary hover:bg-primary/5'
                }
              >
                {payment.deposit_due_pence > 0
                  ? 'Choose deposit or full payment'
                  : collection
                    ? 'Pay before collecting'
                    : 'Pay online with card or eligible Klarna'}
              </a>
              {collection && (
                <p className="mt-2 text-xs text-gray-500 dark:text-gray-400 text-center">
                  Pay online by card, or choose Klarna if eligible. You can also
                  pay in the shop.
                </p>
              )}
            </>
          )}
        </>
      )}
    </div>
  )
}
