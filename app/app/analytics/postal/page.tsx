'use client'
import {useEffect,useState} from 'react'
import Link from 'next/link'
import {ArrowLeft,RefreshCw} from 'lucide-react'

type Row = Record<string,string|number>
type Data = {rows:Row[];range:{start:string;end:string};allHdmiPaidBookings:number}
const sum=(rows:Row[],key:string)=>rows.reduce((n,r)=>n+(Number(r[key])||0),0)
const percent=(n:number,d:number)=>d?((n/d)*100).toFixed(1)+'%':'—'
const title=(s:string)=>s==='ps5_hdmi'?'PS5 HDMI Repair':s.replaceAll('_',' ')
const pretty=(s:string)=>s==='home'?'Homepage':s.replaceAll('-',' ').replaceAll('_',' ')
const stages=[['sessions','Tracked sessions'],['engaged','Engaged'],['pricing','Pricing seen'],['form_views','Booking form seen'],['cta','Booking button clicked'],['booking_starts','Booking started'],['postage_steps','Postage step'],['quote_available','Postage quote available'],['review_steps','Payment review'],['checkout_starts','Checkout started'],['payment_attempts','Payment attempted'],['paid_sessions','Paid sessions']]
const buckets=(rows:Row[],key:string)=>{
 const map=new Map<string,Row[]>();for(const r of rows){const v=String(r[key]);map.set(v,[...(map.get(v)||[]),r]);}
 return [...map].map(([name,list])=>({name,visits:sum(list,'sessions'),engaged:sum(list,'engaged'),starts:sum(list,'booking_starts'),paid:sum(list,'paid_bookings'),quick:sum(list,'quick_exits')})).sort((a,b)=>b.visits-a.visits)
}
export default function PostalAnalytics(){
 const [days,setDays]=useState(7),[site,setSite]=useState('all'),[source,setSource]=useState('all'),[device,setDevice]=useState('all'),[data,setData]=useState<Data|null>(null),[error,setError]=useState(''),[revision,setRevision]=useState(0),[loading,setLoading]=useState(true)
 useEffect(()=>{const abort=new AbortController();setLoading(true);setError('');setData(null);fetch('/api/analytics/postal?days='+days,{cache:'no-store',signal:abort.signal}).then(async r=>{const json=await r.json();if(!r.ok)throw new Error(json.error||'Unable to load');return json}).then(setData).catch(e=>{if(!abort.signal.aborted)setError(e.message)}).finally(()=>{if(!abort.signal.aborted)setLoading(false)});return()=>abort.abort()},[days,revision])
 const all=data?.rows||[],rows=all.filter(r=>(site==='all'||r.site===site)&&(source==='all'||r.source===source)&&(device==='all'||r.device===device))
 const visits=sum(rows,'sessions'),engaged=sum(rows,'engaged'),paid=sum(rows,'paid_sessions')
 const cards=[['Tracked sessions',visits],['Engagement rate',percent(engaged,visits)],['Paid bookings',sum(rows,'paid_bookings')],['Paid session rate',percent(paid,visits)],['Quick exits',sum(rows,'quick_exits')],['Avg foreground time',visits?Math.round(sum(rows,'foreground_seconds')/visits)+'s':'—'],['Potential abandonment',sum(rows,'abandoned')],['Net payments attributed','£'+(sum(rows,'net_paid_pence')/100).toFixed(2)]]
 const selectClass='rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 p-2 text-sm'
 return <main className="p-4 md:p-6 max-w-6xl mx-auto space-y-5">
  <Link href="/app/analytics" className="inline-flex items-center gap-2 text-sm text-blue-600"><ArrowLeft className="w-4 h-4"/> Analytics</Link>
  <div className="flex items-start justify-between gap-3"><div><h1 className="text-2xl font-bold">Postal website analytics</h1><p className="text-sm text-gray-500">Consented visits, behaviour and verified payments · UK reporting dates</p></div><button onClick={()=>setRevision(n=>n+1)} aria-label="Refresh" className="rounded-lg border p-2"><RefreshCw className="w-5 h-5"/></button></div>
  <div className="flex flex-wrap gap-2">
   <select aria-label="Date range" value={days} onChange={e=>setDays(Number(e.target.value))} className={selectClass}>{[1,7,30,90].map(n=><option key={n} value={n}>{n===1?'Today':'Last '+n+' days'}</option>)}</select>
   <select aria-label="Website" value={site} onChange={e=>setSite(e.target.value)} className={selectClass}><option value="all">All websites</option>{[...new Set(['ps5_hdmi',...all.map(r=>String(r.site))])].map(s=><option key={s} value={s}>{title(s)}</option>)}</select>
   <select aria-label="Source" value={source} onChange={e=>setSource(e.target.value)} className={selectClass}><option value="all">All sources</option>{['google','other_search','other_referral','direct_or_unknown','internal_or_unknown'].map(s=><option key={s} value={s}>{pretty(s)}</option>)}</select>
   <select aria-label="Device" value={device} onChange={e=>setDevice(e.target.value)} className={selectClass}><option value="all">All devices</option><option value="mobile">Mobile viewport</option><option value="desktop">Desktop viewport</option></select>
  </div>
  {loading?<p role="status">Loading analytics…</p>:error?<p role="alert" className="text-red-600">{error}</p>:data&&<>
   <p className="text-xs text-gray-500">{data.range.start} – {data.range.end}. Only opted-in sessions. Search Console clicks and country data are separate; no IP-based geolocation is collected.</p>
   {!visits&&<div className="rounded-xl border p-4 text-sm">No measured sessions for this selection yet. New data will appear automatically after visitors accept optional analytics.</div>}
   <div className="grid grid-cols-2 md:grid-cols-4 gap-3">{cards.map(([label,value])=><div key={label} className="rounded-xl border p-3 dark:border-gray-700"><p className="text-xs text-gray-500">{label}</p><p className="text-2xl font-semibold mt-1">{value}</p></div>)}</div>
   {(site==='all'||site==='ps5_hdmi')&&source==='all'&&device==='all'&&<p className="text-sm border rounded-lg p-3">All PS5 HDMI booking records created in this period with positive payment, including unattributed and non-consenting customers: <strong>{data.allHdmiPaidBookings}</strong>. This is a separate booking-date total, not the session cohort.</p>}
   <div className="grid md:grid-cols-2 gap-4">
    <section className="rounded-xl border dark:border-gray-700 p-4 space-y-3"><h2 className="font-semibold">Booking journey</h2><p className="text-xs text-gray-500">Unique sessions at each stage. Visitors may skip stages.</p>{stages.map(([key,label])=>{const n=sum(rows,key);return <div key={key}><div className="flex justify-between gap-2 text-sm"><span>{label}</span><strong>{n} · {percent(n,visits)}</strong></div><div className="h-2 bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden"><div className="h-full bg-blue-500 rounded-full" style={{width:visits?Math.min(100,n/visits*100)+'%':'0%'}}/></div></div>})}</section>
    <section className="rounded-xl border dark:border-gray-700 p-4 space-y-4"><h2 className="font-semibold">Engagement and friction</h2><div className="space-y-2">{[25,50,75,90].map(n=><div key={n} className="flex justify-between text-sm"><span>Reached {n}% of a page</span><strong>{sum(rows,'scroll_'+n)} · {percent(sum(rows,'scroll_'+n),visits)}</strong></div>)}</div><hr/><div className="space-y-2">{[['research','Troubleshooting interactions'],['enquiries','Email link clicks'],['quote_failures','Postage quote failures'],['payment_errors','Payment or checkout errors'],['abandoned_details','Potential abandonment · details'],['abandoned_postage','Potential abandonment · postage'],['abandoned_checkout','Potential abandonment · review/checkout'],['abandoned_payment','Potential abandonment · payment']].map(([key,label])=><div key={key} className="flex justify-between gap-2 text-sm"><span>{label}</span><strong>{sum(rows,key)}</strong></div>)}</div><p className="text-xs text-gray-500">Quick exits: under 10 seconds and no interaction after 30 minutes. Potential abandonment: started a booking, no attributed payment and inactive for 24 hours. Returning customers may convert later.</p></section>
   </div>
   {([['landing_page','Landing pages'],['source','Traffic sources'],['day','Daily performance']] as const).map(([key,label])=><section key={key} className="rounded-xl border dark:border-gray-700 p-4 overflow-auto"><h2 className="font-semibold mb-3">{label}</h2><table className="w-full text-xs md:text-sm whitespace-nowrap"><thead className="text-gray-500"><tr><th className="text-left p-2">{key==='day'?'Date':'Source/page'}</th>{['Visits','Engaged','Quick exits','Started','Paid'].map(v=><th key={v} className="text-right p-2">{v}</th>)}</tr></thead><tbody>{buckets(rows,key).map(r=><tr key={r.name} className="border-t dark:border-gray-700"><td className="p-2">{key==='day'?r.name:pretty(r.name)}</td>{[r.visits,r.engaged,r.quick,r.starts,r.paid].map((n,i)=><td className="text-right p-2" key={i}>{n}</td>)}</tr>)}</tbody></table></section>)}
  </>}
 </main>
}
