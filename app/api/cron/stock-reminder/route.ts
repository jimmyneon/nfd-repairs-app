import { NextRequest, NextResponse } from 'next/server'
import webpush from 'web-push'
import { requireCronSecret } from '@/lib/api-auth'
import { createServiceClient } from '@/lib/resilience'
import { londonDateKey } from '@/lib/profitability'

export const dynamic = 'force-dynamic'

if (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(
    'mailto:nfdrepairs@gmail.com',
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  )
}

function isMissingNotificationLinkColumn(error: any) {
  if (!error) return false
  const text = String(error?.message || error?.details || error?.hint || '').toLowerCase()
  return String(error?.code || '') === 'PGRST204' && text.includes('link') ||
    text.includes("could not find the 'link' column") ||
    text.includes('column "link"')
}

/**
 * GET /api/cron/stock-reminder
 *
 * Daily morning nudge (Mon–Sat via vercel cron) so stock counts get a quick
 * eyeball before the day starts — Alex's "is it in stock?" answers are only
 * as good as this page's numbers. Flags anything at zero or a single unit
 * left so gaps get topped up or corrected rather than discovered on a call.
 */
export async function GET(request: NextRequest) {
  const authResponse = requireCronSecret(request)
  if (authResponse) return authResponse

  try {
    const today = londonDateKey()
    const supabase = createServiceClient()

    // Vercel can retry a cron invocation — one reminder per London day.
    const { data: existing } = await supabase
      .from('notifications')
      .select('id')
      .eq('title', 'Morning stock check')
      .gte('created_at', `${today}T00:00:00.000Z`)
      .limit(1)
      .maybeSingle()

    if (existing) {
      return NextResponse.json({ success: true, skipped: true, reason: 'already-reminded-today' })
    }

    const { data: items, error } = await supabase
      .from('stock_items')
      .select('name, category, quantity')
      .order('quantity')

    if (error) {
      // Table may not exist yet — nothing to remind about.
      console.warn('[cron/stock-reminder] stock_items unavailable:', error.message)
      return NextResponse.json({ success: true, skipped: true, reason: 'stock_items not available' })
    }

    const all = items || []
    const empty = all.filter(i => i.quantity === 0)
    const low = all.filter(i => i.quantity === 1)

    const lines: string[] = []
    if (empty.length > 0) {
      lines.push(`Out of stock (${empty.length}): ${empty.slice(0, 8).map(i => i.name).join(', ')}${empty.length > 8 ? ` +${empty.length - 8} more` : ''}`)
    }
    if (low.length > 0) {
      lines.push(`Only 1 left (${low.length}): ${low.slice(0, 8).map(i => i.name).join(', ')}${low.length > 8 ? ` +${low.length - 8} more` : ''}`)
    }
    if (lines.length === 0) {
      lines.push(`All ${all.length} items have stock — worth a quick count anyway.`)
    } else {
      lines.push('Tap to review and scan in any deliveries.')
    }
    const body = lines.join('\n')

    const notification = {
      type: 'ACTION_REQUIRED',
      title: 'Morning stock check',
      body,
      job_id: null,
      link: '/app/stock',
      is_read: false,
    }

    let { error: notificationError } = await supabase
      .from('notifications')
      .insert(notification)

    // Keep the reminder working even if the optional notification link
    // migration has not been applied yet.
    if (notificationError && isMissingNotificationLinkColumn(notificationError)) {
      const { link: _link, ...withoutLink } = notification
      const retry = await supabase.from('notifications').insert(withoutLink)
      notificationError = retry.error
    }

    if (notificationError) throw notificationError

    let sent = 0
    if (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
      const { data: subscriptions } = await supabase
        .from('push_subscriptions')
        .select('id,user_id,endpoint,p256dh,auth')

      const payload = JSON.stringify({
        title: 'Morning stock check',
        body: empty.length > 0
          ? `${empty.length} item${empty.length === 1 ? ' is' : 's are'} out of stock — tap to review.`
          : 'Quick stock count before the day starts — tap to review.',
        url: '/app/stock',
        type: 'ACTION_REQUIRED',
        timestamp: Date.now(),
      })

      for (const sub of subscriptions || []) {
        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            },
            payload
          )
          sent++
        } catch (pushError: any) {
          if (pushError?.statusCode === 410 || pushError?.statusCode === 404) {
            await supabase.from('push_subscriptions').delete().eq('id', sub.id)
          }
        }
      }
    }

    return NextResponse.json({
      success: true,
      sent,
      total_items: all.length,
      out_of_stock: empty.length,
      low_stock: low.length,
    })
  } catch (error: any) {
    console.error('[cron/stock-reminder] failed:', error)
    return NextResponse.json({ error: 'Reminder failed' }, { status: 500 })
  }
}
