'use client'
import PostalReviewModeration from './PostalReviewModeration'

import { useEffect, useState } from 'react'
import { PoundSterling, RotateCcw, AlertTriangle, Package, Truck, ExternalLink, Printer } from 'lucide-react'

type BookingInfo = {
  reference: string
  model: string
  shipping: string
  return_service: string
  name: string
  phone: string | null
  email: string
  address: string | null
  town: string | null
  postcode: string | null
  return_address_locked_at?: string | null
  return_address_verified_at?: string | null
  return_address_verification_method?: string | null
  return_address_verified_by?: string | null
  return_address_evidence?: string | null
  original_return_address?: {address:string|null;town:string|null;postcode:string|null}|null
  return_address_history?: {id:string;address:string;town:string;postcode:string;verified_at:string;verification_method:string;verified_by?:string|null;evidence?:string|null;original_address?:{address:string|null;town:string|null;postcode:string|null}|null}[]
  total_pence: number
  paid_pence: number
  refundable_pence: number
  cancelled: boolean
  dispatched_at: string | null
  testing_completed_at: string | null
  carrier: string | null
  carrier_tracking: string | null
  carrier_url: string | null
  label_sent: boolean
  inbound_service_name: string | null
  return_service_name: string | null
  early_start: boolean
  cancellation_ends: string
  tracking_url: string | null
  shipments: Shipment[]
  review_request?: {gate:string;due_at:string|null;held:boolean;can_hold:boolean;sent_at:string|null;error:string|null;queued:boolean}
}

type Shipment = {
  direction: 'inbound' | 'return'
  courier: string
  service_name: string
  status: string
  tracking_number: string | null
  tracking_url: string | null
  label_ref: string | null
  label_url: string | null
  collection_date: string | null
  compensation_pence: number
  upgrade_pence: number
  cost_pence: number | null
  error: string | null
}

const SHIPPING_LABELS: Record<string, string> = {
  label: 'We emailed a tracked label',
  label_special: 'We emailed a Special Delivery label',
  self: 'Customer posts it themselves',
}
const RETURN_LABELS: Record<string, string> = {
  t48: 'Royal Mail Tracked 48',
  t24: 'Royal Mail Tracked 24',
  sd750: 'Special Delivery (£750 cover)',
  sd1000: 'Special Delivery (£1,000 cover)',
}
const MODEL_LABELS: Record<string, string> = {
  original: 'PS5', slim: 'PS5 Slim', pro: 'PS5 Pro', unsure: 'PS5 (model unsure)',
}

