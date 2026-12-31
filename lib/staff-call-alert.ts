import { createHash } from 'node:crypto'
import { after } from 'next/server'
import type { createServiceClient } from '@/lib/resilience'
import { sendStaffWebPush, type StaffPushAlert } from '@/lib/staff-web-push'

// Stable notification ID makes retried webhooks safe without exposing call IDs.
export async function recordStaffCallAlert(db: ReturnType<typeof createServiceClient>, event: StaffPushAlert & { identity: string; detail: string }) {
  const hash = createHash('sha256').update(event.type + ':' + event.identity).digest('hex')
  const id = hash.slice(0,8)+'-'+hash.slice(8,12)+'-4'+hash.slice(13,16)+'-8'+hash.slice(17,20)+'-'+hash.slice(20,32)
  try {
    const { data, error } = await db.from('notifications').upsert({
      id, type: event.type, title: event.title, body: event.detail.slice(0,1000), link: event.url, job_id: event.jobId || null, is_read: false,
    }, { onConflict: 'id', ignoreDuplicates: true }).select('id')
    if (error) return false
    if (data?.length) {
      const { identity, detail, ...alert } = event
      after(async () => { await sendStaffWebPush(db, { ...alert, tag: id }).catch(() => {}) })
    }
    return true
  } catch { return false }
}
