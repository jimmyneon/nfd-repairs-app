'use client'
import {useEffect,useState} from 'react'
import {createPortal} from 'react-dom'
import StockScanner from './StockScanner'
import PostalStagePhotos from './PostalStagePhotos'
import {INSPECTION_CHOICES,validateIncomingInspection} from '@/lib/postal-guidance'
export default function PostalIncomingInspection({jobId,initialSerial,initialChecklist,hasPhoto,onSaved,onDirty,onPhotoChanged}:{jobId:string;initialSerial?:string|null;initialChecklist?:Record<string,any>|null;hasPhoto:boolean;onSaved:()=>void;onDirty:()=>void;onPhotoChanged:()=>void}) {
  const [serial,setSerial]=useState(initialSerial||'')
  const [checklist,setChecklist]=useState<Record<string,any>>(initialChecklist||{})
  const [scanning,setScanning]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [dirty,setDirty]=useState(false)
  const [saved,setSaved]=useState(!!initialChecklist)
  useEffect(()=>{if(!dirty&&initialChecklist){setChecklist(initialChecklist);setSerial(initialSerial||'');setSaved(true)}},[initialChecklist,initialSerial,dirty])
  const edit=(key:string,value:any)=>{setChecklist(x=>({...x,[key]:value}));setDirty(true);setSaved(false);onDirty()}
  async function save(){
    setBusy(true);setError('')
    try{
      const r=await fetch(`/api/jobs/${jobId}/postal-status`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'save_inspection',serial,checklist})})
      const d=await r.json()
      if(!r.ok)throw new Error(d.error||'Inspection could not be saved.')
      setSaved(true);setDirty(false);onSaved()
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  const valid=!!validateIncomingInspection({serial,checklist})
  return <div className="space-y-4">
    <div className="space-y-2"><h3 className="font-bold">Console serial number</h3>
      <div className="flex gap-2"><input value={serial} onChange={e=>{setSerial(e.target.value);setDirty(true);setSaved(false);onDirty()}} placeholder="Serial number" disabled={busy} className="w-full min-w-0 rounded-xl border p-3 dark:bg-gray-900" /><button type="button" onClick={()=>setScanning(true)} className="rounded-xl bg-primary text-white px-4 font-bold">Scan</button></div>
      {!serial.trim()&&<label className="flex gap-2 text-sm"><input type="checkbox" checked={!!checklist.serialUnavailable} onChange={e=>edit('serialUnavailable',e.target.checked)}/> Serial missing or unreadable (add reason below)</label>}
      {scanning&&createPortal(<StockScanner purpose="serial" zIndex="z-[70]" onClose={()=>setScanning(false)} onScan={value=>{setSerial(value);setDirty(true);setSaved(false);onDirty();setScanning(false)}}/>,document.body)}
    </div>
    {Object.entries(INSPECTION_CHOICES).map(([key,group])=><div key={key} className="space-y-2"><h3 className="text-sm font-bold">{group.label}</h3><div className="flex flex-wrap gap-2">{group.choices.map(choice=><button type="button" key={choice} aria-pressed={checklist[key]===choice} onClick={()=>edit(key,choice)} className={`px-3 py-3 text-sm rounded-xl font-semibold border ${checklist[key]===choice?'bg-primary text-white border-primary':'bg-white dark:bg-gray-800 border-gray-300'}`}>{choice}</button>)}</div></div>)}
    <label className="block text-sm font-bold">Other findings {checklist.serialUnavailable&&!serial?'(serial reason required)':'(optional)'}<textarea value={checklist.notes||''} onChange={e=>edit('notes',e.target.value)} rows={3} className="block mt-2 w-full rounded-xl border p-3 dark:bg-gray-900" placeholder="Only add details that need explaining" /></label>
    <h3 className="font-bold">Incoming condition photos</h3><PostalStagePhotos jobId={jobId} category="diagnosis" onChanged={onPhotoChanged}/>
    {error&&<p role="alert" className="text-sm text-red-600">{error}</p>}
    <button type="button" disabled={busy||!valid||!hasPhoto} onClick={save} className="w-full bg-primary text-white font-bold rounded-xl py-4 disabled:opacity-50">{busy?'Saving…':saved?'✓ Inspection saved — save changes':'Save incoming inspection'}</button>
    {(!valid||!hasPhoto)&&<p className="text-xs text-gray-500">Complete the serial, condition choices and at least one photo.</p>}
  </div>
}
