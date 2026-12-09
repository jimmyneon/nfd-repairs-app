'use client'
import { useState } from 'react'
import {
  Users,
  ChevronDown,
  ChevronUp,
  Smartphone,
  User,
  ArrowRight,
} from 'lucide-react'
import ProgressContactForm from './ProgressContactForm'
import BookingDetailsForm, {
  type BookingChangeResult,
} from './BookingDetailsForm'
export default function CustomerRepairContact({
  token,
  allowAdd = true,
  onBookingChanged,
  compact = false,
}: {
  token: string
  allowAdd?: boolean
  compact?: boolean
  onBookingChanged?: (result: BookingChangeResult) => void
}) {
  const [open, setOpen] = useState(false),
    [choice, setChoice] = useState<'updates' | 'details' | 'transfer' | null>(
      null,
    )
  const choices = [
    {
      key: 'updates' as const,
      title: allowAdd
        ? 'Add another number for updates'
        : 'Manage extra update numbers',
      detail: 'Keep someone else in the loop.',
      icon: Smartphone,
    },
    {
      key: 'details' as const,
      title: 'Change my details',
      detail: 'Correct a name or change your main number.',
      icon: User,
    },
    {
      key: 'transfer' as const,
      title: 'Put the booking in someone else’s name',
      detail: 'Hand this repair booking over to them.',
      icon: ArrowRight,
    },
  ]
  return (
    <section
      className={
        compact
          ? 'text-gray-900 dark:text-white'
          : 'rounded-2xl border-2 border-gray-100 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-lg text-gray-900 dark:text-white'
      }
      aria-label="Contact details and updates"
    >
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-3 p-5 text-left hover:bg-gray-50 dark:hover:bg-gray-700/50 rounded-2xl"
      >
        <span className="flex items-center gap-3">
          <Users className="h-5 w-5 shrink-0 text-primary" />
          <span className="font-bold">
            {compact
              ? 'Contact details and updates'
              : 'Who should we keep in the loop?'}
          </span>
        </span>
        {open ? (
          <ChevronUp className="h-5 w-5 text-gray-400" />
        ) : (
          <ChevronDown className="h-5 w-5 text-gray-400" />
        )}
      </button>
      {open && (
        <div className="px-5 pb-5 space-y-4">
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Manage the contact details for this repair. We’ll check changes with
            a text code to the number already on your booking.
          </p>
          <div className="space-y-2">
            {choices.map((item) => (
              <button
                key={item.key}
                type="button"
                aria-pressed={choice === item.key}
                onClick={() => setChoice(item.key)}
                className={`flex w-full items-center gap-3 rounded-xl border-2 p-3 text-left ${choice === item.key ? 'border-primary bg-primary/5' : 'border-gray-100 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/20'}`}
              >
                <item.icon className="h-5 w-5 shrink-0 text-primary" />
                <span>
                  <span className="block font-bold text-sm">{item.title}</span>
                  <span className="block text-xs text-gray-500 dark:text-gray-400 mt-1">
                    {item.detail}
                  </span>
                </span>
              </button>
            ))}
          </div>
          {choice === 'updates' && (
            <ProgressContactForm token={token} allowAdd={allowAdd} />
          )}
          {(choice === 'details' || choice === 'transfer') && (
            <BookingDetailsForm
              key={choice}
              token={token}
              transfer={choice === 'transfer'}
              onComplete={onBookingChanged}
            />
          )}
        </div>
      )}
    </section>
  )
}
