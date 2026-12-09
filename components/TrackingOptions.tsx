'use client'
import { useState, type ReactNode } from 'react'
import { ChevronDown, ChevronUp, MoreHorizontal } from 'lucide-react'

export const optionRowClass =
  'w-full min-h-[56px] flex items-center justify-between gap-3 px-5 py-4 text-left text-sm font-semibold text-gray-900 dark:text-white hover:bg-gray-50 dark:hover:bg-gray-700/50'

export function TrackingOption({
  title,
  children,
  visible = true,
}: {
  title: string
  children: ReactNode
  visible?: boolean
}) {
  const [open, setOpen] = useState(false)
  return (
    <section hidden={!visible}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={optionRowClass}
      >
        <span>{title}</span>
        {open ? (
          <ChevronUp className="h-4 w-4 text-gray-400" />
        ) : (
          <ChevronDown className="h-4 w-4 text-gray-400" />
        )}
      </button>
      <div hidden={!open} className="px-5 pb-5">
        {children}
      </div>
    </section>
  )
}

export default function TrackingOptions({
  open,
  onToggle,
  children,
}: {
  open: boolean
  onToggle: () => void
  children: ReactNode
}) {
  return (
    <section
      aria-label="Repair options"
      className="overflow-hidden rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-sm"
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls="tracking-options"
        className="w-full min-h-[64px] flex items-center justify-between gap-3 p-5 text-left text-gray-900 dark:text-white hover:bg-gray-50 dark:hover:bg-gray-700/50"
      >
        <span className="flex items-center gap-3">
          <MoreHorizontal className="h-5 w-5 text-primary" />
          <span>
            <span className="block font-bold">More options</span>
            <span className="block mt-1 text-xs text-gray-500 dark:text-gray-400">
              Documents, contact details and repair history
            </span>
          </span>
        </span>
        {open ? (
          <ChevronUp className="h-5 w-5 text-gray-400" />
        ) : (
          <ChevronDown className="h-5 w-5 text-gray-400" />
        )}
      </button>
      <div
        id="tracking-options"
        hidden={!open}
        className="divide-y divide-gray-100 dark:divide-gray-700 border-t border-gray-100 dark:border-gray-700"
      >
        {children}
      </div>
    </section>
  )
}
