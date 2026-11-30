'use client'

import { CheckCircle, RotateCcw } from 'lucide-react'
import {
  EnquiryInboxRecord, enquiryNextStep, getEnquiryQueue,
  isEnquiryAccepted, isEnquiryConverted, isEnquiryQuoteNeeded,
} from '@/lib/enquiry-inbox'

export interface InboxListRecord extends EnquiryInboxRecord {
  enquiry_ref: string
  customer_name: string
  device_make?: string
  device_model?: string
  repair_type?: string
  display_price?: string | null
}

export default function EnquiryInboxList<T extends InboxListRecord>({
  enquiries, selectedIds, busy, onOpen, onSelect, onHandled, summary, stage,
}: {
  enquiries: T[]
  selectedIds: Set<string>
  busy: boolean
  onOpen: (enquiry: T) => void
  onSelect: (id: string) => void
  onHandled: (enquiries: T[], handled: boolean) => void
  summary: (enquiry: T) => string
  stage: (enquiry: T) => string
}) {
  return <div className="space-y-3">
    {enquiries.map(enquiry => {
      const queue = getEnquiryQueue(enquiry)
      const history = queue === 'history'
      const label = enquiry.staff_handled_at ? 'Dealt with' : stage(enquiry)
      const border = history ? 'border-gray-200 dark:border-gray-700' : isEnquiryAccepted(enquiry)
        ? 'border-green-400' : isEnquiryQuoteNeeded(enquiry) ? 'border-purple-300' : 'border-gray-200 dark:border-gray-700'
      return <article key={enquiry.id} data-enquiry-id={enquiry.id} className={`rounded-xl border bg-white dark:bg-gray-800 p-3 sm:p-4 ${border}`}>
        <div className="flex items-start gap-3">
          <input type="checkbox" aria-label={`Select ${enquiry.customer_name} ${enquiry.enquiry_ref}`}
            checked={selectedIds.has(enquiry.id)} onChange={() => onSelect(enquiry.id)}
            className="mt-1.5 h-5 w-5 shrink-0 accent-green-600" />
          <button type="button" onClick={() => onOpen(enquiry)} className="min-w-0 flex-1 text-left">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-gray-900 dark:text-white">{enquiry.customer_name}</span>
              <span className="rounded-md bg-gray-100 dark:bg-gray-700 px-2 py-1 text-xs font-bold text-gray-700 dark:text-gray-200">{label}</span>
            </div>
            <p className="mt-1 text-sm font-medium text-gray-800 dark:text-gray-200">{summary(enquiry)}{enquiry.repair_type ? ` · ${enquiry.repair_type}` : ''}</p>
            <p className={`mt-1 text-sm ${history ? 'text-gray-500 dark:text-gray-400' : 'text-green-800 dark:text-green-300'}`}>{enquiryNextStep(enquiry)}</p>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
              <span className="font-mono">{enquiry.enquiry_ref}</span>
              <span>{new Date(enquiry.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>
              {Number(enquiry.quoted_price) > 0 && <span className="font-bold text-gray-900 dark:text-white">{enquiry.display_price || `£${Number(enquiry.quoted_price).toFixed(2)}`}</span>}
            </div>
          </button>
        </div>
        {selectedIds.size === 0 && !isEnquiryConverted(enquiry) && enquiry.status !== 'rejected' &&
          <div className="mt-3 flex justify-end border-t border-gray-100 dark:border-gray-700 pt-2">
            <button type="button" disabled={busy} onClick={() => onHandled([enquiry], !enquiry.staff_handled_at)}
              className="flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-bold text-primary hover:bg-green-50 dark:hover:bg-gray-700 disabled:opacity-50">
              {enquiry.staff_handled_at ? <RotateCcw className="h-4 w-4" /> : <CheckCircle className="h-4 w-4" />}
              {enquiry.staff_handled_at ? 'Return to inbox' : 'Dealt with'}
            </button>
          </div>}
      </article>
    })}
  </div>
}
