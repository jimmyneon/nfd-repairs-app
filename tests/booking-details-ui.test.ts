import React from 'react'
import TestRenderer,{act} from 'react-test-renderer'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import BookingDetailsForm from '@/components/BookingDetailsForm'
import CustomerRepairContact from '@/components/CustomerRepairContact'
vi.mock('@/components/CustomerInvoice',()=>({default:()=>null}))
vi.mock('@/components/CustomerDiagnosticReports',()=>({default:()=>null}))
vi.mock('@/components/QRCodeDisplay',()=>({default:()=>null}))
vi.mock('@/components/ImHereButton',()=>({default:()=>null}))
import TrackingPageClient from '@/app/t/[token]/TrackingPageClient'
let root:TestRenderer.ReactTestRenderer,fetchMock:ReturnType<typeof vi.fn>
beforeEach(()=>{fetchMock=vi.fn();vi.stubGlobal('fetch',fetchMock)})
afterEach(()=>{if(root)act(()=>root.unmount());vi.unstubAllGlobals()})
const text=()=>JSON.stringify(root.toJSON())
const submit=()=>root.root.findByType('form').props.onSubmit({preventDefault(){}})
describe('human booking details flow',()=>{
  it('waits for both code steps before confirming a handover',async()=>{
    const completed=vi.fn()
    await act(async()=>{root=TestRenderer.create(React.createElement(BookingDetailsForm,{token:'long-token',transfer:true,onComplete:completed}))})
    act(()=>{
      root.root.findByProps({autoComplete:'name'}).props.onChange({target:{value:'Pat'}})
      root.root.findByProps({autoComplete:'tel'}).props.onChange({target:{value:'07700900333'}})
      root.root.findByProps({type:'checkbox'}).props.onChange({target:{checked:true}})
    })
    fetchMock.mockResolvedValueOnce({ok:true,json:async()=>({changeId:'change',message:'Code sent'})})
    await act(async()=>{await submit()});expect(completed).not.toHaveBeenCalled()
    act(()=>root.root.findByProps({autoComplete:'one-time-code'}).props.onChange({target:{value:'123456'}}))
    fetchMock.mockResolvedValueOnce({ok:true,json:async()=>({complete:false,nextStep:'new_number',message:'Check the new number'})})
    await act(async()=>{await submit()});expect(completed).not.toHaveBeenCalled();expect(text()).toContain('Now enter the code sent to the new mobile number')
    act(()=>root.root.findByProps({autoComplete:'one-time-code'}).props.onChange({target:{value:'654321'}}))
    fetchMock.mockResolvedValueOnce({ok:true,json:async()=>({complete:true,linkChanged:true,message:'New link requested'})})
    await act(async()=>{await submit()});expect(completed).toHaveBeenCalledTimes(1);expect(completed).toHaveBeenCalledWith({linkChanged:true,message:'New link requested'})
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({action:'verify',changeId:'change',code:'123456'})
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({action:'verify',changeId:'change',code:'654321'})
  })
  it('shows a route to the shop when someone cannot receive the current-number code',async()=>{
    await act(async()=>{root=TestRenderer.create(React.createElement(BookingDetailsForm,{token:'long-token',transfer:false}))})
    expect(text()).toContain('Can’t receive a code at the current number?');expect(root.root.findByType('a').props.href).toBe('sms:07410381247')
  })
  it('clears the old tracking and documents after a completed link-changing handover',async()=>{
    fetchMock.mockImplementation(async(_url:string,options:any)=>options?.method==='POST'?{ok:true}:{ok:true,json:async()=>({job:{status:'IN_REPAIR',device_make:'Apple',device_model:'iPhone 13',issue:'Screen',created_at:'2026-12-09T09:00:00Z'},events:[],views:[]})})
    await act(async()=>{root=TestRenderer.create(React.createElement(TrackingPageClient,{resolvedToken:'long-token',shortToken:'short'}))})
    expect(text()).toContain('iPhone 13')
    await act(async()=>root.root.findByType(CustomerRepairContact).props.onBookingChanged({linkChanged:true,message:'Booking handed over'}))
    expect(text()).toContain('Booking handed over');expect(text()).not.toContain('iPhone 13');expect(root.root.findAllByType(CustomerRepairContact)).toHaveLength(0)
  })
})