// Shown on job pages for HDMI-site (ps5hdmirepair.co.uk) postal bookings.
// Displays the postal info staff need (return address, postage choices,
// dispatch tracking) plus the refund controls — refunds go through the
// hdmi-refund edge function and the customer is emailed by the webhook.
export default function HdmiPostalPanel({ jobId, jobStatus, onChanged, repairType, repairOutcome }: { jobId: string; jobStatus?: string; onChanged?: () => void; repairType?: string | null; repairOutcome?: 'repaired' | 'unrepaired' | null }) {
  const [info, setInfo] = useState<BookingInfo | null>(null)
  const [missing, setMissing] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [dispatching, setDispatching] = useState(false)
  const [deliveryEvidence,setDeliveryEvidence]=useState('')
  const [returnStatus,setReturnStatus]=useState('')
  const [manual, setManual] = useState<{ carrier: string; tracking: string; url: string } | null>(null)
  const [collectDay, setCollectDay] = useState('')
  const [returnSummary, setReturnSummary] = useState<string | null>(null)
  const [returnNotes, setReturnNotes] = useState('')
  const [addressEdit,setAddressEdit]=useState<{address:string;town:string;postcode:string;evidence:string;confirmed:boolean}|null>(null)

  const manualIsRoyalMail = !!manual && /^royal\s*mail$/i.test(manual.carrier.trim())
  const manualTracking = manual?.tracking.trim().replace(manualIsRoyalMail ? /\s+/g : /$^/, '') || ''
  const validRoyalMailReference = /^[A-Z0-9]{5,40}$/i.test(manualTracking)
  const manualUrl = manualIsRoyalMail
    ? (validRoyalMailReference ? `https://www.royalmail.com/track-your-item#/tracking-results/${encodeURIComponent(manualTracking.toUpperCase())}` : '')
    : manual?.url.trim() || ''
  const manualReady = !!manual?.carrier.trim() && !!manualTracking && manualUrl.startsWith('https://')

  const gbp = (pence: number) => `£${(pence / 100).toFixed(2)}`

  // RM services booked via Parcel2Go carry S10 numbers — link to Royal Mail's
  // own tracking (richer events) instead of the broker page.
  const shipTrackUrl = (s: Shipment) =>
    s.tracking_number && /^[A-Z]{2}\d{9}GB$/i.test(s.tracking_number)
      ? `https://www.royalmail.com/track-your-item#/tracking-results/${encodeURIComponent(s.tracking_number)}`
      : s.tracking_url

  // Days the courier can collect the return on — tomorrow onwards, but only
  // when somebody will actually be in. Shop is closed Tuesdays and Sundays.
  const collectionDays = () => {
    const days: string[] = []
    const d = new Date()
    while (days.length < 10) {
      d.setDate(d.getDate() + 1)
      if (d.getDay() !== 0 && d.getDay() !== 2) days.push(d.toISOString().slice(0, 10))
    }
    return days
  }
  const dayLabel = (d: string) =>
    new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })

  const load = async (updateAmount = true) => {
    try {
      const res = await fetch(`/api/jobs/${jobId}/hdmi-refund`,{cache:'no-store'})
      if (res.status === 404) { setMissing(true); return }
      const data = await res.json()
      if (res.ok) {
        setInfo(data)
        setLoadError(false)
        if (updateAmount) setAmount(gbp(data.refundable_pence).replace('£', ''))
      } else { setLoadError(true) }
    } catch { setLoadError(true) }
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); if(['READY_TO_COLLECT','POSTAL_DISPATCHED','COMPLETED'].includes(jobStatus||'')){const timer=setInterval(()=>void load(false),30000);return()=>clearInterval(timer)} }, [jobId, jobStatus])

  if (missing) return <p className="text-sm text-gray-500">Postal booking not found.</p>
  if (!info) return <div className="py-6 text-center text-sm text-gray-500">{loadError ? <><p>Could not load booking details.</p><button type="button" onClick={() => void load()} className="mt-3 font-bold text-primary underline">Try again</button></> : 'Loading postal booking…'}</div>

  const issue = async () => {
    setBusy(true); setMessage(null)
    try {
      const parsed = Math.round(parseFloat(amount || '0') * 100)
      const res = await fetch(`/api/jobs/${jobId}/hdmi-refund`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed > 0 ? { amount_pence: parsed } : {}),
      })
      const data = await res.json()
      if (res.ok) {
        setMessage({ ok: true, text: `Refunded ${gbp(data.refunded_pence)} — customer is being emailed.` })
        await load()
        onChanged?.()
      } else {
        setMessage({ ok: false, text: data.error || 'Refund failed' })
      }
    } catch {
      setMessage({ ok: false, text: 'Refund failed — check Stripe' })
    }
    setBusy(false); setConfirming(false)
  }

  const dispatch = async () => {
    if (manual && !manualReady) return
    if (!manual && !window.confirm(`Book and pay for collection on ${dayLabel(collectDay || collectionDays()[0])}? Deliver to ${info.address}, ${info.town}, ${info.postcode}.`)) return
    setDispatching(true); setMessage(null)
    try {
      const res = await fetch(`/api/jobs/${jobId}/hdmi-dispatch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(manual ? { carrier: manual.carrier.trim(), tracking: manualIsRoyalMail ? manualTracking.toUpperCase() : manualTracking, url: manualUrl } : { collectionDate: collectDay || collectionDays()[0] }),
      })
      const data = await res.json()
      if (res.ok) {
        setMessage({ ok: true, text: `Return ${manual ? 'tracking saved' : 'booked'} — ${data.carrier || 'courier'} ${data.tracking || ''}. Customer is being emailed.` })
        setManual(null)
        await load()
        onChanged?.()
      } else {
        setMessage({ ok: false, text: data.error || 'Dispatch failed' })
      }
    } catch {
      setMessage({ ok: false, text: 'Dispatch failed — check the connection' })
    }
    setDispatching(false)
  }

  const returned = info.shipments.find(s=>s.direction==='return')
  const review = info.review_request
  const reviewLabels: Record<string,string> = {awaiting_delivery:'Awaiting confirmed delivery',waiting_48h:'Waiting 48 hours after delivery',eligible:'Ready for automatic email',held:'Paused by staff',warranty_open:'Paused — unresolved warranty ticket',review_received:'Review already received',not_eligible:'Not eligible',unavailable:'Could not check review status'}
  const saveReturnStatus = async () => {
    if(!returned || !returnStatus || deliveryEvidence.trim().length<10)return
    if(returnStatus==='delivered' && !window.confirm('Confirm the customer has received their console? This completes the repair.'))return
    setDispatching(true);setMessage(null)
    try{
      const res=await fetch(`/api/jobs/${jobId}/hdmi-dispatch`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({returnStatus,expectedStatus:returned.status,evidence:deliveryEvidence.trim()})})
      const data=await res.json()
      if(!res.ok)throw new Error(data.error||'Status not saved')
      setReturnStatus('');setDeliveryEvidence('');await load();onChanged?.();setMessage({ok:true,text:data.delivered?'Delivery confirmed — repair completed. Review email due after 48 hours if eligible.':'Courier status saved — customer tracking updated.'})
    }catch(e){setMessage({ok:false,text:e instanceof Error?e.message:'Status update failed'})}
    finally{setDispatching(false)}
  }

  const setReviewHold = async (hold:boolean) => {
    setDispatching(true);setMessage(null)
    try{
      const res=await fetch(`/api/jobs/${jobId}/hdmi-dispatch`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({holdReview:hold})})
      const data=await res.json()
      if(!res.ok)throw new Error(data.error||'Review preference not saved')
      await load(false);setMessage({ok:true,text:hold?'Review request paused.':'Review request can proceed once eligible.'})
    }catch(e){setMessage({ok:false,text:e instanceof Error?e.message:'Review preference not saved'})}
    finally{setDispatching(false)}
  }

  const saveConfirmedAddress = async () => {
    if(!addressEdit?.confirmed)return
    setDispatching(true);setMessage(null)
    try{
      const res=await fetch(`/api/jobs/${jobId}/hdmi-dispatch`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({recordConfirmedAddress:true,...addressEdit})})
      const data=await res.json()
      if(!res.ok)throw new Error(data.error||'Address not saved')
      setAddressEdit(null);await load(false);setMessage({ok:true,text:'Confirmed return address recorded. Use it for postage.'})
    }catch(e){setMessage({ok:false,text:e instanceof Error?e.message:'Could not save return address'})}
    finally{setDispatching(false)}
  }
  const beginManualPostage = async () => {
    if (!window.confirm('Lock the verified delivery address before buying postage?')) return
    setDispatching(true); setMessage(null)
    try {
      const res=await fetch(`/api/jobs/${jobId}/hdmi-dispatch`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({lockReturnAddress:true})})
      const data=await res.json()
      if(!res.ok)throw new Error(data.error||'Could not lock the return address')
      setInfo(old=>old?{...old,address:data.address,town:data.town,postcode:data.postcode,return_address_locked_at:data.return_address_locked_at}:old)
      setManual({carrier:'Royal Mail',tracking:'',url:''})
      await load(false)
    }catch(e){setMessage({ok:false,text:e instanceof Error?e.message:'Could not lock address — do not buy postage yet.'})}
    finally{setDispatching(false)}
  }

  const printManualAddressLabel = () => {
    if (!info.return_address_locked_at || !info.address || !info.postcode) {
      setMessage({ok:false,text:'Lock and check the delivery address before printing.'})
      return
    }
    const printWindow = window.open('', '_blank', 'width=650,height=650')
    if (!printWindow) { setMessage({ok:false,text:'Allow pop-ups to open the printable address label.'}); return }
    printWindow.opener = null
    const doc = printWindow.document
    doc.title = `Return address label – ${info.reference}`
    const style = doc.createElement('style')
    style.textContent = `@page{size:A4;margin:12mm}body{margin:0;padding:8px;background:#fff;color:#000;font-family:Arial,sans-serif}button{font:16px Arial;padding:10px 18px;margin:8px 0 16px}.label{box-sizing:border-box;width:100mm;min-height:77mm;border:1px solid #555;padding:6mm;display:flex;flex-direction:column;justify-content:space-between;break-inside:avoid}.kind{font-size:9pt;letter-spacing:.06em;text-transform:uppercase;color:#444}.recipient{font-size:17pt;line-height:1.24;font-weight:600;margin:4mm 0;white-space:pre-line;overflow-wrap:anywhere}.postcode{font-size:20pt;font-weight:800}.sender{font-size:9pt;line-height:1.3;border-top:1px solid #aaa;padding-top:3mm}.notice{font-size:8pt;margin-top:2mm;color:#444}@media print{button{display:none}body{padding:0}}`
    doc.head.append(style)
    const print = doc.createElement('button');print.textContent='Print / save as PDF';print.onclick=()=>printWindow.print();doc.body.append(print)
    const label = doc.createElement('div');label.className='label';doc.body.append(label)
    const add = (parent:HTMLElement,cls:string,value:string) => {const el=doc.createElement('div');el.className=cls;el.textContent=value;parent.append(el);return el}
    add(label,'kind','Delivery address')
    const recipient=add(label,'recipient',[info.name,info.address,info.town].filter(Boolean).join('\n'))
    add(recipient,'postcode',info.postcode.toUpperCase())
    add(label,'sender','Return to sender: New Forest Device Repairs, 5A New Street, Lymington, SO41 9BH')
    add(label,'notice','Address label only — postage must be purchased separately.')
  }

  const printReturnSlip = () => {
    const summary = (returnSummary ?? (repairOutcome === 'unrepaired' ? '' : repairType || 'HDMI port replacement')).trim()
    if (!summary) { setMessage({ok:false,text:'Enter the work carried out before printing.'}); return }
    const printWindow = window.open('', '_blank', 'width=780,height=760')
    if (!printWindow) { setMessage({ ok: false, text: 'Allow pop-ups to open the printable packing sheet.' }); return }
    printWindow.opener = null
    const doc = printWindow.document
    doc.title = `Return packing sheet – ${info.reference}`
    const style = doc.createElement('style')
    style.textContent = `@page{size:A4;margin:18mm}body{font:15px/1.55 Arial,sans-serif;color:#17202e;background:white;max-width:170mm;margin:24px auto;padding:16px}h1{font-size:25px;margin:0 0 3px}h2{font-size:16px;margin:24px 0 5px}p{margin:5px 0;white-space:pre-wrap}.brand{font-size:14px;font-weight:bold;letter-spacing:.06em;color:#20578a}.meta{padding:12px 0;border-block:1px solid #cbd5e1;margin:18px 0}button{padding:8px 16px;margin-bottom:22px}@media print{button{display:none}body{margin:0;padding:0;color:#111}}`
    doc.head.append(style)
    const add = (tag: string, value: string, className = '') => { const el = doc.createElement(tag); el.textContent = value; if (className) el.className = className; doc.body.append(el); return el }
    const button = doc.createElement('button'); button.textContent = 'Print / save as PDF'; button.onclick = () => printWindow.print(); doc.body.append(button)
    add('p', 'PS5 HDMI REPAIR  ·  NEW FOREST DEVICE REPAIRS', 'brand')
    add('h1', 'Thank you for choosing us')
    add('p', `Hi ${info.name.split(' ')[0] || 'there'}, thank you for trusting us with your console. We appreciate your business.`)
    add('p', `Booking: ${info.reference}\nCustomer: ${info.name}\nConsole: ${MODEL_LABELS[info.model] || 'PS5'}`, 'meta')
    add('h2', 'Work carried out')
    add('p', summary)
    add('h2', 'Repair outcome')
    add('p', repairOutcome === 'unrepaired' ? 'Returned without a successful repair.' : 'Workshop testing completed. Please check your console on arrival.')
    if (returnNotes.trim()) { add('h2', 'Technician advice'); add('p', returnNotes.trim()) }
    add('h2', 'Need help in the future?')
    add('p', 'Keep this reference if you need to contact us about your repair. We also offer repairs for consoles, computers, phones and tablets.')
    add('p', 'ps5hdmirepair.co.uk  |  ps5hdmirepair@gmail.com\nNew Forest Device Repairs, 5A New Street, Lymington SO41 9BH\nnewforestdevicerepairs.co.uk')
  }

  const balanceDue = Math.max(0, info.total_pence - info.paid_pence)
  const canDispatch = !info.cancelled && !info.dispatched_at && !!info.testing_completed_at && balanceDue === 0
  const waitingUntil = !info.early_start && new Date(info.cancellation_ends) > new Date() ? new Date(info.cancellation_ends) : null

  const row = (label: string, value: string | null | undefined) =>
    value ? (
      <div className="flex justify-between gap-3 text-sm">
        <span className="text-gray-500 dark:text-gray-400 flex-shrink-0">{label}</span>
        <span className="font-semibold text-gray-900 dark:text-gray-100 text-right">{value}</span>
      </div>
    ) : null

  return (
    <div className="w-full bg-blue-50 dark:bg-blue-950/30 rounded-2xl p-4 border-2 border-blue-200 dark:border-blue-800 space-y-3">
      <div className="flex items-center justify-center gap-2">
        <Package className="h-4 w-4 text-blue-600 dark:text-blue-400" />
        <h3 className="text-sm font-black text-blue-800 dark:text-blue-300 uppercase tracking-wide">
          Postal HDMI repair · {info.reference}
        </h3>
      </div>
      {info.cancelled && (
        <p className="text-center text-xs font-bold text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/30 rounded-lg py-1.5">
          CANCELLED — fully refunded
        </p>
      )}

      {/* What's next */}
      {!info.cancelled && !info.dispatched_at && (
        <div className={`rounded-xl p-3 text-sm font-semibold ${balanceDue > 0 && info.testing_completed_at ? 'bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-200' : 'bg-white text-gray-800 dark:bg-gray-900 dark:text-gray-200'}`}>
          {!info.testing_completed_at
            ? 'Complete the guided final testing step — the customer is then emailed to pay any balance.'
            : balanceDue > 0
              ? `Waiting for the customer to pay ${gbp(balanceDue)} — they have the link. Do not post until it clears.`
              : 'Paid in full · ready to send'}
        </div>
      )}

      {/* Keep the effective return destination separate from any historical addresses. */}
      <section className="bg-white dark:bg-gray-900 rounded-xl p-3 space-y-3">
        <div className="rounded-lg border-2 border-green-500 bg-green-50 dark:bg-green-950/30 p-3 space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <p className="text-xs font-bold text-green-800 dark:text-green-300 uppercase">Current return address</p>
            <span className="text-[10px] font-bold rounded-full bg-green-700 text-white px-2 py-1">USE THIS</span>
          </div>
          <p className="text-base font-bold text-gray-900 dark:text-gray-100">{info.name}</p>
          {info.address&&<p className="text-sm text-gray-800 dark:text-gray-200 whitespace-pre-line">{info.address}</p>}
          {info.town&&<p className="text-sm text-gray-800 dark:text-gray-200">{info.town}</p>}
          <p className="text-lg font-black text-gray-900 dark:text-gray-100">{info.postcode?.toUpperCase()||'Address not entered'}</p>
          <p className="text-xs font-semibold text-green-800 dark:text-green-300">{info.return_address_verified_at?'Change authorised by customer':'Address supplied at booking'}{info.return_address_locked_at?' · locked for postage':''}</p>
        </div>
        {info.original_return_address&&<div className="rounded-lg bg-gray-100 dark:bg-gray-800 p-3 space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <p className="text-xs font-bold text-gray-600 dark:text-gray-300 uppercase">Original booking address</p>
            <span className="text-[10px] font-bold text-gray-600 dark:text-gray-300 border border-gray-400 rounded-full px-2 py-0.5">NOT FOR RETURN</span>
          </div>
          <p className="text-xs text-gray-600 dark:text-gray-300">{[info.original_return_address.address,info.original_return_address.town].filter(Boolean).join(', ')}</p>
          <p className="text-xs font-bold text-gray-700 dark:text-gray-200">{info.original_return_address.postcode}</p>
        </div>}
        {info.return_address_verified_at&&<details className="border-t border-gray-200 dark:border-gray-700 pt-2 text-xs">
          <summary className="cursor-pointer font-semibold text-gray-600 dark:text-gray-300">Address change history</summary>
          <ol className="mt-2 space-y-3 border-l-2 border-gray-200 dark:border-gray-700 pl-3">
            {(info.return_address_history||[]).map((change,index,changes)=><li className="space-y-1" key={change.id}>
              <p className="font-bold text-gray-900 dark:text-gray-100">{new Date(change.verified_at).toLocaleString('en-GB',{dateStyle:'medium',timeStyle:'short'})}</p>
              <p className="text-gray-600 dark:text-gray-300">Changed from <b>{change.original_address?.postcode||'previous address'}</b> to <b>{change.postcode}</b>{index===changes.length-1?' · current':''}</p>
              {index!==changes.length-1&&<p className="text-gray-500">{[change.address,change.town,change.postcode].filter(Boolean).join(', ')}</p>}
              <p className="text-green-700 dark:text-green-400">{change.verification_method==='staff_email_confirmation'?'Written email authorisation recorded by staff':'Verified with customer email code'}</p>
              {change.evidence&&<p className="break-words text-gray-600 dark:text-gray-300">{change.evidence}</p>}
              {change.verified_by&&<p className="text-gray-500">Recorded by {change.verified_by}</p>}
            </li>)}
            {!(info.return_address_history||[]).length&&<li className="space-y-1"><p>{new Date(info.return_address_verified_at).toLocaleString('en-GB')}</p><p className="font-semibold">Customer authorisation recorded</p>{info.return_address_evidence&&<p className="break-words">{info.return_address_evidence}</p>}</li>}
          </ol>
        </details>}
        <details className="text-xs text-gray-500"><summary className="cursor-pointer">Customer contact details</summary>
          {info.phone&&<p className="mt-1">{info.phone}</p>}<p>{info.email}</p>
        </details>
      </section>

      {canDispatch && (
        <section className="bg-white dark:bg-gray-900 rounded-xl p-3 space-y-3">
          <h4 className="text-base font-bold">Choose how to send it</h4>
          {manual ? (
            <div className="space-y-2">
              <p className="text-sm font-semibold">1. Print the address label or buy postage online.</p>
              <button type="button" onClick={printManualAddressLabel} disabled={!info.return_address_locked_at} className="w-full rounded-lg bg-gray-900 text-white py-3 text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50"><Printer className="h-4 w-4"/> Print address label</button>
              <p className="text-xs text-gray-500">Address only — buy postage at the Post Office or online.</p>
              <a href="https://send.royalmail.com/" target="_blank" rel="noreferrer" className="block text-center w-full rounded-lg bg-blue-600 text-white font-bold py-3">Buy Royal Mail postage ↗</a>
              <p className="text-sm font-semibold">2. Enter the return tracking number.</p>
              <label className="block text-xs font-semibold">Carrier<input value={manual.carrier} onChange={e=>setManual({...manual,carrier:e.target.value,url:''})} className="w-full rounded-lg border p-2 text-sm dark:bg-gray-800"/></label>
              <label className="block text-xs font-semibold">Tracking number<input value={manual.tracking} onChange={e=>setManual({...manual,tracking:e.target.value})} placeholder="Reference on postage receipt" autoCapitalize="characters" autoCorrect="off" spellCheck={false} className="w-full rounded-lg border p-2 text-sm dark:bg-gray-800"/></label>
              {manualIsRoyalMail ? (manualUrl ? <a href={manualUrl} target="_blank" rel="noreferrer" className="block text-xs font-semibold text-blue-700 dark:text-blue-300">Check reference on Royal Mail ↗</a> : <p className="text-xs text-gray-500">Enter the letters and numbers from your Royal Mail receipt.</p>) : <label className="block text-xs font-semibold">Tracking link (other couriers)<input value={manual.url} onChange={e=>setManual({...manual,url:e.target.value})} placeholder="https://" className="w-full rounded-lg border p-2 text-sm dark:bg-gray-800"/></label>}
              <button onClick={dispatch} disabled={dispatching||!manualReady} className="w-full bg-green-700 text-white font-bold py-3 rounded-lg disabled:opacity-50">Save tracking and notify customer</button>
              <button onClick={()=>setManual(null)} className="text-xs font-bold text-gray-500">Close manual postage</button>
            </div>
          ) : (
            <>
              <button onClick={beginManualPostage} disabled={dispatching} className="w-full rounded-xl bg-blue-600 text-white py-3 font-bold text-sm disabled:opacity-50">Buy postage yourself / Post Office drop-off</button>
              <p className="text-xs text-gray-500">Locks the confirmed address; enter the tracking number after buying postage.</p>
              <details className="border rounded-xl p-3 space-y-2">
                <summary className="font-bold text-sm cursor-pointer">Book courier collection instead</summary>
                <p className="text-xs text-gray-500">Collection from the workshop: 5A New Street, Lymington, SO41 9BH</p>
                <p className="text-sm font-semibold">{info.return_service_name||'Chosen courier service'}</p>
                <label className="flex items-center justify-between gap-2 text-xs font-bold">Collection date<select value={collectDay||collectionDays()[0]} onChange={e=>setCollectDay(e.target.value)} className="rounded-lg border p-2 text-sm dark:bg-gray-800">{collectionDays().map(d=><option key={d} value={d}>{dayLabel(d)}</option>)}</select></label>
                <button onClick={dispatch} disabled={dispatching} className="w-full rounded-xl bg-blue-600 text-white font-bold py-3 text-sm disabled:opacity-50">{dispatching?'Booking return…':'Book and pay for collection'}</button>
              </details>
            </>
          )}
        </section>
      )}
      {message&&<p role="status" className={`rounded-lg p-2 text-sm font-semibold ${message.ok?'text-green-700 bg-green-50':'text-red-700 bg-red-50'}`}>{message.text}</p>}
      {/* Courier shipments — inbound + return journeys */}
      {(info.shipments || []).some(s=>s.direction==='return') && (
        <div className="space-y-1.5">
          {info.shipments.filter(s=>s.direction==='return').map((s) => (
            <div key={s.direction} className="bg-white dark:bg-gray-900 rounded-xl p-3 space-y-1">
              <p className="text-[10px] font-black uppercase tracking-wide text-gray-400">
                {s.direction === 'inbound' ? 'To workshop' : 'Return to customer'}
              </p>
              <div className="flex justify-between gap-2 text-sm">
                <span className="font-semibold text-gray-900 dark:text-gray-100">{s.service_name || s.courier}</span>
                <span className={`text-xs font-bold ${s.error || s.status === 'exception' ? 'text-red-600' : s.status === 'delivered' ? 'text-green-600' : 'text-blue-600 dark:text-blue-400'}`}>
                  {s.error ? 'ERROR' : s.status === 'exception' ? 'PROBLEM — check tracking' : !s.collection_date && ['royalmail','dpd','manual'].includes(s.courier) && ['booked','pending','label_ready'].includes(s.status) ? 'Posted · awaiting first scan' : s.status === 'in_transit' ? 'In transit to customer' : s.status.replace(/_/g, ' ')}
                </span>
              </div>
              {s.tracking_number && (
                <p className="text-xs text-gray-500 dark:text-gray-400 truncate">{s.tracking_number}</p>
              )}
              {s.collection_date && (
                <p className="text-xs text-gray-500 dark:text-gray-400">Collection: {s.collection_date}</p>
              )}
              <div className="flex gap-3">
                {(s.tracking_url || (s.tracking_number && /^[A-Z]{2}\d{9}GB$/i.test(s.tracking_number))) && (
                  <a href={shipTrackUrl(s)!} target="_blank" rel="noreferrer" className="text-xs font-bold text-blue-700 dark:text-blue-300 hover:underline">Track</a>
                )}
                {s.label_url && (
                  <a href={s.label_url} target="_blank" rel="noreferrer" className="text-xs font-bold text-blue-700 dark:text-blue-300 hover:underline">Label</a>
                )}
              </div>
              {s.error && <p className="text-xs text-red-600">{s.error}</p>}
            </div>
          ))}
        </div>
      )}

      {!info.cancelled && info.dispatched_at && returned && !['delivered','cancelled'].includes(returned.status) && <section className="rounded-xl bg-white dark:bg-gray-900 p-3 space-y-3">
        <h4 className="font-bold text-sm">Update return tracking</h4>
        <p className="text-xs text-gray-500">Check the carrier’s tracking before saving. If there is no new scan, leave the status unchanged.</p>
        <label className="block text-xs font-semibold">Verified status
          <select value={returnStatus} onChange={e=>setReturnStatus(e.target.value)} className="block w-full rounded-lg border p-2 text-sm dark:bg-gray-800">
            <option value="">Choose status</option>
            {returned.status!=='out_for_delivery'&&returned.status!=='in_transit'&&<option value="in_transit">Accepted / in transit</option>}
            {returned.status!=='out_for_delivery'&&<option value="out_for_delivery">Out for delivery</option>}
            <option value="delivered">Delivered — complete repair</option>
            {returned.status!=='exception'&&<option value="exception">Delivery problem</option>}
          </select>
        </label>
        <label className="text-xs font-semibold block">Evidence (tracking scan and date/time, or customer confirmation)<textarea value={deliveryEvidence} onChange={e=>setDeliveryEvidence(e.target.value)} maxLength={1000} rows={2} className="block w-full rounded-lg border p-2 text-sm dark:bg-gray-800" placeholder="e.g. Royal Mail shows item delivered on…"/></label>
        <button type="button" disabled={dispatching||!returnStatus||deliveryEvidence.trim().length<10} onClick={saveReturnStatus} className="w-full rounded-lg bg-green-700 text-white p-3 font-bold disabled:opacity-50">{returnStatus==='delivered'?'Confirm delivered & complete repair':'Save courier status'}</button>
      </section>}
      {info.dispatched_at && review && <section className="rounded-xl bg-white dark:bg-gray-900 p-3 space-y-2">
        <h4 className="font-bold text-sm">Review request</h4>
        <p className="text-sm font-semibold">{review.sent_at?'Email sent':review.gate!=='eligible'?reviewLabels[review.gate]||'Checking status':review.error?'Email needs attention':review.queued?'Queued for email':reviewLabels.eligible}</p>
        {review.sent_at&&<p className="text-xs text-gray-500">{new Date(review.sent_at).toLocaleString('en-GB')}</p>}
        {!review.sent_at&&review.due_at&&<p className="text-xs text-gray-500">Earliest send: {new Date(review.due_at).toLocaleString('en-GB')}</p>}
        {!review.sent_at&&review.error&&<p className="text-xs text-red-600">{review.error}</p>}
        {!review.sent_at&&review.can_hold&&review.gate!=='review_received'&&<button type="button" disabled={dispatching} onClick={()=>void setReviewHold(!review.held)} className="rounded-lg border px-3 py-2 text-xs font-bold disabled:opacity-50">{review.held?'Resume review request':'Pause review request (customer issue)'}</button>}
        <p className="text-xs text-gray-500">One email only after delivery and the 48-hour wait, provided no recorded issue is outstanding.</p>
      </section>}
      {info.tracking_url && (
        <a href={info.tracking_url} target="_blank" rel="noreferrer" className="flex items-center justify-center gap-1.5 text-xs font-bold text-blue-700 dark:text-blue-300 hover:underline">
          <ExternalLink className="h-3.5 w-3.5" /> Customer tracking page
        </a>
      )}

      {!info.cancelled && info.testing_completed_at && (
        <details className="bg-white dark:bg-gray-900 rounded-xl p-3 space-y-2">
          <summary className="text-sm font-bold cursor-pointer">Print return packing sheet</summary>
          <p className="text-xs text-gray-500 dark:text-gray-400">Review the work actually carried out. Add only information intended for the customer.</p>
          <label className="block text-xs font-semibold">Work carried out
            <textarea maxLength={500} rows={2} value={returnSummary ?? (repairOutcome === 'unrepaired' ? '' : repairType || 'HDMI port replacement')} onChange={e => setReturnSummary(e.target.value)} className="block w-full rounded-lg border p-2 text-sm dark:bg-gray-800" />
          </label>
          <label className="block text-xs font-semibold">Customer advice (optional)
            <textarea maxLength={400} rows={2} value={returnNotes} onChange={e => setReturnNotes(e.target.value)} className="block w-full rounded-lg border p-2 text-sm dark:bg-gray-800" />
          </label>
          <button type="button" onClick={printReturnSlip} className="w-full rounded-lg bg-gray-900 text-white font-bold py-2 flex justify-center items-center gap-2"><Printer className="h-4 w-4"/> Print return packing sheet</button>
        </details>
      )}

      {!info.cancelled&&!info.dispatched_at&&info.testing_completed_at&&!info.return_address_locked_at&&!info.shipments.some(s=>s.direction==='return')&&<details className="bg-white dark:bg-gray-900 rounded-xl p-3 space-y-2"><summary className="font-bold text-sm cursor-pointer">Change delivery address / authorisation</summary>
      <section className="bg-white dark:bg-gray-900 rounded-xl p-3 space-y-2">
        {!addressEdit?<button className="text-sm font-bold text-blue-700 dark:text-blue-300" onClick={()=>setAddressEdit({address:'',town:'',postcode:'',evidence:'',confirmed:false})}>Record customer-confirmed address change</button>:
        <><h4 className="text-sm font-bold">New delivery address</h4><p className="text-xs text-gray-500">Only use this after receiving written authorisation from the original booking email address ({info.email}). Otherwise use the customer’s verification-code option.</p>
        {(['address','town','postcode','evidence'] as const).map(k=><label key={k} className="block text-xs font-semibold">{k==='address'?'Street address':k==='town'?'Town or city':k==='postcode'?'UK postcode':'Evidence (reply date, message reference and what was confirmed)'}<input className="w-full rounded-lg border p-2 text-sm dark:bg-gray-800" value={addressEdit[k]} maxLength={k==='evidence'?1000:k==='address'?250:k==='town'?80:9} onChange={e=>setAddressEdit({...addressEdit,[k]:e.target.value})}/></label>)}
        <label className="flex gap-2 text-xs"><input type="checkbox" checked={addressEdit.confirmed} onChange={e=>setAddressEdit({...addressEdit,confirmed:e.target.checked})}/>I verified the original booking email and the customer’s explicit permission to send the console to this address.</label>
        <button className="w-full rounded-lg bg-blue-700 text-white p-2 text-sm font-bold disabled:opacity-50" disabled={dispatching||!addressEdit.confirmed||!addressEdit.address.trim()||!addressEdit.town.trim()||!addressEdit.postcode.trim()||addressEdit.evidence.trim().length<12} onClick={saveConfirmedAddress}>Save verified return address</button>
        <button className="text-xs font-bold" onClick={()=>setAddressEdit(null)}>Cancel</button></>}
      </section>
      </details>}
      <details className="bg-white dark:bg-gray-900 rounded-xl p-3 space-y-2">
        <summary className="text-sm font-bold cursor-pointer">Inbound tracking and booking details</summary>
        {info.shipments.filter(s=>s.direction==='inbound').map(s=><div key={s.direction} className="text-sm space-y-1"><p>{s.service_name||s.courier} · {s.status.replace(/_/g,' ')}</p>{s.tracking_number&&<p>{s.tracking_number}</p>}{s.collection_date&&<p>Collection: {s.collection_date}</p>}<div className="flex gap-3">{shipTrackUrl(s)&&<a href={shipTrackUrl(s)!} target="_blank" rel="noreferrer" className="text-xs font-bold text-blue-700 dark:text-blue-300">Track</a>}{s.label_url&&<a href={s.label_url} target="_blank" rel="noreferrer" className="text-xs font-bold text-blue-700 dark:text-blue-300">Label</a>}</div>{s.error&&<p className="text-xs text-red-600">{s.error}</p>}</div>)}
      <div className="space-y-1">
        {row('Console', MODEL_LABELS[info.model] || 'PS5')}
        {row('Inbound', `${info.inbound_service_name || SHIPPING_LABELS[info.shipping] || info.shipping}${info.inbound_service_name !== 'Customer posts it themselves' && info.shipping !== 'self' ? (info.label_sent ? ' — booked' : ' — not booked yet') : ''}`)}
        {row('Return', info.return_service_name || RETURN_LABELS[info.return_service] || info.return_service)}
        {row('Paid', `${gbp(info.paid_pence)} of ${gbp(info.total_pence)}`)}
        {row('Start', info.early_start ? 'Customer asked for repair on arrival' : waitingUntil ? `Wait until ${waitingUntil.toLocaleDateString('en-GB')} (cancellation period)` : 'Cancellation period over — OK to repair')}
        {row('Testing done', info.testing_completed_at ? new Date(info.testing_completed_at).toLocaleDateString('en-GB') : null)}
        {info.dispatched_at && info.carrier && row('Dispatched', `${info.carrier} · ${info.carrier_tracking}`)}
      </div>

      {info.carrier_url && (
        <a href={info.carrier_url} target="_blank" rel="noreferrer" className="flex items-center justify-center gap-1.5 text-xs font-bold text-blue-700 dark:text-blue-300 hover:underline">
          <Truck className="h-3.5 w-3.5" /> Carrier tracking
        </a>
      )}


      </details>
      {/* Refund controls */}
      <details className="bg-white dark:bg-gray-900 rounded-xl p-3 space-y-3"><summary className="text-sm font-bold cursor-pointer">Refund options</summary>
        <div className="flex justify-between text-sm">
          <span className="text-gray-500 dark:text-gray-400">Refundable</span>
          <span className="font-bold text-gray-900 dark:text-gray-100">{gbp(info.refundable_pence)}</span>
        </div>

        {info.refundable_pence > 0 ? (
          <>
            <div className="flex items-center space-x-2">
              <div className="relative flex-1">
                <PoundSterling className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  max={(info.refundable_pence / 100).toFixed(2)}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="w-full pl-9 pr-3 py-2.5 rounded-xl border-2 border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 font-bold text-sm"
                  placeholder="Amount"
                />
              </div>
              <button
                onClick={() => setAmount((info.refundable_pence / 100).toFixed(2))}
                className="text-xs font-bold text-primary hover:underline whitespace-nowrap"
                type="button"
              >
                Full refund
              </button>
            </div>

            {confirming ? (
              <div className="space-y-2">
                <div className="flex items-start space-x-2 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-xl p-3">
                  <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 flex-shrink-0" />
                  <p className="text-xs text-amber-800 dark:text-amber-200">
                    Refund <b>£{amount}</b> to the customer&apos;s card? This cannot be undone.
                  </p>
                </div>
                <div className="flex space-x-2">
                  <button
                    onClick={issue}
                    disabled={busy}
                    className="flex-1 bg-red-600 hover:bg-red-700 text-white font-bold py-2.5 rounded-xl text-sm disabled:opacity-50"
                  >
                    {busy ? 'Refunding…' : 'Confirm refund'}
                  </button>
                  <button
                    onClick={() => setConfirming(false)}
                    className="px-4 py-2.5 rounded-xl text-sm font-bold text-gray-600 dark:text-gray-300 bg-gray-200 dark:bg-gray-700"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <button
                onClick={() => setConfirming(true)}
                disabled={busy}
                className="w-full bg-gray-900 hover:bg-black dark:bg-gray-700 dark:hover:bg-gray-600 text-white font-bold py-2.5 rounded-xl text-sm flex items-center justify-center space-x-2 disabled:opacity-50"
              >
                <RotateCcw className="h-4 w-4" />
                <span>Issue refund</span>
              </button>
            )}
          </>
        ) : (
          <p className="text-xs text-center text-gray-500 dark:text-gray-400">
            {info.cancelled ? 'Fully refunded — booking cancelled' : 'Nothing to refund yet'}
          </p>
        )}
      </details>

      {info.dispatched_at && <PostalReviewModeration jobId={jobId} />}


    </div>
  )
}
