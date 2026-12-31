import {readFileSync} from 'fs'
import vm from 'vm'
import {beforeEach,describe,it,expect,vi} from 'vitest'
const workerSource=readFileSync('public/sw.js','utf8')
const currentCache=workerSource.match(/const CACHE_NAME = '([^']+)'/)![1]
let showNotification:any
let handlers:Record<string,(event:any)=>void>,fetcher:any,cache:any,caches:any
beforeEach(()=>{
 showNotification=vi.fn().mockResolvedValue(undefined)
 handlers={};fetcher=vi.fn().mockResolvedValue({fresh:true});cache={put:vi.fn(),addAll:vi.fn()}
 caches={match:vi.fn().mockResolvedValue({cached:true}),open:vi.fn().mockResolvedValue(cache),keys:vi.fn().mockResolvedValue(['nfd-repairs-v3','nfd-repairs-v4',currentCache]),delete:vi.fn().mockResolvedValue(true)}
 vm.runInNewContext(workerSource,{self:{registration:{showNotification},clients:{claim:vi.fn().mockResolvedValue(undefined)},location:{origin:'https://app.test'},addEventListener:(name:string,handler:any)=>handlers[name]=handler,skipWaiting:vi.fn()},caches,fetch:fetcher,URL})
})
describe('private customer content bypasses offline caches',()=>{
 it.each(['image','document',''])('checks API content against the server for %s requests',async destination=>{
  const request={url:'https://app.test/api/tracking/long-token/work-log?photo=entry',destination,mode:destination==='document'?'navigate':'cors',cache:'default'}
  let result:any;handlers.fetch({request,respondWith:(value:any)=>result=value})
  expect(await result).toEqual({fresh:true});expect(caches.match).not.toHaveBeenCalled();expect(cache.put).not.toHaveBeenCalled();expect(fetcher).toHaveBeenCalledWith(request,{cache:'no-store'})
 })
 it('does not fall back to a cached private photo after access changes or the network fails',async()=>{
  fetcher.mockRejectedValue(new Error('Offline'));let result:any
  handlers.fetch({request:{url:'https://app.test/api/jobs/job/work-log?photo=entry',destination:'image',mode:'cors'},respondWith:(value:any)=>result=value})
  await expect(result).rejects.toThrow('Offline');expect(caches.match).not.toHaveBeenCalled()
 })
 it('never stores or serves a cached invoice via a short link',async()=>{
  const request={url:'https://app.test/i/0123456789abcdef',destination:'document',mode:'navigate',cache:'default'}
  let result:any;handlers.fetch({request,respondWith:(value:any)=>result=value})
  expect(await result).toEqual({fresh:true});expect(fetcher).toHaveBeenCalledWith(request,{cache:'no-store'})
  expect(caches.match).not.toHaveBeenCalled();expect(cache.put).not.toHaveBeenCalled()
  fetcher.mockRejectedValue(new Error('Offline'))
  handlers.fetch({request,respondWith:(value:any)=>result=value})
  await expect(result).rejects.toThrow('Offline');expect(caches.match).not.toHaveBeenCalled()
 })
 it('continues to cache ordinary static assets',async()=>{
  let result:any;handlers.fetch({request:{url:'https://app.test/_next/static/style.css',destination:'style',mode:'cors'},respondWith:(value:any)=>result=value})
  expect(await result).toEqual({cached:true});expect(fetcher).not.toHaveBeenCalled()
 })
 it('removes the previous cache when activating the update',async()=>{
  let result:any;handlers.activate({waitUntil:(value:any)=>result=value});await result
  expect(caches.delete).toHaveBeenCalledWith('nfd-repairs-v3');expect(caches.delete).toHaveBeenCalledWith('nfd-repairs-v4');expect(caches.delete).not.toHaveBeenCalledWith(currentCache)
 })
})

describe('staff push delivery receipts',()=>{
 it('records display only after the browser shows the notification',async()=>{
  const id='12345678-1234-4123-8123-123456789012';let result:any
  handlers.push({data:{json:()=>({title:'Test',type:'TEST',deliveryId:id})},waitUntil:(value:any)=>result=value});await result
  expect(showNotification).toHaveBeenCalledWith('Test',expect.objectContaining({data:expect.objectContaining({deliveryId:id})}))
  expect(fetcher).toHaveBeenCalledWith('/api/notifications/history',expect.objectContaining({method:'POST',body:JSON.stringify({id,kind:'displayed'})}))
 })
 it('does not pass vibration alongside silent routine notifications',async()=>{
  let result:any;handlers.push({data:{json:()=>({type:'JOB_UPDATE'})},waitUntil:(value:any)=>result=value});await result
  const options=showNotification.mock.calls[0][1];expect(options.silent).toBe(true);expect(options).not.toHaveProperty('vibrate')
 })
})
