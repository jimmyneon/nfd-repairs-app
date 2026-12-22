'use client'
import {useCallback,useEffect,useState} from 'react'
import {prepareRepairPhoto} from '@/lib/repair-photo'
import type {WorkEntry} from '@/lib/job-work-log'

export default function PostalStagePhotos({jobId,category,onChanged}:{jobId:string;category:'diagnosis'|'tests';onChanged:()=>void}) {
  const [entries,setEntries]=useState<WorkEntry[]>([])
  const [files,setFiles]=useState<File[]>([])
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [progress,setProgress]=useState('')
  const endpoint=`/api/jobs/${jobId}/work-log`
  const load=useCallback(async()=>{
    const r=await fetch(endpoint,{cache:'no-store'})
    if(!r.ok) throw new Error('Unable to load saved photos.')
    const d=await r.json()
    setEntries((d.entries||[]).filter((x:WorkEntry)=>x.category===category&&x.hasPhoto))
  },[endpoint,category])
  useEffect(()=>{void load().catch(e=>setError(e.message))},[load])
  async function upload(){
    setBusy(true);setError('')
    const pending=files.slice()
    try{
      for(let i=0;i<pending.length;i++){
        setProgress(`Uploading ${i+1} of ${pending.length}…`)
        const form=new FormData()
        form.set('photo',await prepareRepairPhoto(pending[i]))
        const r=await fetch(endpoint,{method:'POST',body:form})
        const data=await r.json()
        if(!r.ok) throw new Error(data.error||'Photo upload failed.')
        const saved=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({category,body:'',photoPath:data.photoPath,requestId:crypto.randomUUID()})})
        if(!saved.ok) throw new Error('Could not save photo to the job.')
        setFiles(prev=>prev.filter(f=>f!==pending[i]))
      }
    }catch(e){setError(e instanceof Error?e.message:'Upload failed. Retry the remaining photos.')}
    finally{setBusy(false);setProgress('');try{await load();onChanged()}catch(e){setError((e as Error).message)}}
  }
  async function select(entry:WorkEntry){
    setBusy(true);setError('')
    try{
      const r=await fetch(endpoint,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:entry.id,updatedAt:entry.updated_at,action:'publish'})})
      if(!r.ok) throw new Error((await r.json()).error||'Could not select proof photo.')
      await load();onChanged()
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-2">
      <label className="border rounded-xl p-3 font-bold cursor-pointer text-sm">Choose multiple photos<input className="sr-only" type="file" multiple accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={e=>{const selected=Array.from(e.target.files||[]);setFiles(f=>[...f,...selected]);e.target.value=''}} /></label>
      <label className="border rounded-xl p-3 font-bold cursor-pointer text-sm">Take photo<input className="sr-only" type="file" accept="image/*" capture="environment" disabled={busy} onChange={e=>{const selected=Array.from(e.target.files||[]);setFiles(f=>[...f,...selected]);e.target.value=''}} /></label>
    </div>
    {files.length>0&&<div className="space-y-2"><p className="text-sm">{files.length} photo(s) queued</p><button type="button" disabled={busy} onClick={upload} className="w-full bg-primary text-white font-bold rounded-xl py-3 disabled:opacity-50">{progress||'Upload photos'}</button>{!busy&&<button type="button" onClick={()=>setFiles([])} className="text-sm underline">Clear selection</button>}</div>}
    {error&&<p role="alert" className="text-sm text-red-600">{error}</p>}
    <div className="grid grid-cols-2 gap-2">{entries.map(entry=><div key={entry.id} className={`rounded-xl overflow-hidden border-2 ${entry.published_at?'border-green-600':'border-gray-200'}`}>
      <a href={entry.photoUrl} target="_blank" rel="noreferrer"><img src={entry.photoUrl} alt={category==='tests'?'Functionality test photo':'Incoming inspection photo'} className="w-full aspect-square object-cover" /></a>
      {category==='tests'&&<button type="button" disabled={busy||!!entry.published_at} onClick={()=>void select(entry)} className="w-full py-2 px-1 text-xs font-bold">{entry.published_at?'✓ Customer proof':'Select as proof'}</button>}
    </div>)}</div>
    <p className="text-xs text-gray-500">{entries.length} photo(s) saved {category==='tests'?'— choose one showing the console working.':'privately.'}</p>
  </div>
}
