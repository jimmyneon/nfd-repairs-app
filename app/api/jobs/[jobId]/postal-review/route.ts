import { NextRequest, NextResponse } from 'next/server'
import { workStaff } from '@/lib/work-log-server'
import { validWorkId, workHeaders } from '@/lib/job-work-log'
export const dynamic = 'force-dynamic'
const reply = (data:unknown,status=200)=>NextResponse.json(data,{status,headers:workHeaders})
async function access(request:NextRequest,jobId:string){
 const auth=await workStaff(request)
 if(auth.response)return auth
 if(!validWorkId(jobId))return {response:reply({error:'Invalid job'},400)}
 const {data:job,error:je}=await auth.db!.from('jobs').select('source').eq('id',jobId).maybeSingle()
 if(je)throw je
 if(job?.source!=='hdmi_repair_uk')return {response:reply({error:'Postal job not found'},404)}
 const {data:booking,error:be}=await auth.db!.from('hdmi_bookings').select('id').eq('job_id',jobId).maybeSingle()
 if(be)throw be
 if(!booking)return {response:reply({error:'Booking not found'},404)}
 return {...auth,bookingId:booking.id}
}
const fields='rating,comment,display_name,consent_to_publish,created_at,published_at'
export async function GET(request:NextRequest,{params}:{params:{jobId:string}}){
 try{const auth=await access(request,params.jobId);if(auth.response)return auth.response
 const {data,error}=await auth.db!.from('hdmi_reviews').select(fields).eq('booking_id',auth.bookingId).maybeSingle()
 if(error)throw error;return reply({review:data})
 }catch{return reply({error:'Could not load postal review'},503)}
}
export async function PATCH(request:NextRequest,{params}:{params:{jobId:string}}){
 try{const auth=await access(request,params.jobId);if(auth.response)return auth.response
 const {action}=await request.json();if(action!=='publish'&&action!=='unpublish')return reply({error:'Invalid action'},400)
 let update=auth.db!.from('hdmi_reviews').update({published_at:action==='publish'?new Date().toISOString():null}).eq('booking_id',auth.bookingId)
 if(action==='publish')update=update.eq('consent_to_publish',true)
 const {data,error}=await update.select(fields).maybeSingle()
 if(error)throw error;if(!data)return reply({error:'Review not found or customer has not consented to publication.'},409)
 return reply({review:data})
 }catch{return reply({error:'Could not update postal review'},503)}
}
