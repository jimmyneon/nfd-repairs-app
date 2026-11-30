import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
vi.mock('next/link', () => ({ default: ({ children,...props }: any) => React.createElement('a',props,children) }))
import QuoteActionBar from '@/components/QuoteActionBar'
const accepted={id:'11111111-1111-4111-8111-111111111111',enquiry_ref:'ENQ-1',enquiry_type:'repair_quote',status:'approved',customer_name:'Alex',device_model:'PS5',created_at:'2026-11-30',updated_at:'2026-11-30T10:00:00Z'}
const pending={...accepted,id:'22222222-2222-4222-8222-222222222222',enquiry_ref:'ENQ-2',status:'pending',customer_name:'Sam'}
let root: TestRenderer.ReactTestRenderer
const onAcknowledged=vi.fn(), onReload=vi.fn(), fetchMock=vi.fn()
const text=(node:any):string=>typeof node==='string'?node:(node?.children||[]).map(text).join('')
const mount=async(enquiries:any[])=>{await act(async()=>{root=TestRenderer.create(React.createElement(QuoteActionBar,{enquiries,onAcknowledged,onReload}))})}
beforeEach(()=>{onAcknowledged.mockClear();onReload.mockClear();fetchMock.mockReset();fetchMock.mockResolvedValue({ok:true,json:async()=>({acknowledged:true})});vi.stubGlobal('fetch',fetchMock)})
afterEach(()=>{if(root)act(()=>root.unmount());vi.unstubAllGlobals()})
describe('persistent acknowledgement bar',()=>{
 it('names a phone message and its channel without calling it a quote to review',async()=>{
  await mount([{...pending,enquiry_type:'business',quote_source:'ai-desk-phone'}])
  expect(text(root.toJSON())).toContain('Phone message');expect(text(root.toJSON())).toContain('Phone call')
  expect(text(root.toJSON())).not.toContain('to review');expect(fetchMock).not.toHaveBeenCalled()
 })
 it('prioritises an accepted quote and keeps other outstanding work counted',async()=>{
  await mount([pending,accepted]);expect(text(root.toJSON())).toContain('1 quote accepted');expect(text(root.toJSON())).toContain('Alex');expect(text(root.toJSON())).toContain('+1 other enquiries')
  expect(root.root.findByType('a').props.href).toContain('ref=ENQ-1')
 })
 it('does not acknowledge merely opening the enquiry or viewing the reminder',async()=>{
  await mount([accepted]);expect(fetchMock).not.toHaveBeenCalled();expect(onAcknowledged).not.toHaveBeenCalled()
 })
 it('marks exactly the displayed enquiry dealt with using its observed revision',async()=>{
  await mount([pending,accepted]);await act(async()=>root.root.findByType('button').props.onClick())
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({id:accepted.id,updated_at:accepted.updated_at})
  expect(onAcknowledged).toHaveBeenCalledWith(accepted.id)
 })
 it('keeps the bar active and reloads if customer activity wins the acknowledgement race',async()=>{
  fetchMock.mockResolvedValue({ok:false,json:async()=>({error:'This enquiry has changed'})});await mount([accepted]);await act(async()=>root.root.findByType('button').props.onClick())
  expect(onAcknowledged).not.toHaveBeenCalled();expect(onReload).toHaveBeenCalled();expect(text(root.toJSON())).toContain('This enquiry has changed')
 })
 it('disappears only when the enquiry is dealt with or booked in',async()=>{
  await mount([{...accepted,staff_handled_at:'2026-11-30'}]);expect(root.toJSON()).toBeNull()
  await act(async()=>root.update(React.createElement(QuoteActionBar,{enquiries:[{...accepted,converted_job_id:'job'}],onAcknowledged,onReload})));expect(root.toJSON()).toBeNull()
 })
})
