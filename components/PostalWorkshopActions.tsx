'use client'

import { useEffect, useState } from 'react'
import { CheckCircle, Package, Wrench, FileText, Mail, Truck } from 'lucide-react'
import type { JobStatus } from '@/lib/types-v3'
import { postalWorkshopNextAction, postalEvidenceCanContinue, type PostalEvidence } from '@/lib/postal-repair'

export default function PostalWorkshopActions({ jobId, refreshKey, status, actionLoading, onStatus, onUnrepaired, onNotes, onInspection, onEmail, onReturn, onTracking }: {
  jobId: string
  refreshKey: string | null
  status: JobStatus
  actionLoading: boolean
  onStatus: (status: JobStatus) => void
  onUnrepaired: () => void
  onNotes: () => void
  onInspection: () => void
  onEmail: () => void
  onReturn: () => void
  onTracking: () => void
}) {
  const [evidence,setEvidence] = useState<PostalEvidence|null>(null)
  const [error,setError] = useState('')
  const [retry,setRetry] = useState(0)
  useEffect(() => {
    if (!['DIAGNOSTIC','IN_REPAIR'].includes(status)) return
    const abort = new AbortController()
    setEvidence(null); setError('')
    fetch(`/api/jobs/${encodeURIComponent(jobId)}/postal-status`,{cache:'no-store',signal:abort.signal})
      .then(async r => { if (!r.ok) throw new Error('Evidence could not be checked.'); return r.json() })
      .then(data => { if (!abort.signal.aborted) setEvidence(data) })
      .catch(e => { if (!abort.signal.aborted) setError(e.message) })
    return () => abort.abort()
  }, [jobId,status,refreshKey,retry])
  const proofDone = evidence?.selectedTestPhotos === 1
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
    {['DIAGNOSTIC','IN_REPAIR'].includes(status) && !evidence && <p role="status" className="text-sm text-gray-600 dark:text-gray-300">{error || 'Checking saved evidence…'} {error && <button type="button" onClick={() => setRetry(n=>n+1)} className="underline font-bold">Retry</button>}</p>}
    {status === 'DIAGNOSTIC' && <div className="border rounded-xl p-3 space-y-2 text-sm">
      <p className="font-bold">Required before continuing</p>
      <button type="button" onClick={onNotes} className={secondary}>{evidence?.inspectionPhoto ? '✓' : '○'} Inspection photo — {evidence?.inspectionPhoto ? 'saved' : 'add photo'}</button>
      <button type="button" onClick={onInspection} className={secondary}>{evidence?.inspectionReport ? '✓' : '○'} Inspection report — {evidence?.inspectionReport ? 'saved' : 'write report'}</button>
    </div>}
    {status === 'IN_REPAIR' && <div className="border rounded-xl p-3 space-y-2 text-sm">
      <p className="font-bold">Successful repair — proof required</p>
      <p>{evidence?.testPhotos || 0} test photo(s) saved · {proofDone ? 'one selected for customer tracking' : 'choose one to share'}</p>
      <button type="button" onClick={onNotes} className={secondary}><FileText className="h-5 w-5" /> Upload or select proof photo</button>
    </div>}
    {next && <button type="button" disabled={actionLoading || !postalEvidenceCanContinue(status,evidence)} onClick={() => onStatus(next.status)} className={primary}>
      {next.status === 'RECEIVED' || next.status === 'PARTS_ARRIVED' ? <Package className="h-6 w-6" /> : next.status === 'READY_TO_COLLECT' ? <CheckCircle className="h-6 w-6" /> : <Wrench className="h-6 w-6" />}
      {next.label}
    </button>}
    {status === 'RECEIVED' && <>
      <p className="text-sm text-gray-600 dark:text-gray-300">Console checked in. Start the booked repair when ready, or inspect first if the fault differs.</p>
      <button type="button" disabled={actionLoading} onClick={() => onStatus('DIAGNOSTIC')} className={secondary}><FileText className="h-5 w-5" /> Inspect first</button>
    </>}
    {status === 'DIAGNOSTIC' && <>
      <button type="button" onClick={onEmail} className={secondary}><Mail className="h-5 w-5" /> Discuss findings by email</button>
    </>}
    {['RECEIVED','DIAGNOSTIC','IN_REPAIR','PARTS_ARRIVED','AWAITING_CUSTOMER','DELAYED'].includes(status) && (
      <button type="button" onClick={onNotes} className={secondary}><FileText className="h-5 w-5" /> Photos, notes &amp; test evidence</button>
    )}
    {status === 'IN_REPAIR' && <button type="button" disabled={actionLoading} onClick={onUnrepaired} className={secondary}>Finish as unsuccessful repair</button>}
    {status === 'AWAITING_CUSTOMER' && <button type="button" onClick={onEmail} className={secondary}><Mail className="h-5 w-5" /> Email customer</button>}
  </>
}
