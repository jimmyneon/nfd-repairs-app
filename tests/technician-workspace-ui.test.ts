import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
vi.mock('@/components/DiagnosticReportEditor', () => ({
  default: () => React.createElement('div', null, 'Existing report editor'),
}))
vi.mock('@/components/CustomerNotesEditor', () => ({
  default: () => React.createElement('div', null, 'Earlier private notes'),
}))
const queue = vi.hoisted(() => ({
  items: [] as any[],
  listener: undefined as undefined | ((event: any) => void),
  enqueue: vi.fn(async (..._args: any[]) => {}),
}))
vi.mock('@/lib/repair-photo-queue', () => ({
  queueRepairPhotos: queue.enqueue,
  listRepairPhotoQueue: async () => queue.items,
  subscribeRepairPhotoQueue: (fn: any) => { queue.listener = fn; return () => { queue.listener = undefined } },
  drainRepairPhotoQueue: vi.fn(),
}))
import TechnicianWorkspace from '@/components/TechnicianWorkspace'
let root: TestRenderer.ReactTestRenderer,
  fetcher: any,
  entries: any[],
  failed: boolean
const job: any = {
  id: '11111111-1111-4111-8111-111111111111',
  is_warranty: true,
  linked_warranty_ticket_id: 'warranty-case',
}
beforeEach(() => {
  entries = []
  queue.items = []
  queue.enqueue.mockClear()
  failed = false
  fetcher = vi.fn(async (_url: string, options?: any) => {
    if (!options?.method) return { ok: true, json: async () => ({ entries }) }
    const body = JSON.parse(options.body)
    if (failed) {
      failed = false
      return { ok: false, json: async () => ({ error: 'Retry save' }) }
    }
    if (options.method === 'POST')
      entries.push({
        id: body.requestId,
        body: body.body,
        category: body.category,
        created_at: '2026-12-09T10:00:00Z',
        updated_at: '2026-12-09T10:00:00Z',
        published_at: null,
        photoPath: null,
        hasPhoto: false,
      })
    else
      entries[0].published_at =
        body.action === 'publish' ? '2026-12-09T11:00:00Z' : null
    return { ok: true, json: async () => ({ success: true }) }
  })
  vi.stubGlobal('fetch', fetcher)
})
afterEach(() => {
  if (root) act(() => root.unmount())
  vi.unstubAllGlobals()
})
const button = (label: string) =>
  root.root.findAllByType('button').find((b) => b.children.includes(label))!
const mount = () =>
  act(async () => {
    root = TestRenderer.create(
      React.createElement(TechnicianWorkspace, {
        job,
        onUpdate: () => {},
        onSendReport: () => {},
      }),
    )
  })
describe('technician workspace controls', () => {
  it('saves privately and only publishes on an explicit sharing action', async () => {
    await mount()
    act(() =>
      root.root
        .findByType('textarea')
        .props.onChange({ target: { value: 'Private test results' } }),
    )
    await act(async () =>
      root.root.findByType('form').props.onSubmit({ preventDefault() {} }),
    )
    expect(entries[0].published_at).toBeNull()
    expect(
      JSON.parse(
        fetcher.mock.calls.find(([, o]: any) => o?.method === 'POST')[1].body,
      ),
    ).not.toHaveProperty('published_at')
    await act(async () => button('Share with customer').props.onClick())
    expect(entries[0].published_at).toBeTruthy()
    await act(async () => button('Keep private').props.onClick())
    expect(entries[0].published_at).toBeNull()
    expect(JSON.stringify(root.toJSON())).toContain('Open warranty case')
  })
  it('queues a normal job photo privately and displays the stored image after upload and reopening', async () => {
    await mount()
    const file = new File(['photo'], 'repair.jpg', { type: 'image/jpeg' })
    act(() => root.root.findByType('input').props.onChange({ target: { files: [file] } }))
    expect(button('Save photo privately')).toBeTruthy()
    await act(async () => root.root.findByType('form').props.onSubmit({ preventDefault() {} }))
    expect(queue.enqueue).toHaveBeenCalledWith(job.id, 'note', [file], '')
    expect(JSON.stringify(root.toJSON())).toContain('Photo saved on this device')
    expect(fetcher.mock.calls.some(([, o]: any) => o?.method === 'POST')).toBe(false)
    entries.push({
      id: 'photo-entry', category: 'note', body: '', created_at: '2026-12-09T10:00:00Z', updated_at: '2026-12-09T10:00:00Z',
      published_at: null, photoPath: 'private.jpg', hasPhoto: true, photoUrl: '/api/jobs/example/work-log?photo=photo-entry',
    })
    await act(async () => queue.listener?.({ detail: { jobId: job.id, saved: true } }))
    expect(JSON.stringify(root.toJSON())).toContain('Photo uploaded and saved privately')
    expect(root.root.findByType('img').props.src).toContain('photo-entry')
    act(() => root.unmount())
    await mount()
    expect(root.root.findByType('img').props.src).toContain('photo-entry')
    expect(button('Share with customer')).toBeTruthy()
  })
  it('keeps postal evidence staff-only with stage shortcuts', async () => {
    job.source = 'hdmi_repair_uk'
    try {
      await mount()
      expect(JSON.stringify(root.toJSON())).toContain('Private postal repair evidence')
      expect(JSON.stringify(root.toJSON())).toContain('Arrival · packaging')
      act(() => root.root.findByType('textarea').props.onChange({target:{value:'Existing tobacco residue'}}))
      await act(async () => root.root.findByType('form').props.onSubmit({preventDefault(){}}))
      expect(entries[0].published_at).toBeNull()
      expect(button('Share with customer')).toBeUndefined()
      expect(button('Customer view')).toBeUndefined()
    } finally { delete job.source }
  })
  it('retains unsaved text across a failed save and keeps report tools mounted when switching tabs', async () => {
    await mount()
    act(() =>
      root.root
        .findByType('textarea')
        .props.onChange({
          target: { value: 'Do not lose these test results' },
        }),
    )
    failed = true
    await act(async () =>
      root.root.findByType('form').props.onSubmit({ preventDefault() {} }),
    )
    expect(root.root.findByType('textarea').props.value).toContain(
      'Do not lose',
    )
    act(() => button('Reports').props.onClick())
    act(() => button('Notes & photos').props.onClick())
    expect(root.root.findByType('textarea').props.value).toContain(
      'Do not lose',
    )
    await act(async () =>
      root.root.findByType('form').props.onSubmit({ preventDefault() {} }),
    )
    const posts = fetcher.mock.calls.filter(
      ([, o]: any) => o?.method === 'POST',
    )
    expect(JSON.parse(posts[0][1].body).requestId).toBe(
      JSON.parse(posts[1][1].body).requestId,
    )
  })
})
