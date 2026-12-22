'use client'
import {useCallback,useEffect,useRef,useState} from 'react'
import {drainRepairPhotoQueue,listRepairPhotoQueue,queueRepairPhotos,subscribeRepairPhotoQueue,type QueuedRepairPhoto} from '@/lib/repair-photo-queue'
import type {WorkEntry} from '@/lib/job-work-log'

export default function PostalStagePhotos({jobId,category,onChanged}:{jobId:string;category:'diagnosis'|'tests';onChanged:()=>void}) {
  const [entries,setEntries]=useState<WorkEntry[]>([])
  const [pending,setPending]=useState<QueuedRepairPhoto[]>([])
  const [unsaved,setUnsaved]=useState<File[]>([])
  const [storing,setStoring]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const onChangedRef=useRef(onChanged)
  onChangedRef.current=onChanged
  const endpoint=`/api/jobs/${jobId}/work-log`
  const load=useCallback(async()=>{
    const r=await fetch(endpoint,{cache:'no-store'})
    if(!r.ok) throw new Error('Unable to load saved photos.')
    const d=await r.json()
    setEntries((d.entries||[]).filter((x:WorkEntry)=>x.category===category&&x.hasPhoto))
  },[endpoint,category])
  const refreshQueue=useCallback(async()=>{
    const rows=await listRepairPhotoQueue()
    setPending(rows.filter(x=>x.jobId===jobId&&x.category===category))
  },[jobId,category])
  useEffect(()=>{
    void load().catch(e=>setError(e.message))
    void refreshQueue().catch(e=>setError(e.message))
    const unsubscribe=subscribeRepairPhotoQueue(event=>{
      if(event.detail.jobId&&event.detail.jobId!==jobId)return
      void refreshQueue().catch(e=>setError(e.message))
      if(event.detail.saved)void load().then(()=>onChangedRef.current()).catch(e=>setError(e.message))
    })
    // Also pick up uploads completed by another tab or while this sheet was closed.
    const poll=window.setInterval(()=>{void refreshQueue().catch(()=>{});void load().catch(()=>{})},10000)
    return()=>{unsubscribe();clearInterval(poll)}
  },[load,refreshQueue,jobId])
  async function add(files:File[]){
    if(!files.length)return
    setStoring(true);setError('')
    try{
      await queueRepairPhotos(jobId,category,files)
      setUnsaved([])
      await refreshQueue()
    }catch(e){setUnsaved(files);setError('Photos not saved locally: '+(e as Error).message+' Please retry before leaving this screen.')}
    finally{setStoring(false)}
  }
  async function select(entry:WorkEntry){
    setBusy(true);setError('')
    try{
      const r=await fetch(endpoint,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:entry.id,updatedAt:entry.updated_at,action:'publish'})})
      if(!r.ok) throw new Error((await r.json()).error||'Could not select proof photo.')
      await load();onChanged()
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  const selected=entries.find(entry=>entry.published_at)
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-2">
      <label className="border rounded-xl p-3 font-bold cursor-pointer text-sm">Choose multiple photos<input className="sr-only" type="file" multiple accept="image/jpeg,image/png,image/webp" disabled={storing} onChange={e=>{const files=Array.from(e.target.files||[]);e.target.value='';void add(files)}} /></label>
      <label className="border rounded-xl p-3 font-bold cursor-pointer text-sm">Take photo<input className="sr-only" type="file" accept="image/*" capture="environment" disabled={storing} onChange={e=>{const files=Array.from(e.target.files||[]);e.target.value='';void add(files)}} /></label>
    </div>
    {storing&&<p role="status" className="text-sm">Saving to this device…</p>}
    {pending.length>0&&<div role="status" className="rounded-xl border bg-gray-50 dark:bg-gray-800 p-3 text-sm"><p className="font-bold">{pending.length} photo(s) saved locally — uploading in background</p><p className="text-xs">You can leave this screen. Uploads resume when you reopen the app or reconnect.</p>{pending.some(x=>x.error)&&<button type="button" className="font-bold underline mt-2" onClick={()=>void drainRepairPhotoQueue(true)}>Retry uploads now</button>}</div>}
    {error&&<p role="alert" className="text-sm text-red-600">{error}</p>}
    {unsaved.length>0&&<button type="button" disabled={storing} onClick={()=>void add(unsaved)} className="font-bold underline text-sm">Retry saving {unsaved.length} photo(s)</button>}
    {category==='tests'&&<div className={`rounded-xl border p-3 text-sm ${selected?'border-green-600 bg-green-50 dark:bg-green-950':'border-amber-400'}`}><p className="font-bold">{selected?'✓ Customer proof selected':'Choose the customer’s proof photo'}</p><p>{selected?'Only the selected image will be shown on their tracking page after testing is complete. Tap another photo’s selection button to replace it.':'Once uploaded, tap “Show to customer” beneath the photo showing a working display. The other images remain private.'}</p></div>}
    <div className="grid grid-cols-2 gap-2">{entries.map(entry=><div key={entry.id} className={`rounded-xl overflow-hidden border-2 ${entry.published_at?'border-green-600':'border-gray-200'}`}>
      <a href={entry.photoUrl} target="_blank" rel="noreferrer"><img src={entry.photoUrl} alt={category==='tests'?'Functionality test photo':'Incoming inspection photo'} className="w-full aspect-square object-cover" /></a>
      {category==='tests'&&<button type="button" disabled={busy||!!entry.published_at} aria-pressed={!!entry.published_at} onClick={()=>void select(entry)} className={`w-full min-h-12 py-3 px-2 text-sm font-bold ${entry.published_at?'bg-green-600 text-white':'bg-primary text-white'} disabled:opacity-80`}>{entry.published_at?'✓ Selected customer proof':'Show to customer'}</button>}
    </div>)}</div>
    <p className="text-xs text-gray-500">{entries.length} photo(s) uploaded {category==='tests'?'— unselected photos are private.':'privately.'}</p>
  </div>
}
