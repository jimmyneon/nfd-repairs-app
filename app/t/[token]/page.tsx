import { unstable_noStore as noStore } from 'next/cache'
import { createServiceClient, supabaseRetry } from '@/lib/resilience'
import TrackingPageClient from './TrackingPageClient'

/**
 * Server component for /t/[token].
 *
 * SECURITY: The [token] in the URL may be a short cosmetic token (6-8 chars,
 * 24-bit) used for short links, or the full long tracking_token (UUID or
 * 64-char hex). Short tokens are too weak to serve as a capability key, so
 * this server component resolves the short token to the full long
 * tracking_token using the service role before passing it to the client
 * component. The client and the /api/tracking/[token] endpoint only ever
 * use the long token as the authority — never the short token.
 */
export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

export default async function TrackingPage({ params }: { params: { token: string } }) {
  noStore()
  const rawToken = params.token
  if (!rawToken || rawToken.length < 4 || rawToken.length > 64) {
    return <InvalidLink />
  }

  const supabase = createServiceClient()

  // Always perform a fresh lookup, including previously missing short links.
  // A transient database error is not evidence that a tracking link is invalid.
  const lookup = (column: 'tracking_token' | 'short_token') =>
    supabaseRetry<{ data: { tracking_token: string; short_token: string | null } | null; error: { message: string } | null }>(() =>
      supabase
        .from('jobs')
        .select('tracking_token, short_token')
        .eq(column, rawToken)
        .maybeSingle()
    )

  const longResult = await lookup('tracking_token')
  if (longResult.error) throw new Error('Could not look up tracking link')
  let job = longResult.data

  if (!job) {
    const shortResult = await lookup('short_token')
    if (shortResult.error) throw new Error('Could not look up tracking link')
    job = shortResult.data
  }

  if (!job || !job.tracking_token) {
    return <InvalidLink />
  }

  // Pass the LONG tracking_token as the authority; the short_token is only
  // used for cosmetic QR code display.
  return (
    <TrackingPageClient
      resolvedToken={job.tracking_token}
      shortToken={job.short_token || job.tracking_token}
    />
  )
}

function InvalidLink() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-900 p-4">
      <div className="text-center">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">Tracking link not found</h1>
        <p className="text-gray-600 dark:text-gray-400">This tracking link is invalid or has been removed.</p>
      </div>
    </div>
  )
}
