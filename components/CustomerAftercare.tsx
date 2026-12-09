'use client'
import { useEffect, useRef, useState } from 'react'
import {
  ShieldCheck,
  MessageSquare,
  Star,
  ChevronDown,
  ChevronUp,
} from 'lucide-react'
import { TrackingOption, optionRowClass } from './TrackingOptions'
import { SHOP_INFO } from '@/lib/constants'

export default function CustomerAftercare({
  token,
  compact = false,
  openRequest = 0,
}: {
  token: string
  compact?: boolean
  openRequest?: number
}) {
  const [available, setAvailable] = useState(true)
  const [links, setLinks] = useState<{ label: string; url: string }[]>([])
  const [open, setOpen] = useState(false)
  const [description, setDescription] = useState(''),
    [started, setStarted] = useState(''),
    [tried, setTried] = useState('')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [ticketRef, setTicketRef] = useState('')
  const requestId = useRef('')
  useEffect(() => {
    const controller = new AbortController()
    fetch(`/api/tracking/${token}/aftercare`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return
        const data = await response.json()
        if (!controller.signal.aborted) {
          setAvailable(data.available)
          setLinks(data.reviewLinks || [])
        }
      })
      .catch(() => {})
    return () => controller.abort()
  }, [token])
  useEffect(() => {
    if (!openRequest) return
    setOpen(true)
    const timer = setTimeout(() => {
      if (typeof document !== 'undefined')
        document
          .getElementById?.('aftercare-options')
          ?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
    }, 0)
    return () => clearTimeout(timer)
  }, [openRequest])
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    if (!requestId.current) requestId.current = crypto.randomUUID()
    try {
      const response = await fetch(`/api/tracking/${token}/aftercare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          description,
          started,
          tried,
          requestId: requestId.current,
        }),
      })
      const data = await response.json()
      if (!response.ok)
        throw new Error(data.error || 'Could not send your message')
      setTicketRef(data.ticketRef)
    } catch (e: any) {
      setError(e.message || 'Please try again or text us.')
    } finally {
      setBusy(false)
    }
  }
  if (!available) return null
  const inputClass =
    'mt-1 w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-3 py-3 text-gray-900 dark:text-white'
  const reviews =
    links.length > 0 ? (
      <div className="border-t border-gray-200 dark:border-gray-700 pt-4">
        <h3 className="flex items-center gap-2 font-semibold text-gray-900 dark:text-white">
          <Star className="h-4 w-4 text-primary" /> Leave a review
        </h3>
        <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
          Share your experience of your repair.
        </p>
        <div className="flex flex-wrap gap-3 mt-3">
          {links.map((link) => (
            <a
              key={link.label}
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-lg border border-gray-300 dark:border-gray-600 px-4 py-3 font-semibold text-gray-900 dark:text-white"
            >
              Review on {link.label}
            </a>
          ))}
        </div>
      </div>
    ) : null
  return (
    <>
      <section
        id={compact ? 'aftercare-options' : undefined}
        className={
          compact
            ? ''
            : 'rounded-2xl border-2 border-gray-100 dark:border-gray-700 bg-white dark:bg-gray-800 p-5 md:p-6 shadow-lg space-y-4'
        }
        aria-label="Warranty and aftercare"
      >
        {compact && (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className={optionRowClass}
          >
            <span className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-primary" />
              Help after my repair
            </span>
            {open ? (
              <ChevronUp className="h-4 w-4 text-gray-400" />
            ) : (
              <ChevronDown className="h-4 w-4 text-gray-400" />
            )}
          </button>
        )}
        <div
          hidden={compact && !open}
          className={compact ? 'px-5 pb-5 space-y-4' : 'space-y-4'}
        >
          {!compact && (
            <h2 className="flex items-center gap-2 text-xl font-bold text-gray-900 dark:text-white">
              <ShieldCheck className="h-6 w-6 text-primary" /> Need help with
              your repair?
            </h2>
          )}
          <p className="text-sm text-gray-700 dark:text-gray-300">
            If something doesn’t seem right, send us a message before making a
            trip. It’s usually the quickest way to help: we can talk it through
            and arrange the next step, including any warranty check. If your
            device comes back to us, please wait for a new ready-to-collect
            message before coming to collect.
          </p>
          {!compact && (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
              className="w-full rounded-xl bg-primary px-5 py-4 text-lg font-bold text-white hover:bg-primary-dark"
            >
              Get help with my repair
            </button>
          )}
          {open &&
            (ticketRef ? (
              <div
                role="status"
                className="rounded-xl bg-green-50 dark:bg-green-900/30 p-4 text-green-900 dark:text-green-200"
              >
                <p className="font-bold">Thanks — we’ve got your message.</p>
                <p className="mt-1">Reference: {ticketRef}</p>
                <p className="mt-2 text-sm">
                  We&apos;ll take a look and reply using the details on your
                  booking. If we need to see your device, we&apos;ll help you
                  arrange the next step before you make a trip.
                </p>
              </div>
            ) : (
              <form onSubmit={submit} className="space-y-3">
                <label className="block text-sm font-semibold text-gray-900 dark:text-white">
                  Tell us what’s happening
                  <textarea
                    required
                    minLength={10}
                    maxLength={3000}
                    rows={4}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    className={inputClass}
                    placeholder="Tell us what happens and whether it happens every time."
                  />
                </label>
                <label className="block text-sm font-semibold text-gray-900 dark:text-white">
                  When did it start? (optional)
                  <input
                    maxLength={200}
                    value={started}
                    onChange={(e) => setStarted(e.target.value)}
                    className={inputClass}
                  />
                </label>
                <label className="block text-sm font-semibold text-gray-900 dark:text-white">
                  Anything you have already tried? (optional)
                  <textarea
                    maxLength={1000}
                    rows={2}
                    value={tried}
                    onChange={(e) => setTried(e.target.value)}
                    className={inputClass}
                  />
                </label>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  This message is linked to your repair, so you don’t need to
                  find your receipt or reference. Please leave out passwords and
                  payment details. We’ll check what’s happened and explain how
                  we can help, including whether it’s covered by your warranty.
                </p>
                {error && (
                  <p
                    role="alert"
                    className="text-sm text-red-600 dark:text-red-400"
                  >
                    {error}
                  </p>
                )}
                <button
                  disabled={busy}
                  className="w-full rounded-xl bg-primary p-3 font-bold text-white disabled:opacity-50"
                >
                  {busy ? 'Sending…' : 'Send us a message'}
                </button>
              </form>
            ))}
          <div className="flex flex-wrap gap-4 text-sm font-semibold text-primary">
            <a
              href={`sms:${SHOP_INFO.phone}?body=${encodeURIComponent('Hi, I need a hand with my repair. Here is what is happening: ')}`}
              className="inline-flex items-center gap-1 underline"
            >
              <MessageSquare className="h-4 w-4" /> Text us instead
            </a>
            <a
              href={`mailto:${SHOP_INFO.email}?subject=${encodeURIComponent('Help after my repair')}`}
              className="underline"
            >
              Email us
            </a>
          </div>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            We may ask for photos or a short video when we reply. Your statutory
            rights are unaffected.
          </p>
          {!compact && reviews}
        </div>
      </section>
      {compact && links.length > 0 && (
        <TrackingOption title="Leave a review">{reviews}</TrackingOption>
      )}
    </>
  )
}
