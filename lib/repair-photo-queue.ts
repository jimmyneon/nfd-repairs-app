'use client'

import { prepareRepairPhoto } from './repair-photo'
import type { WorkCategory } from './job-work-log'

export type QueuedRepairPhoto = {
  id: string
  jobId: string
  category: WorkCategory
  body: string
  file: File
  photoPath?: string
  createdAt: number
  error?: string
  retryAt?: number
  attempts?: number
}
const DB = 'nfdr-repair-photo-queue-v1'
const STORE = 'uploads'
export const PHOTO_QUEUE_EVENT = 'nfdr-photo-queue-change'
let opening: Promise<IDBDatabase> | undefined
let draining = false

function database() {
  if (!opening) opening = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' })
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
    req.onblocked = () => reject(new Error('Photo storage is blocked. Close other app tabs and retry.'))
  }).catch(error => { opening = undefined; throw error })
  return opening
}
async function transaction<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const request = operation(tx.objectStore(STORE))
    tx.oncomplete = () => resolve(request.result)
    tx.onerror = () => reject(tx.error || request.error)
    tx.onabort = () => reject(tx.error || new Error('Local photo storage failed.'))
  })
}
function changed(jobId?: string, saved = false) {
  window.dispatchEvent(new CustomEvent(PHOTO_QUEUE_EVENT, { detail: { jobId, saved } }))
}
export async function listRepairPhotoQueue() {
  return transaction<QueuedRepairPhoto[]>('readonly', store => store.getAll())
}
async function put(item: QueuedRepairPhoto) {
  await transaction('readwrite', store => store.put(item))
}
export async function queueRepairPhotos(jobId: string, category: WorkCategory, files: File[], body = '') {
  if (!files.length) return
  if (files.some(file => !file.size || file.size > 25 * 1024 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)))
    throw new Error('Choose JPEG, PNG or WebP photos smaller than 25 MB.')
  const db = await database()
  // One transaction: either every selected original is saved locally or none is.
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    for (const file of files) store.add({ id: crypto.randomUUID(), jobId, category, body, file, createdAt: Date.now() } satisfies QueuedRepairPhoto)
    tx.oncomplete = () => resolve()
    tx.onabort = tx.onerror = () => reject(tx.error || new Error('Unable to save photos locally.'))
  })
  changed(jobId)
  // Best effort: prevent storage eviction where the browser permits it.
  void navigator.storage?.persist?.().catch(() => {})
  void drainRepairPhotoQueue()
}
async function checked(response: Response) {
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || `Upload failed (${response.status})`)
  return data
}
async function runQueue(force = false) {
  // In-app navigation does not cancel this module-level worker.
  const items = await listRepairPhotoQueue()
  for (const item of items.sort((a, b) => a.createdAt - b.createdAt)) {
    if (!navigator.onLine || !location.pathname.startsWith('/app')) break
    if (!force && item.retryAt && item.retryAt > Date.now()) continue
    try {
      const endpoint = `/api/jobs/${item.jobId}/work-log`
      if (!item.photoPath) {
        const form = new FormData()
        form.set('photo', await prepareRepairPhoto(item.file))
        form.set('uploadId', item.id)
        const data = await checked(await fetch(endpoint, { method: 'POST', body: form }))
        if (typeof data.photoPath !== 'string') throw new Error('Upload did not return a photo path.')
        item.photoPath = data.photoPath
        await put(item)
      }
      await checked(await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: item.category, body: item.body, photoPath: item.photoPath, requestId: item.id }),
      }))
      await transaction('readwrite', store => store.delete(item.id))
      changed(item.jobId, true)
    } catch (error) {
      item.error = error instanceof Error ? error.message : 'Upload failed'
      item.attempts = (item.attempts || 0) + 1
      item.retryAt = Date.now() + Math.min(300000, 5000 * 2 ** Math.min(item.attempts, 6))
      await put(item)
      changed(item.jobId)
    }
  }
}
export async function drainRepairPhotoQueue(force = false) {
  if (draining || typeof window === 'undefined' || !navigator.onLine || !location.pathname.startsWith('/app')) return
  draining = true
  try {
    // Avoid competing workers in multiple tabs when Web Locks is supported.
    if (navigator.locks) await navigator.locks.request(DB, { ifAvailable: true }, lock => lock ? runQueue(force) : Promise.resolve())
    else await runQueue(force)
  } catch (error) {
    console.error('Repair photo queue:', error)
  } finally { draining = false }
}
export function subscribeRepairPhotoQueue(listener: (event: CustomEvent<{jobId?: string; saved?: boolean}>) => void) {
  if (typeof window === 'undefined') return () => {}
  const handler = listener as EventListener
  window.addEventListener(PHOTO_QUEUE_EVENT, handler)
  return () => window.removeEventListener(PHOTO_QUEUE_EVENT, handler)
}
