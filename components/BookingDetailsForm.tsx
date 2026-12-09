'use client'
import { useState } from 'react'
import { SHOP_INFO } from '@/lib/constants'
export type BookingChangeResult = { linkChanged: boolean; message: string }
export default function BookingDetailsForm({ token, transfer, onComplete }: { token: string; transfer: boolean; onComplete?: (result: BookingChangeResult) => void }) {
  const [name,setName]=useState(''),[phone,setPhone]=useState(''),[confirmed,setConfirmed]=useState(false)
  const [changeId,setChangeId]=useState(''),[stage,setStage]=useState<'current_number'|'new_number'>('current_number'),[code,setCode]=useState('')
  const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState(''),[done,setDone]=useState(false)
  const submit=async (event:React.FormEvent)=>{
    event.preventDefault();if(busy)return
    setBusy(true);setError('');setMessage('')
    try{
      const response=await fetch(`/api/tracking/${token}/details`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(changeId?{action:'verify',changeId,code}:{action:'request-code',kind:transfer?'transfer':'update',name,phone,confirmed})})
      const data=await response.json()
      if(!response.ok)throw Error(data.error||'We couldn’t save that. Please try again.')
      setMessage(data.message);setCode('')
      if(data.changeId){setChangeId(data.changeId);setStage('current_number')}
      else if(!data.complete){setStage('new_number')}
      else{setDone(true);onComplete?.({linkChanged:!!data.linkChanged,message:data.message})}
    }catch(e:any){setError(e.message||'Please try again or message us.')}finally{setBusy(false)}
  }
  const inputClass='mt-1 block w-full rounded-xl border-2 border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-900 p-3 text-gray-900 dark:text-white'
  if(done)return <p role="status" className="rounded-xl bg-primary/10 p-4 text-sm text-gray-800 dark:text-gray-200">{message}</p>
  return <form onSubmit={submit} className="space-y-4 rounded-xl bg-gray-50 dark:bg-gray-900/30 p-4 text-sm">
    <h3 className="font-bold text-base">{transfer?'Put this booking in someone else’s name':'Change my booking details'}</h3>
    {changeId?<>
      <p>{stage==='new_number'?'Now enter the code sent to the new mobile number. The booking stays as it is until this is confirmed.':'Enter the code sent to the number currently on your booking.'}</p>
      <label className="block font-semibold">Six-digit code<input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} value={code} onChange={e=>setCode(e.target.value.replace(/\D/g,''))} className={inputClass}/></label>
      <button type="button" onClick={()=>{setChangeId('');setCode('');setError('');setMessage('')}} className="text-primary underline py-1">Start again or change the details</button>
    </>:<>
      <p>{transfer?'They’ll become the main contact for this booking and will be able to use its repair link and view its repair documents.':'You can correct the name or change the main mobile number for this repair.'}</p>
      <label className="block font-semibold">{transfer?'Their full name':'Name for the booking'}<input required maxLength={100} autoComplete="name" value={name} onChange={e=>setName(e.target.value)} className={inputClass}/></label>
      <label className="block font-semibold">{transfer?'Their mobile number':'New mobile number (optional)'}<input type="tel" required={transfer} maxLength={30} autoComplete="tel" value={phone} onChange={e=>setPhone(e.target.value)} className={inputClass}/></label>
      {!transfer&&<p className="text-xs text-gray-500 dark:text-gray-400">Leave the number blank to keep the one already on your booking. For email changes, please message us.</p>}
      <label className="flex items-start gap-2"><input required type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} className="mt-1"/><span>{transfer?'I am the current customer and I agree to hand this booking and its repair information to this person. They agree to take it over, and I have checked their number.':'This is my booking and I have checked these details are correct.'}</span></label>
      <p className="text-xs text-gray-500 dark:text-gray-400">We’ll text a code to the number currently on the booking. If the main number changes, we’ll check the new number with a second code too.</p>
      {transfer&&<p className="text-xs text-gray-500 dark:text-gray-400">The old repair link and any extra-contact permissions will end. Emails to the previous contact will stop. Saved payment and invoice records will stay as they are.</p>}
    </>}
    {error&&<p role="alert" className="text-red-600 dark:text-red-400">{error}</p>}{message&&<p role="status" className="text-green-700 dark:text-green-400">{message}</p>}
    <button disabled={busy} className="w-full rounded-xl bg-primary p-3 font-bold text-white hover:bg-primary-dark disabled:opacity-50">{busy?'Please wait…':changeId?stage==='new_number'?'Confirm the new number':'Confirm my code':'Text me a code'}</button>
    <p className="text-xs text-gray-500 dark:text-gray-400">Can’t receive a code at the current number? <a className="text-primary underline" href={`sms:${SHOP_INFO.phone}`}>Message us</a> so we can check the booking with you.</p>
  </form>
}
