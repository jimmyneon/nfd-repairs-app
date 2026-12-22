import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CustomerDiagnosticProgress from '@/components/CustomerDiagnosticProgress'
import AdvancedDiagnosticPanel from '@/components/AdvancedDiagnosticPanel'

const job = {
  id: '11111111-1111-4111-8111-111111111111',
  status: 'DIAGNOSTIC',
  status_changed_at: '2026-12-01T10:00:00Z',
} as any
let root: TestRenderer.ReactTestRenderer
afterEach(() => {
  if (root) act(() => root.unmount())
  vi.unstubAllGlobals()
})
const button = (label: string) => root.root.findAllByType('button').find(b => b.children.includes(label))!
const contents = () => JSON.stringify(root.toJSON())

describe('customer diagnostic controls', () => {
  it.each(['IN_REPAIR','RECEIVED','PARTS_ORDERED','READY_TO_COLLECT','COLLECTED','CANCELLED'])('does not render the request button for %s', status => {
    act(() => { root = TestRenderer.create(React.createElement(CustomerDiagnosticProgress, {job:{...job,status},token:'long-tracking-token',onUpdate:vi.fn()})) })
    expect(root.toJSON()).toBeNull()
  })
  it('shows the review range, stage and a separate confirmation before requesting to stop', async () => {
    const fetcher = vi.fn(async()=>({ok:true,json:async()=>({success:true})}))
    vi.stubGlobal('fetch',fetcher)
    const refresh = vi.fn()
    act(() => { root = TestRenderer.create(React.createElement(CustomerDiagnosticProgress, {job:{...job,advanced_diagnostic_started_at:job.status_changed_at,advanced_diagnostic_stage:'component_testing'},token:'long-tracking-token',onUpdate:refresh})) })
    expect(contents()).toContain('Component replacement and testing')
    expect(contents()).toContain('22 Dec 2026')
    expect(contents()).toContain('29 Dec 2026')
    act(()=>button('Request to discontinue diagnostics').props.onClick())
    expect(contents()).toContain('does not cancel the job')
    expect(fetcher).not.toHaveBeenCalled()
    await act(async()=>button('Confirm request to discontinue').props.onClick())
    expect(fetcher).toHaveBeenCalledWith('/api/tracking/long-tracking-token/diagnostic-stop',expect.objectContaining({method:'POST',body:JSON.stringify({confirm:true,expectedStatusChangedAt:job.status_changed_at})}))
    expect(contents()).toContain('Request to discontinue received')
    expect(refresh).toHaveBeenCalledTimes(1)
  })
  it('shows a persisted request instead of a repeat button', () => {
    act(() => { root = TestRenderer.create(React.createElement(CustomerDiagnosticProgress, {job:{...job,diagnostic_stop_requested_at:'2026-12-02'},token:'long-tracking-token',onUpdate:vi.fn()})) })
    expect(button('Request to discontinue diagnostics')).toBeUndefined()
    expect(contents()).toContain('Request to discontinue received')
  })
})

describe('staff workflow', () => {
  it('requires an explicit customer-facing note and publishes in one request', async () => {
    const fetcher = vi.fn(async()=>({ok:true,json:async()=>({success:true})}))
    vi.stubGlobal('fetch',fetcher)
    vi.stubGlobal('crypto',{randomUUID:()=> '22222222-2222-4222-8222-222222222222'})
    const update=vi.fn()
    act(()=>{root=TestRenderer.create(React.createElement(AdvancedDiagnosticPanel,{job,onUpdate:update}))})
    expect(root.root.findAllByType('textarea')).toHaveLength(0)
    act(()=>button('Start advanced diagnostics').props.onClick())
    expect(button('Start advanced diagnostics & publish update').props.disabled).toBe(true)
    act(()=>root.root.findByType('select').props.onChange({target:{value:'component_testing'}}))
    act(()=>root.root.findByType('textarea').props.onChange({target:{value:'Replaced power management components. Further tests needed.'}}))
    await act(async()=>root.root.findByType('form').props.onSubmit({preventDefault:()=>{}}))
    expect(fetcher).toHaveBeenCalledWith(`/api/jobs/${job.id}/advanced-diagnostics`,expect.objectContaining({method:'POST',body:JSON.stringify({action:'publish',stage:'component_testing',note:'Replaced power management components. Further tests needed.',requestId:'22222222-2222-4222-8222-222222222222',expectedStatusChangedAt:job.status_changed_at})}))
    expect(contents()).toContain('No text message sent')
    expect(update).toHaveBeenCalled()
  })
  it('shows pending discontinuation even after a status change and suppresses new updates',()=>{
    act(()=>{root=TestRenderer.create(React.createElement(AdvancedDiagnosticPanel,{job:{...job,status:'IN_REPAIR',diagnostic_stop_requested_at:'2026-12-02'},onUpdate:vi.fn()}))})
    expect(contents()).toContain('Customer requested to discontinue diagnostics')
    expect(root.root.findAllByType('textarea')).toHaveLength(0)
  })
})
