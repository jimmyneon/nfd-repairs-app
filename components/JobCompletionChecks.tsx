'use client'
import { CheckCircle, Circle, Wallet, Clock } from 'lucide-react'
import RepairOutcomeSelector from './RepairOutcomeSelector'
import type { CompletionDraft } from '@/lib/job-completion-checks'
export default function JobCompletionChecks({
  status,
  value,
  onChange,
  alreadyPaid,
  error,
}: {
  status: string
  value: CompletionDraft
  onChange: (value: CompletionDraft) => void
  alreadyPaid?: boolean
  error?: string
}) {
  if (!['READY_TO_COLLECT', 'COLLECTED'].includes(status)) return null
  return (
    <fieldset className="mb-4 rounded-xl border-2 border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 p-4 space-y-3">
      <legend className="px-1 font-bold text-gray-900 dark:text-white">
        {status === 'COLLECTED'
          ? 'Check payment before collection'
          : 'Confirm the repair total'}
      </legend>
      <RepairOutcomeSelector
        value={value.outcome}
        onChange={(outcome) => onChange({ ...value, outcome })}
      />
      {!value.noCharge && (
        <label className="block text-sm font-semibold text-gray-900 dark:text-white">
          Repair total (£)
          <input
            type="number"
            inputMode="decimal"
            min="0.01"
            step="0.01"
            value={value.price}
            onChange={(e) => onChange({ ...value, price: e.target.value })}
            placeholder="Enter the full repair price"
            className="mt-1 w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 p-3 text-xl"
          />
          <span className="block mt-1 text-xs font-normal text-gray-600 dark:text-gray-300">
            The full job price, including any deposit already paid.
          </span>
        </label>
      )}
      <button
        type="button"
        aria-pressed={value.noCharge}
        onClick={() =>
          onChange({ ...value, noCharge: !value.noCharge, payment: '' })
        }
        className={`w-full h-14 flex items-center justify-center gap-2 rounded-xl px-3 text-sm font-bold transition-all ${value.noCharge ? 'bg-primary text-white shadow-sm' : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-600'}`}
      >
        {value.noCharge ? (
          <CheckCircle className="h-5 w-5 shrink-0" />
        ) : (
          <Circle className="h-5 w-5 shrink-0" />
        )}{' '}
        No charge for this repair
      </button>
      {value.noCharge && (
        <label className="block text-sm font-semibold text-gray-900 dark:text-white">
          Reason for no charge
          <input
            maxLength={200}
            value={value.noChargeReason}
            onChange={(e) =>
              onChange({ ...value, noChargeReason: e.target.value })
            }
            placeholder="For example, approved warranty work"
            className="mt-1 w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 p-3"
          />
        </label>
      )}
      {status === 'COLLECTED' && !value.noCharge && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-bold text-gray-900 dark:text-white mb-2">
            Has the full balance been paid?
          </legend>
          {alreadyPaid && (
            <p className="text-sm text-green-800 dark:text-green-200">
              This job is already marked paid in full. Please confirm you’ve
              checked.
            </p>
          )}
          <div
            role="group"
            aria-label="Payment received"
            className="flex gap-2"
          >
            <button
              type="button"
              aria-pressed={value.payment === 'paid'}
              onClick={() => onChange({ ...value, payment: 'paid' })}
              className={`h-14 flex flex-1 flex-col items-center justify-center gap-1 rounded-xl px-2 transition-all ${value.payment === 'paid' ? 'bg-primary text-white shadow-sm' : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-600'}`}
            >
              <Wallet className="h-5 w-5" />
              <span className="text-xs font-bold">
                {alreadyPaid ? 'Payment checked' : 'Paid in full'}
              </span>
            </button>
            {!alreadyPaid && (
              <button
                type="button"
                aria-pressed={value.payment === 'unpaid'}
                onClick={() => onChange({ ...value, payment: 'unpaid' })}
                className={`h-14 flex flex-1 flex-col items-center justify-center gap-1 rounded-xl px-2 transition-all ${value.payment === 'unpaid' ? 'bg-primary text-white shadow-sm' : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-600'}`}
              >
                <Clock className="h-5 w-5" />
                <span className="text-xs font-bold">Still unpaid</span>
              </button>
            )}
          </div>
          {value.payment === 'unpaid' && (
            <p className="text-xs text-amber-900 dark:text-amber-200">
              The device will be marked collected, and the balance will stay
              unpaid.
            </p>
          )}
        </fieldset>
      )}
      {error && (
        <p
          role="alert"
          className="text-sm font-semibold text-red-700 dark:text-red-300"
        >
          {error}
        </p>
      )}
    </fieldset>
  )
}
