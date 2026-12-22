'use client'
import {useEffect,useState} from 'react'
type Review={rating:number;comment:string;display_name:string;consent_to_publish:boolean;created_at:string;published_at:string|null}
export default function PostalReviewModeration({jobId}:{jobId:string}){
 const [review,setReview]=useState<Review|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 const endpoint=`/api/jobs/${jobId}/postal-review`
 useEffect(()=>{let active=true;fetch(endpoint,{cache:'no-store'}).then(async r=>{if(!r.ok)throw Error('Could not load review');return r.json()}).then(d=>{if(active)setReview(d.review)}).catch(e=>{if(active)setError(e.message)}).finally(()=>{if(active)setLoading(false)});return()=>{active=false}},[endpoint])
 async function change(action:'publish'|'unpublish'){
   if(action==='publish'&&!window.confirm('Publish this review on the PS5 website? Check for personal information first.'))return
   setBusy(true);setError('')
   try{const r=await fetch(endpoint,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({action})});const d=await r.json();if(!r.ok)throw Error(d.error||'Could not update review');setReview(d.review)}
   catch(e){setError((e as Error).message)}finally{setBusy(false)}
 }
 return <section className="rounded-xl border border-blue-200 bg-white dark:bg-gray-900 dark:border-blue-800 p-3 space-y-2"><h4 className="font-bold text-sm">Postal customer review</h4>
  {loading?<p className="text-xs text-gray-500">Checking review…</p>:review?<><p className="text-sm font-bold">{'★'.repeat(review.rating)}{'☆'.repeat(5-review.rating)} · {review.rating}/5 · {review.display_name}</p><p className="text-sm whitespace-pre-wrap break-words">{review.comment}</p><p className="text-xs text-gray-500">{review.published_at?'Published on PS5 website':review.consent_to_publish?'Permission granted — awaiting approval':'Private feedback — publication not authorised'}</p>{review.consent_to_publish&&<button type="button" disabled={busy} onClick={()=>void change(review.published_at?'unpublish':'publish')} className="w-full rounded-xl bg-primary text-white font-bold py-2.5 text-sm disabled:opacity-50">{busy?'Saving…':review.published_at?'Unpublish review':'Approve & publish review'}</button>}</>:<p className="text-xs text-gray-500">No review submitted yet. The request is sent after confirmed return delivery.</p>}
  {error&&<p role="alert" className="text-xs text-red-600">{error}</p>}
 </section>
}
