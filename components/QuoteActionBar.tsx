'use client'
import { useState } from 'react'
import Link from 'next/link'
import { BellRing, Check, Loader2 } from 'lucide-react'
import { enquiryTypeColour } from './enquiry-colours'
import { getEnquiryQueue, isEnquiryAccepted, enquiryActionLabel, enquiryChannel } from '@/lib/enquiry-inbox'

export default function QuoteActionBar({ enquiries, onAcknowledged, onReload }: { enquiries: any[]; onAcknowledged: (id: string) => void; onReload: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const outstanding = enquiries.filter(e => getEnquiryQueue(e) === 'inbox')
  const accepted = outstanding.filter(isEnquiryAccepted)
  const first = accepted[0] || outstanding[0]
  if (!first) return null
  const acknowledge = async () => {
    if (busy) return
    setBusy(true); setError('')
    try {
      const response = await fetch('/api/enquiries/acknowledge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: first.id, updated_at: first.updated_at || null }) })
      if (!response.ok) { const result = await response.json(); throw Error(result.error || 'Could not mark dealt with') }
      onAcknowledged(first.id)
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not mark dealt with'); onReload() }
    finally { setBusy(false) }
  }
  return <div className={`${enquiryTypeColour(first).background} text-white px-3 py-2`} role="region" aria-label="Work needing acknowledgement">
    <div className="flex items-center gap-2">
      <BellRing className="h-5 w-5 shrink-0" />
      <Link href={`/app/enquiries?ref=${encodeURIComponent(first.enquiry_ref)}`} className="min-w-0 flex-1">
        <p className="text-[11px] font-black uppercase truncate">{accepted.length ? `${accepted.length} ${accepted.length === 1 ? 'quote accepted' : 'quotes accepted'} · action needed` : `${enquiryActionLabel(first)}${outstanding.length > 1 ? ` · +${outstanding.length - 1} to do` : ''}`}</p>
        <p className="text-xs truncate">{first.customer_name} · {enquiryChannel(first).label} · {first.device_model || first.device_make || first.enquiry_ref}{accepted.length && outstanding.length > accepted.length ? ` · +${outstanding.length - accepted.length} other enquiries` : ''}</p>
      </Link>
      <button type="button" onClick={acknowledge} disabled={busy} aria-label={`Mark ${first.customer_name} dealt with`} className="shrink-0 min-h-[40px] flex items-center gap-1 rounded-lg bg-white/20 hover:bg-white/30 px-2 text-xs font-bold disabled:opacity-50">
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}Dealt with
      </button>
    </div>
    {error && <p role="alert" className="text-xs font-semibold pt-1">{error}</p>}
  </div>
}
