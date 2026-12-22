'use client'

import { useRef, useState } from 'react'
import { Mail, Send } from 'lucide-react'
import type { Job } from '@/lib/types-v3'
import { customerStatusMessage } from '@/lib/status-messages'
import { HDMI_REPLY_ADDRESS } from '@/lib/postal-repair'
import SlideUpPanel from './SlideUpPanel'

export default function PostalEmailComposer({ job, onClose, onSent }: {
  job: Job; onClose: () => void; onSent?: () => void
}) {
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [queued, setQueued] = useState(false)
  const id = useRef('')
  async function send() {
    if (busy || queued || !message.trim()) return
    setBusy(true); setError('')
    if (!id.current) id.current = crypto.randomUUID()
    try {
      const response = await fetch('/api/sms/send-custom', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: job.id, message, requestId: id.current })
      })
      const data = await response.json()
      if (!response.ok || !data.queued) throw new Error(data.error || 'Could not queue postal email.')
      setQueued(true); onSent?.()
    } catch (err) {
      setError((err as Error).message)
    } finally { setBusy(false) }
  }
  return <SlideUpPanel isOpen onClose={onClose} title="PS5 HDMI · email customer" icon={<Mail className="h-5 w-5 text-primary" />} minHeight="40vh">
    <div className="space-y-3">
      <div className="rounded-xl bg-blue-50 dark:bg-blue-900/30 p-3 text-sm space-y-1">
        <p className="font-bold">Postal email only</p>
        <p>From: repairs@ps5hdmirepair.co.uk</p>
        <p>Replies: {HDMI_REPLY_ADDRESS}</p>
        <p>No SMS, WhatsApp or shop phone number. The booking email and repair link are added automatically.</p>
      </div>
      <button type="button" onClick={() => {setMessage(customerStatusMessage(job)); id.current = ''}} disabled={busy || queued} className="text-primary text-sm font-bold">Insert current repair status</button>
      <label className="block text-sm font-semibold">Message
        <textarea value={message} onChange={e => {setMessage(e.target.value); id.current = ''}} maxLength={4000} rows={6} disabled={busy || queued} placeholder="Write your customer-facing update…" className="mt-1 w-full rounded-xl border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 p-3" />
      </label>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {queued ? <><p role="status" className="text-sm text-green-700 dark:text-green-300">Email queued for the postal service. Check History for delivery status.</p><button onClick={onClose} className="w-full rounded-xl bg-primary text-white font-bold py-3">Done</button></> : <button type="button" onClick={send} disabled={busy || !message.trim()} className="w-full rounded-xl bg-primary text-white font-bold py-3 disabled:opacity-50 flex items-center justify-center gap-2"><Send className="h-4 w-4" />{busy ? 'Queuing…' : 'Send PS5 HDMI email'}</button>}
    </div>
  </SlideUpPanel>
}
