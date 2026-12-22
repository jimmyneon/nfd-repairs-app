'use client'

import { CheckCircle, Package, Wrench, FileText, Mail, Truck } from 'lucide-react'
import type { JobStatus } from '@/lib/types-v3'
import { postalWorkshopNextAction } from '@/lib/postal-repair'

export default function PostalWorkshopActions({ status, actionLoading, onStatus, onNotes, onInspection, onEmail, onReturn, onTracking }: {
  status: JobStatus
  actionLoading: boolean
  onStatus: (status: JobStatus) => void
  onNotes: () => void
  onInspection: () => void
  onEmail: () => void
  onReturn: () => void
  onTracking: () => void
}) {
  const next = postalWorkshopNextAction(status)
  const primary = 'w-full bg-primary hover:bg-primary-dark text-white font-bold py-5 px-4 rounded-xl text-lg disabled:opacity-50 flex items-center justify-center gap-2'
  const secondary = 'w-full border-2 border-gray-200 dark:border-gray-600 dark:text-white rounded-xl py-3 px-4 font-semibold flex items-center justify-center gap-2 disabled:opacity-50'
  if (status === 'CANCELLED') return <p className="text-sm font-semibold text-gray-600 dark:text-gray-300">Postal booking cancelled. Check the booking panel for refund and return information.</p>
  if (status === 'READY_TO_COLLECT') return <>
    <p className="text-sm text-gray-600 dark:text-gray-300">The workshop assessment is complete. The postal booking panel shows the balance and return options.</p>
    <button type="button" onClick={onReturn} className={primary}><Truck className="h-6 w-6" /> Payment &amp; return booking</button>
    <button type="button" onClick={onNotes} className={secondary}><FileText className="h-5 w-5" /> Repair evidence &amp; packing</button>
  </>
  if (status === 'COLLECTED' || status === 'COMPLETED') return <>
    <p className="text-sm text-gray-600 dark:text-gray-300">Follow return delivery on the customer's tracking page.</p>
    <button type="button" onClick={onTracking} className={primary}><Truck className="h-6 w-6" /> View return tracking</button>
  </>
  return <>
    {next && <button type="button" disabled={actionLoading} onClick={() => onStatus(next.status)} className={primary}>
      {next.status === 'RECEIVED' || next.status === 'PARTS_ARRIVED' ? <Package className="h-6 w-6" /> : next.status === 'READY_TO_COLLECT' ? <CheckCircle className="h-6 w-6" /> : <Wrench className="h-6 w-6" />}
      {next.label}
    </button>}
    {status === 'RECEIVED' && <>
      <p className="text-sm text-gray-600 dark:text-gray-300">Console checked in. Start the booked repair when ready, or inspect first if the fault differs.</p>
      <button type="button" disabled={actionLoading} onClick={() => onStatus('DIAGNOSTIC')} className={secondary}><FileText className="h-5 w-5" /> Inspect first</button>
    </>}
    {status === 'DIAGNOSTIC' && <>
      <button type="button" onClick={onInspection} className={secondary}><FileText className="h-5 w-5" /> Inspection report</button>
      <button type="button" onClick={onEmail} className={secondary}><Mail className="h-5 w-5" /> Discuss findings by email</button>
    </>}
    {['RECEIVED','DIAGNOSTIC','IN_REPAIR','PARTS_ARRIVED','AWAITING_CUSTOMER','DELAYED'].includes(status) && (
      <button type="button" onClick={onNotes} className={secondary}><FileText className="h-5 w-5" /> Photos, notes &amp; test evidence</button>
    )}
    {status === 'IN_REPAIR' && <p className="text-xs text-gray-600 dark:text-gray-300">Only mark complete after checking the result and recording the repair outcome.</p>}
    {status === 'AWAITING_CUSTOMER' && <button type="button" onClick={onEmail} className={secondary}><Mail className="h-5 w-5" /> Email customer</button>}
  </>
}
