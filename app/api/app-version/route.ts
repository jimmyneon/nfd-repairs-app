import { NextResponse } from 'next/server'

// Tiny public endpoint: lets the app notice when a new deployment has gone
// live so it can prompt for a reload instead of running stale code.
export async function GET() {
  const version = process.env.VERCEL_GIT_COMMIT_SHA || 'local'
  return NextResponse.json(
    { version },
    { headers: { 'Cache-Control': 'no-store' } }
  )
}

export const dynamic = 'force-dynamic'
