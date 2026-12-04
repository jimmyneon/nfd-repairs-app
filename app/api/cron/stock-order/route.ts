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
 * GET /api/cron/stock-order
 *
 * End-of-day parts order list (4pm via vercel cron). Anything at or below
 * its reorder level lands on the list so the evening supplier order is one
 * notification, not a manual count-through. Runs after the day's jobs have
 * taken their parts, so it reflects what's actually left.
 */
export async function GET(request: NextRequest) {
  const authResponse = requireCronSecret(request)
  if (authResponse) return authResponse

  try {
    const today = londonDateKey()
    const supabase = createServiceClient()

    // One order list per London day — Vercel can retry a cron invocation.
    const { data: existing } = await supabase
      .from('notifications')
      .select('id')
      .eq('title', 'Stock order list')
      .gte('created_at', `${today}T00:00:00.000Z`)
      .limit(1)
      .maybeSingle()

    if (existing) {
      return NextResponse.json({ success: true, skipped: true, reason: 'already-sent-today' })
    }

    const { data: items, error } = await supabase
      .from('stock_items')
      .select('id, name, category, quantity, reorder_level, on_order')
      .order('name')

    if (error) {
      console.warn('[cron/stock-order] stock_items unavailable:', error.message)
      return NextResponse.json({ success: true, skipped: true, reason: 'stock_items not available' })
    }

    const low = (items || []).filter(i => i.quantity <= (i.reorder_level ?? 0))
    // "On order" items are already with the supplier — don't nag daily.
    const toOrder = low.filter(i => !i.on_order)
    const onOrder = low.length - toOrder.length

    // Order-on-demand placeholders (e.g. old iPhones listed at 0) sit on the
    // To order view so staff know what to buy when a job lands — but they were
    // never stocked, so a daily nag about them would drown out the parts that
    // actually ran out. Anything with stock activity still gets listed.
    const lowIds = toOrder.map(i => i.id)
    const { data: scanRows } = lowIds.length
      ? await supabase.from('stock_scans').select('item_id').in('item_id', lowIds).limit(5000)
      : { data: [] as any[] }
    const hasActivity = new Set((scanRows || []).map(r => r.item_id))
    const nagList = toOrder.filter(i => hasActivity.has(i.id))
    const placeholders = toOrder.length - nagList.length

    if (nagList.length === 0) {
      return NextResponse.json({
        success: true,
        skipped: true,
        reason: placeholders > 0 ? 'only order-on-demand placeholders low' : (low.length > 0 ? 'all low items already on order' : 'nothing to order'),
        checked: (items || []).length,
        on_order: onOrder,
        placeholders,
      })
    }

    const body = [
      `Order these ${nagList.length} part${nagList.length === 1 ? '' : 's'} today:`,
      ...nagList.slice(0, 12).map(i => `• ${i.name} — ${i.quantity} left`),
      ...(nagList.length > 12 ? [`…and ${nagList.length - 12} more`] : []),
      ...(onOrder > 0 ? [`(${onOrder} already on order)`] : []),
      ...(placeholders > 0 ? [`(${placeholders} order-on-demand parts on the To order list)`] : []),
    ].join('\n')

    const notification = {
      type: 'ACTION_REQUIRED',
      title: 'Stock order list',
      body,
      job_id: null,
      link: '/app/stock?order=1',
      is_read: false,
    }

    let { error: notificationError } = await supabase
      .from('notifications')
      .insert(notification)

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
        title: 'Stock order list',
        body: `${nagList.length} part${nagList.length === 1 ? '' : 's'} to order — ${nagList.slice(0, 3).map(i => i.name).join(', ')}${nagList.length > 3 ? '…' : ''}`,
        url: '/app/stock?order=1',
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
      to_order: nagList.length,
      order_on_demand: placeholders,
      already_on_order: onOrder,
      items: nagList.map(i => ({ name: i.name, quantity: i.quantity, reorder_level: i.reorder_level })),
      push_sent: sent,
    })
  } catch (error: any) {
    console.error('[cron/stock-order] failed:', error)
    return NextResponse.json({ error: 'Stock order check failed' }, { status: 500 })
  }
}
