'use client'
import {useEffect,useState} from 'react'
import type {JobStatus} from '@/lib/types-v3'
import PostalIncomingInspection from './PostalIncomingInspection'
import PostalStagePhotos from './PostalStagePhotos'
import {postalWorkshopNextAction,type PostalEvidence} from '@/lib/postal-repair'
type GuidedEvidence=PostalEvidence & {inspectionSaved:boolean;serial?:string|null;checklist?:Record<string,any>|null;testingStarted:boolean;paid:number;total:number}
export default function PostalWorkshopActions({jobId,refreshKey,status,actionLoading,onStatus,onUnrepaired,onNotes,onInspection,onEmail,onReturn,onTracking}:{
  jobId:string;refreshKey:string|null;status:JobStatus;actionLoading:boolean;onStatus:(status:JobStatus)=>void;onUnrepaired:()=>void;onNotes:()=>void;onInspection:()=>void;onEmail:()=>void;onReturn:()=>void;onTracking:()=>void
}){
  const [evidence,setEvidence]=useState<GuidedEvidence|null>(null)
  const [error,setError]=useState('')
  const [retry,setRetry]=useState(0)
  const [busy,setBusy]=useState(false)
  const [inspectionDirty,setInspectionDirty]=useState(false)
  const refresh=()=>setRetry(x=>x+1)
  useEffect(()=>{
    const controller=new AbortController()
    async function load(){try{
      const r=await fetch(`/api/jobs/${jobId}/postal-status`,{cache:'no-store',signal:controller.signal})
      if(!r.ok)throw new Error('Could not check postal status.')
      const d=await r.json()
      if(!controller.signal.aborted){setEvidence(d);setError('')}
    }catch(e){if(!controller.signal.aborted)setError((e as Error).message)}}
    void load()
    const poll=status==='READY_TO_COLLECT'?setInterval(load,20000):null
    return()=>{controller.abort();if(poll)clearInterval(poll)}
  },[jobId,status,refreshKey,retry])
  async function startTesting(){
    setBusy(true);setError('')
    try{const r=await fetch(`/api/jobs/${jobId}/postal-status`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'start_testing'})})
      if(!r.ok)throw new Error((await r.json()).error||'Could not start testing.')
      refresh()
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  const primary='w-full bg-primary hover:bg-primary-dark text-white font-black py-4 px-4 rounded-xl text-lg disabled:opacity-50'
  const secondary='w-full border-2 border-gray-200 dark:border-gray-600 rounded-xl py-3 px-4 font-semibold disabled:opacity-50'
  const inspected=!!evidence?.inspectionSaved&&!!evidence?.inspectionPhoto&&!!evidence?.inspectionReport&&!inspectionDirty
  const proof=evidence?.selectedTestPhotos===1
  const paid=!!evidence&&evidence.paid>=evidence.total
  const next=postalWorkshopNextAction(status)
  return <div className="space-y-4">
    {error&&<p role="alert" className="text-sm text-red-600">{error} <button type="button" onClick={refresh} className="font-bold underline">Retry</button></p>}
    {['QUOTE_APPROVED','AWAITING_DEVICE','DROPPED_OFF'].includes(status)&&<button type="button" disabled={actionLoading} onClick={()=>onStatus('RECEIVED')} className={primary}>Check console in — Received</button>}
    {status==='RECEIVED'&&<button type="button" disabled={actionLoading} onClick={()=>onStatus('DIAGNOSTIC')} className={primary}>Incoming inspection</button>}
    {status==='DIAGNOSTIC'&&<>
      <h3 className="font-black text-lg">Incoming inspection</h3>
      {evidence?<PostalIncomingInspection jobId={jobId} initialSerial={evidence.serial} initialChecklist={evidence.checklist} hasPhoto={evidence.inspectionPhoto} onDirty={()=>setInspectionDirty(true)} onPhotoChanged={refresh} onSaved={()=>{setInspectionDirty(false);refresh()}}/>:<p>Loading inspection…</p>}
      <button type="button" disabled={actionLoading||!inspected} onClick={()=>onStatus('IN_REPAIR')} className={primary}>Start repair</button>
      <button type="button" onClick={onEmail} className={secondary}>Contact customer about a problem</button>
    </>}
    {status==='IN_REPAIR'&&(!evidence?.testingStarted?<>
      <h3 className="font-black text-lg">Repair underway</h3>
      <button type="button" disabled={busy||!evidence} onClick={startTesting} className={primary}>Repair done — final testing</button>
      <button type="button" onClick={onNotes} className={secondary}>Repair notes &amp; photos</button>
      <button type="button" onClick={onEmail} className={secondary}>Contact customer about a problem</button>
      <button type="button" disabled={actionLoading} onClick={()=>onStatus('AWAITING_CUSTOMER')} className={secondary}>Pause — awaiting customer response</button>
    </>:<>
      <h3 className="font-black text-lg">Final testing &amp; proof</h3>
      <p className="text-sm text-gray-600 dark:text-gray-300">Check picture and sound. Upload photos, then tap the one that shows the console working.</p>
      <PostalStagePhotos jobId={jobId} category="tests" onChanged={refresh}/>
      <button type="button" disabled={actionLoading||!proof} onClick={()=>onStatus('READY_TO_COLLECT')} className={primary}>Confirm repair complete &amp; request balance</button>
      <button type="button" onClick={onNotes} className={secondary}>Additional testing notes</button>
      <button type="button" onClick={onEmail} className={secondary}>Contact customer about a problem</button>
    </>)}
    {status==='IN_REPAIR'&&<button type="button" disabled={actionLoading} onClick={onUnrepaired} className={secondary}>Finish as unsuccessful repair</button>}
    {status==='READY_TO_COLLECT'&&<>
      <h3 className="font-black text-lg">{paid?'Payment received — return postage':'Awaiting final payment'}</h3>
      <p className="text-sm text-gray-600 dark:text-gray-300">{paid?'Choose how to return the console. No postage is purchased automatically.':evidence?`£${((evidence.total-evidence.paid)/100).toFixed(2)} remaining. Customer receives payment link; Stripe updates this automatically.`:'Checking balance…'}</p>
      <button type="button" onClick={onReturn} className={primary}>{paid?'Choose return postage':'View payment & return details'}</button>
    </>}
    {['COLLECTED','COMPLETED'].includes(status)&&<button type="button" onClick={onTracking} className={primary}>View return tracking</button>}
    {['AWAITING_CUSTOMER','DELAYED','AWAITING_WORKSHOP','PARTS_ARRIVED','PARTS_ORDERED'].includes(status)&&next&&<>
      <button type="button" disabled={actionLoading} onClick={()=>onStatus(next.status)} className={primary}>{next.label}</button>
      <button type="button" onClick={onEmail} className={secondary}>Email customer</button>
    </>}
    {status==='CANCELLED'&&<p>Booking cancelled — check the postal booking panel for refund and return information.</p>}
  </div>
}
