'use client'

import { useEffect, useRef, useState } from 'react'
import { ChevronRight, ClipboardCheck, Wrench, CheckCircle, Truck, Package } from 'lucide-react'
import type { JobStatus } from '@/lib/types-v3'
import PostalIncomingInspection from './PostalIncomingInspection'
import PostalStagePhotos from './PostalStagePhotos'
import {subscribeRepairPhotoQueue} from '@/lib/repair-photo-queue'
import SlideUpPanel from './SlideUpPanel'
import { postalWorkshopNextAction, type PostalEvidence } from '@/lib/postal-repair'

type GuidedEvidence = PostalEvidence & { inspectionSaved: boolean; serial?: string | null; checklist?: Record<string, any> | null; testingStarted: boolean; paid: number; total: number }
type Sheet = 'inspection' | 'testing' | 'repair'
const primary = 'w-full bg-primary hover:bg-primary-dark text-white font-bold py-3.5 px-4 rounded-xl disabled:opacity-50'
const secondary = 'w-full border border-gray-300 dark:border-gray-600 rounded-xl py-3 px-4 text-sm font-semibold disabled:opacity-50'

export default function PostalWorkshopActions({jobId, refreshKey, status, actionLoading, onStatus, onUnrepaired, onNotes, onEmail, onReturn, onTracking}: {
  jobId: string; refreshKey: string | null; status: JobStatus; actionLoading: boolean; onStatus: (status: JobStatus) => void; onUnrepaired: () => void; onNotes: () => void; onEmail: () => void; onReturn: () => void; onTracking: () => void
}) {
  const [evidence, setEvidence] = useState<GuidedEvidence | null>(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  const [inspectionDirty, setInspectionDirty] = useState(false)
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const incomingRequested = useRef(false)
  const refresh = () => setRetry(x => x + 1)
  const open = (kind: Sheet) => { setSheet(kind); setSheetOpen(true) }
  const close = () => setSheetOpen(false)
  const afterClose = (action: () => void) => { close(); action() }

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const r = await fetch(`/api/jobs/${jobId}/postal-status`, { cache: 'no-store', signal: controller.signal })
        if (!r.ok) throw new Error('Could not check postal status.')
        const d = await r.json()
        if (!controller.signal.aborted) { setEvidence(d); setError('') }
      } catch (e) { if (!controller.signal.aborted) setError((e as Error).message) }
    }
    void load()
    const poll = status === 'READY_TO_COLLECT' ? setInterval(load, 20000) : null
    return () => { controller.abort(); if (poll) clearInterval(poll) }
  }, [jobId, status, refreshKey, retry])

  useEffect(()=>subscribeRepairPhotoQueue(event=>{if(event.detail.jobId===jobId&&event.detail.saved)setRetry(x=>x+1)}),[jobId])

  // After the existing status confirmation, open the inspection automatically.
  // Dismissing a sheet keeps its in-progress form and queued photos mounted.
  useEffect(() => {
    if (status === 'DIAGNOSTIC' && incomingRequested.current) {
      incomingRequested.current = false
      setSheet('inspection'); setSheetOpen(true)
    } else {
      setSheetOpen(false)
      setSheet(null)
    }
    if (status !== 'DIAGNOSTIC') setInspectionDirty(false)
  }, [status])

  async function startTesting() {
    setBusy(true); setError('')
    try {
      const r = await fetch(`/api/jobs/${jobId}/postal-status`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'start_testing' }) })
      if (!r.ok) throw new Error((await r.json()).error || 'Could not start testing.')
      setEvidence(old => old ? { ...old, testingStarted: true } : old)
      refresh()
      open('testing')
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  const inspected = !!evidence?.inspectionSaved && !!evidence.inspectionPhoto && !!evidence.inspectionReport && !inspectionDirty
  const proof = evidence?.selectedTestPhotos === 1
  const paid = !!evidence && evidence.paid >= evidence.total
  const next = postalWorkshopNextAction(status)
  const currentSheet = status === 'DIAGNOSTIC' ? 'inspection' : status === 'IN_REPAIR' ? 'testing' : null
  const panelTitle = sheet === 'inspection' ? 'Incoming inspection' : sheet === 'repair' ? 'Repair options' : 'Final testing & proof'
  const main = (label: string, Icon: typeof Package, action: () => void, disabled = false) => (
    <button type="button" disabled={disabled || actionLoading} onClick={action} className={`${primary} flex items-center gap-3 text-left`}>
      <Icon className="w-5 h-5 shrink-0" /><span className="flex-1">{label}</span><ChevronRight className="w-5 h-5 shrink-0" />
    </button>
  )

  return <div className="space-y-2">
    {['QUOTE_APPROVED', 'AWAITING_DEVICE', 'DROPPED_OFF'].includes(status) && main('Check console in', Package, () => onStatus('RECEIVED'))}
    {status === 'RECEIVED' && main('Incoming inspection', ClipboardCheck, () => { incomingRequested.current = true; onStatus('DIAGNOSTIC') })}
    {status === 'DIAGNOSTIC' && main(inspected ? 'Review inspection & start repair' : 'Incoming inspection', ClipboardCheck, () => open('inspection'))}
    {status === 'IN_REPAIR' && <>
      {main(!evidence ? 'Checking repair stage…' : evidence.testingStarted ? 'Final testing & proof' : 'Repair done — final testing', CheckCircle, () => evidence?.testingStarted ? open('testing') : void startTesting(), busy || !evidence)}
      <button type="button" onClick={() => open('repair')} className="w-full flex items-center gap-2 rounded-xl border border-gray-200 dark:border-gray-600 px-4 py-2.5 text-sm font-semibold text-gray-700 dark:text-gray-200">
        <Wrench className="w-4 h-4" /> Repair options <ChevronRight className="w-4 h-4 ml-auto" />
      </button>
    </>}
    {status === 'READY_TO_COLLECT' && <>
      {main(paid ? 'Choose return postage' : 'Awaiting final payment', Truck, onReturn)}
      {!paid && evidence && <p className="text-xs text-gray-500 dark:text-gray-400 px-1">£{((evidence.total - evidence.paid) / 100).toFixed(2)} remaining · Stripe updates automatically</p>}
    </>}
    {status === 'POSTAL_DISPATCHED' && main('Return tracking — awaiting delivery', Truck, onReturn)}
    {['COLLECTED', 'COMPLETED'].includes(status) && <>{main('Return tracking & review', Truck, onReturn)}<button type="button" onClick={onTracking} className="block px-2 text-xs font-semibold text-blue-700 dark:text-blue-300">Customer tracking link</button></>}
    {['AWAITING_CUSTOMER', 'DELAYED', 'AWAITING_WORKSHOP', 'PARTS_ARRIVED', 'PARTS_ORDERED'].includes(status) && next && main(next.label, Wrench, () => onStatus(next.status))}
    {status === 'CANCELLED' && main('View cancelled booking', Package, onReturn)}
    {error && !sheetOpen && <p role="alert" className="text-sm text-red-600">{error} <button type="button" onClick={refresh} className="font-bold underline">Retry</button></p>}

    {sheet && currentSheet && <SlideUpPanel
      isOpen={sheetOpen}
      onClose={close}
      title={panelTitle}
      icon={sheet === 'inspection' ? <ClipboardCheck className="w-5 h-5 text-primary"/> : sheet === 'repair' ? <Wrench className="w-5 h-5 text-primary"/> : <CheckCircle className="w-5 h-5 text-primary"/>}
      minHeight={sheet === 'repair' ? 'auto' : '60vh'}
      keepMounted
    >
      <div className="space-y-4 pb-4">
        {error && <p role="alert" className="text-sm text-red-600">{error} <button type="button" onClick={refresh} className="font-bold underline">Retry</button></p>}
        {sheet === 'inspection' && status === 'DIAGNOSTIC' && <>
          {evidence ? <PostalIncomingInspection jobId={jobId} initialSerial={evidence.serial} initialChecklist={evidence.checklist} hasPhoto={evidence.inspectionPhoto} onDirty={() => setInspectionDirty(true)} onPhotoChanged={refresh} onSaved={() => { setInspectionDirty(false); refresh() }} /> : <p className="text-sm text-gray-500">Loading inspection…</p>}
          <button type="button" disabled={actionLoading || !inspected} onClick={() => afterClose(() => onStatus('IN_REPAIR'))} className={primary}>Start repair</button>
          <button type="button" onClick={() => afterClose(onEmail)} className={secondary}>Contact customer about a problem</button>
        </>}
        {status === 'IN_REPAIR' && evidence?.testingStarted && <div hidden={sheet !== 'testing'} className="space-y-4">
          <p className="text-sm text-gray-600 dark:text-gray-300">Check picture and sound. Upload photos and select one showing the console working.</p>
          <PostalStagePhotos jobId={jobId} category="tests" onChanged={refresh} />
          <button type="button" disabled={actionLoading || !proof} onClick={() => afterClose(() => onStatus('READY_TO_COLLECT'))} className={primary}>Confirm repair complete &amp; request balance</button>
          <button type="button" onClick={() => afterClose(onNotes)} className={secondary}>Additional testing notes</button>
          <button type="button" onClick={() => afterClose(onEmail)} className={secondary}>Contact customer about a problem</button>
        </div>}
        {sheet === 'repair' && status === 'IN_REPAIR' && <>
          <button type="button" onClick={() => afterClose(onNotes)} className={secondary}>Repair notes &amp; photos</button>
          <button type="button" onClick={() => afterClose(onEmail)} className={secondary}>Contact customer about a problem</button>
          <button type="button" disabled={actionLoading} onClick={() => afterClose(() => onStatus('AWAITING_CUSTOMER'))} className={secondary}>Pause — awaiting customer response</button>
          <button type="button" disabled={actionLoading} onClick={() => afterClose(onUnrepaired)} className={secondary}>Finish as unsuccessful repair</button>
        </>}
      </div>
    </SlideUpPanel>}
  </div>
}
