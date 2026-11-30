'use client'

import { useEffect, useRef } from 'react'
import { CheckCircle, Circle } from 'lucide-react'
import {
  EnquiryInboxRecord, getEnquiryQueue, enquiryActionLabel, enquiryChannel,
  isEnquiryAccepted, isEnquiryFollowUp, isEnquiryQuoteNeeded,
} from '@/lib/enquiry-inbox'

export interface InboxListRecord extends EnquiryInboxRecord {
  enquiry_ref: string
  customer_name: string
  device_make?: string
  device_model?: string
  repair_type?: string
  display_price?: string | null
}

interface Props<T extends InboxListRecord> {
  enquiries: T[]
  selectedIds: Set<string>
  busy: boolean
  onOpen: (enquiry: T) => void
  onSelect: (id: string) => void
  summary: (enquiry: T) => string
  stage: (enquiry: T) => string
}

function EnquiryTile<T extends InboxListRecord>({ enquiry, selected, selecting, busy, onOpen, onSelect, summary, stage }: Omit<Props<T>, 'enquiries' | 'selectedIds'> & { enquiry: T; selected: boolean; selecting: boolean }) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pressed = useRef(false)
  const held = useRef(false)
  const moved = useRef(false)
  const origin = useRef({ x: 0, y: 0 })
  const cancel = () => { if (timer.current) clearTimeout(timer.current); timer.current = null }
  useEffect(() => cancel, [])
  const selectOnHold = () => {
    held.current = true
    if (!selected) onSelect(enquiry.id)
  }
  const queue = getEnquiryQueue(enquiry)
  const label = enquiryActionLabel(enquiry)
  const channel = enquiryChannel(enquiry)
  const colour = queue === 'history' ? 'bg-gray-600 hover:bg-gray-700'
    : isEnquiryAccepted(enquiry) ? 'bg-green-600 hover:bg-green-700'
    : queue === 'waiting' ? 'bg-blue-600 hover:bg-blue-700'
    : isEnquiryFollowUp(enquiry) ? 'bg-orange-600 hover:bg-orange-700'
    : isEnquiryQuoteNeeded(enquiry) ? 'bg-purple-600 hover:bg-purple-700'
    : 'bg-amber-600 hover:bg-amber-700'
  return <article data-enquiry-id={enquiry.id} className="aspect-square min-w-0">
    <button type="button" disabled={busy}
      aria-label={`${selecting ? 'Select' : 'Open'} ${enquiry.customer_name} ${enquiry.enquiry_ref}`}
      aria-pressed={selecting ? selected : undefined}
      onPointerDown={event => {
        if (event.button !== 0 || event.isPrimary === false) return
        cancel(); pressed.current = true; held.current = false; moved.current = false
        origin.current = { x: event.clientX, y: event.clientY }
        timer.current = setTimeout(selectOnHold, 500)
      }}
      onPointerMove={event => {
        if (pressed.current && Math.hypot(event.clientX - origin.current.x, event.clientY - origin.current.y) > 10) { cancel(); moved.current = true }
      }}
      onPointerUp={() => { pressed.current = false; cancel() }} onPointerCancel={() => { pressed.current = false; cancel(); moved.current = true }} onPointerLeave={() => { pressed.current = false; cancel() }}
      onContextMenu={event => { event.preventDefault(); cancel(); selectOnHold() }}
      onKeyDown={event => { if (event.shiftKey && event.key === ' ') { event.preventDefault(); if (!selected) onSelect(enquiry.id) } }}
      onClick={event => {
        if (held.current || moved.current) { event.preventDefault(); held.current = false; moved.current = false; return }
        if (selecting) onSelect(enquiry.id)
        else onOpen(enquiry)
      }}
      style={{ touchAction: 'pan-y', WebkitTouchCallout: 'none' }}
      className={`relative h-full w-full rounded-xl shadow-md overflow-hidden p-3 flex flex-col text-left text-white transition-all select-none active:scale-95 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary disabled:opacity-50 ${colour} ${selected ? 'ring-4 ring-primary ring-offset-2 dark:ring-offset-gray-900' : ''}`}>
      <div className="flex w-full items-start gap-1 mb-2">
        <span className="min-w-0 flex-1 truncate text-[9px] min-[360px]:text-[10px] sm:text-xs font-black uppercase tracking-normal sm:tracking-wide opacity-90">{label}</span>
        {selecting && <span aria-hidden="true" className="shrink-0">{selected ? <CheckCircle className="h-5 w-5" /> : <Circle className="h-5 w-5 opacity-60" />}</span>}
      </div>
      <p className="w-full truncate text-sm sm:text-base font-bold leading-tight">{enquiry.customer_name}</p>
      <p className="w-full truncate text-sm font-medium mt-1 opacity-95">{summary(enquiry)}</p>
      {enquiry.repair_type && <p className="w-full text-xs mt-1 truncate opacity-90">{enquiry.repair_type}</p>}
      <div className="mt-auto pt-2 w-full flex items-end justify-between gap-1">
        <span className="min-w-0 text-[10px] opacity-80"><span className="block truncate" title={channel.inferred ? 'Phone call inferred from the saved message' : channel.label}>{channel.key === 'unknown' ? 'Source unknown' : channel.label}</span><span className="block opacity-75">{new Date(enquiry.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span></span>
        {Number(enquiry.quoted_price) > 0 && <span className="max-w-[65%] truncate text-sm font-black">{enquiry.display_price || `£${Number(enquiry.quoted_price).toFixed(2)}`}</span>}
      </div>
    </button>
  </article>
}

export default function EnquiryInboxList<T extends InboxListRecord>(props: Props<T>) {
  return <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
    {props.enquiries.map(enquiry => <EnquiryTile key={enquiry.id} {...props} enquiry={enquiry} selected={props.selectedIds.has(enquiry.id)} selecting={props.selectedIds.size > 0} />)}
  </div>
}
