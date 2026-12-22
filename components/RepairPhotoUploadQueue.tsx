'use client'
import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { drainRepairPhotoQueue, listRepairPhotoQueue, subscribeRepairPhotoQueue, type QueuedRepairPhoto } from '@/lib/repair-photo-queue'

export default function RepairPhotoUploadQueue() {
  const path = usePathname()
  const [items, setItems] = useState<QueuedRepairPhoto[]>([])
  const [online, setOnline] = useState(true)
  useEffect(() => {
    if (!path?.startsWith('/app')) return
    let active = true
    const refresh = () => { void listRepairPhotoQueue().then(rows => { if (active) setItems(rows) }).catch(() => {}) }
    const wake = () => { setOnline(navigator.onLine); refresh(); void drainRepairPhotoQueue() }
    const unsub = subscribeRepairPhotoQueue(refresh)
    wake()
    const interval = window.setInterval(wake, 5000)
    window.addEventListener('online', wake)
    window.addEventListener('offline', wake)
    document.addEventListener('visibilitychange', wake)
    return () => { active = false; unsub(); clearInterval(interval); window.removeEventListener('online', wake); window.removeEventListener('offline', wake); document.removeEventListener('visibilitychange', wake) }
  }, [path])
  if (!path?.startsWith('/app') || !items.length) return null
  const failed = items.some(item => item.error)
  return <aside role="status" className="fixed bottom-3 left-3 right-3 z-40 mx-auto max-w-sm rounded-xl bg-gray-900 text-white shadow-lg p-3 flex items-center gap-3 text-sm">
    <span className="flex-1">{items.length} photo{items.length === 1 ? '' : 's'} saved on this device · {!online ? 'waiting for connection' : failed ? 'retrying upload' : 'uploading in background'}</span>
    {failed && online && <button type="button" className="font-bold underline" onClick={() => void drainRepairPhotoQueue(true)}>Retry now</button>}
  </aside>
}
