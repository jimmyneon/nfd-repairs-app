import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/repair-photo', () => ({ prepareRepairPhoto: async (file: File) => file }))

// Minimal transaction mock, preserving records across module reloads.
const records = new Map<string, any>()
const db = {
  transaction() {
    const tx: any = {}
    const req = (result?: unknown) => ({ result })
    tx.objectStore = () => ({
      add: (item: any) => { records.set(item.id, structuredClone(item)); return req(item.id) },
      put: (item: any) => { records.set(item.id, structuredClone(item)); return req(item.id) },
      getAll: () => req(Array.from(records.values(), row => structuredClone(row))),
      delete: (id: string) => { records.delete(id); return req() },
    })
    setTimeout(() => tx.oncomplete?.(), 0)
    return tx
  },
}
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); records.clear() })
describe('persistent postal repair photo queue', () => {
  it('retains offline files, resumes after reload, and retries attaching without re-uploading', async () => {
    const originalFile = new File(['jpeg contents'], 'original.jpg', { type: 'image/jpeg' })
    const nav = { onLine: false }
    vi.stubGlobal('navigator', nav)
    vi.stubGlobal('location', { pathname: '/app/jobs/test' })
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('indexedDB', { open: () => {
      const request: any = { result: db }
      setTimeout(() => request.onsuccess(), 0)
      return request
    } })
    let uploads = 0, saves = 0, fail = true
    const ids: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      if (init.body instanceof FormData) {
        uploads++
        return Response.json({ photoPath: 'job/stable.jpg' })
      }
      saves++
      ids.push(JSON.parse(String(init.body)).requestId)
      return fail ? Response.json({ error: 'Network interrupted' }, { status: 503 }) : Response.json({ success: true })
    }))
    let queue = await import('@/lib/repair-photo-queue')
    await queue.queueRepairPhotos('job', 'diagnosis', [originalFile])
    expect(await queue.listRepairPhotoQueue()).toHaveLength(1)
    expect(uploads).toBe(0)
    // Reload the module as if the app was reopened after the offline upload.
    vi.resetModules()
    queue = await import('@/lib/repair-photo-queue')
    nav.onLine = true
    await queue.drainRepairPhotoQueue(true)
    expect(uploads).toBe(1)
    expect(saves).toBe(1)
    expect((await queue.listRepairPhotoQueue())[0]).toMatchObject({ photoPath: 'job/stable.jpg', error: 'Network interrupted' })
    fail = false
    vi.resetModules()
    queue = await import('@/lib/repair-photo-queue')
    await queue.drainRepairPhotoQueue(true)
    expect(uploads).toBe(1)
    expect(saves).toBe(2)
    expect(ids[0]).toBe(ids[1])
    expect(await queue.listRepairPhotoQueue()).toHaveLength(0)
  })
})
