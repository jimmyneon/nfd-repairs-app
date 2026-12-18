import type { SupabaseClient } from '@supabase/supabase-js'

export const SETTINGS_KEY = 'ai_call_schedule'

export type ScheduledAiCall = {
  id: string
  job_id: string
  call_at: string
  body: Record<string, unknown>
  created_at: string
}

// Pending AI calls live in admin_settings as a JSON array — a tiny queue,
// fine at this volume and needs no new table.
export async function readQueue(db: SupabaseClient): Promise<ScheduledAiCall[]> {
  const { data } = await db
    .from('admin_settings')
    .select('value')
    .eq('key', SETTINGS_KEY)
    .maybeSingle()
  try {
    const list = JSON.parse(data?.value || '[]')
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

export async function writeQueue(
  db: SupabaseClient,
  calls: ScheduledAiCall[],
) {
  const { error } = await db
    .from('admin_settings')
    .upsert(
      { key: SETTINGS_KEY, value: JSON.stringify(calls) },
      { onConflict: 'key' },
    )
  if (error) throw error
}
