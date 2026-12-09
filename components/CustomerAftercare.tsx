'use client'
import { useEffect, useRef, useState } from 'react'
import { ShieldCheck, MessageSquare, Star } from 'lucide-react'
import { SHOP_INFO } from '@/lib/constants'

export default function CustomerAftercare({ token }: { token: string }) {
  const [available, setAvailable] = useState(true)
  const [links, setLinks] = useState<{ label: string; url: string }[]>([])
  const [open, setOpen] = useState(false)
  const [description, setDescription] = useState(''), [started, setStarted] = useState(''), [tried, setTried] = useState('')
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [ticketRef, setTicketRef] = useState('')
  const requestId = useRef('')
  useEffect(() => {
    const controller = new AbortController()
    fetch(`/api/tracking/${token}/aftercare`, { cache: 'no-store', signal: controller.signal })
      .then(async response => { if (!response.ok) return; const data = await response.json(); if (!controller.signal.aborted) { setAvailable(data.available); setLinks(data.reviewLinks || []) } }).catch(() => {})
    return () => controller.abort()
  }, [token])
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); if (busy) return
    setBusy(true); setError('')
    if (!requestId.current) requestId.current = crypto.randomUUID()
    try {
      const response = await fetch(`/api/tracking/${token}/aftercare`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ description, started, tried, requestId: requestId.current }) })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Could not send your report')
      setTicketRef(data.ticketRef)
    } catch (e: any) { setError(e.message || 'Please try again or text us.') }
    finally { setBusy(false) }
  }
  if (!available) return null
  const inputClass = 'mt-1 w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-3 py-3 text-gray-900 dark:text-white'
  return <section className="rounded-2xl border-2 border-primary/30 bg-white dark:bg-gray-800 p-5 md:p-6 shadow-lg space-y-4" aria-label="Warranty and aftercare">
    <h2 className="flex items-center gap-2 text-xl font-bold text-gray-900 dark:text-white"><ShieldCheck className="h-6 w-6 text-primary" /> Warranty & aftercare</h2>
    <p className="text-sm text-gray-700 dark:text-gray-300">A problem with your device after collection? Please message us before bringing it back. This is usually the quickest way to get help: we can check the details, advise you and arrange any parts before you make a trip.</p>
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="w-full rounded-xl bg-primary px-5 py-4 text-lg font-bold text-white hover:bg-primary-dark">Report a problem with my device</button>
    {open && (ticketRef ? <div role="status" className="rounded-xl bg-green-50 dark:bg-green-900/30 p-4 text-green-900 dark:text-green-200">
      <p className="font-bold">Your report has been received</p><p className="mt-1">Reference: {ticketRef}</p>
      <p className="mt-2 text-sm">We&apos;ll review it and reply using the contact details on your original booking. Please wait for our advice before making a trip to the shop.</p>
    </div> : <form onSubmit={submit} className="space-y-3">
      <label className="block text-sm font-semibold text-gray-900 dark:text-white">What is the problem?<textarea required minLength={10} maxLength={3000} rows={4} value={description} onChange={e => setDescription(e.target.value)} className={inputClass} placeholder="Tell us what happens and whether it happens every time." /></label>
      <label className="block text-sm font-semibold text-gray-900 dark:text-white">When did it start? (optional)<input maxLength={200} value={started} onChange={e => setStarted(e.target.value)} className={inputClass} /></label>
      <label className="block text-sm font-semibold text-gray-900 dark:text-white">Anything you have already tried? (optional)<textarea maxLength={1000} rows={2} value={tried} onChange={e => setTried(e.target.value)} className={inputClass} /></label>
      <p className="text-xs text-gray-500 dark:text-gray-400">Your original repair is linked automatically. Do not include passwords or payment details. We&apos;ll assess the problem and explain the next step; reporting it does not confirm warranty cover.</p>
      {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
      <button disabled={busy} className="w-full rounded-xl bg-primary p-3 font-bold text-white disabled:opacity-50">{busy ? 'Sending…' : 'Send problem report'}</button>
    </form>)}
    <div className="flex flex-wrap gap-4 text-sm font-semibold text-primary">
      <a href={`sms:${SHOP_INFO.phone}?body=${encodeURIComponent('Hello, I have a problem after my repair. The device and problem are: ')}`} className="inline-flex items-center gap-1 underline"><MessageSquare className="h-4 w-4" /> Text us instead</a>
      <a href={`mailto:${SHOP_INFO.email}?subject=${encodeURIComponent('Help after my repair')}`} className="underline">Email us</a>
    </div>
    <p className="text-xs text-gray-500 dark:text-gray-400">We may ask for photos or a short video when we reply. Your statutory rights are unaffected.</p>
    {links.length > 0 && <div className="border-t border-gray-200 dark:border-gray-700 pt-4">
      <h3 className="flex items-center gap-2 font-semibold text-gray-900 dark:text-white"><Star className="h-4 w-4 text-primary" /> Leave a review</h3>
      <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">Share your experience of your repair.</p>
      <div className="flex flex-wrap gap-3 mt-3">{links.map(link => <a key={link.label} href={link.url} target="_blank" rel="noopener noreferrer" className="rounded-lg border border-gray-300 dark:border-gray-600 px-4 py-3 font-semibold text-gray-900 dark:text-white">Review on {link.label}</a>)}</div>
    </div>}
  </section>
}
