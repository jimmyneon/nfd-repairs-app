// Utility functions for action-oriented job management

import { Job, JobStatus } from './types-v3'

export type ActionGroup = 'URGENT' | 'READY_TO_WORK' | 'WAITING' | 'READY_TO_COLLECT' | 'COLLECTED' | 'OTHER'

export type BlockerType = 
  | 'DEPOSIT' 
  | 'PARTS_ORDERED' 
  | 'AWAITING_DROPOFF' 
  | 'AWAITING_CUSTOMER'
  | 'DELAYED' 
  | 'NEEDS_DEPOSIT'
  | null

export interface JobWithMetrics extends Job {
  hoursInStatus: number
  daysInStatus: number
  actionGroup: ActionGroup
  blockerType: BlockerType
  isOverdue: boolean
  depositOverdueDays: number
}

/**
 * Calculate hours since status changed
 */
export function getHoursInStatus(statusChangedAt: string | null | undefined, fallback?: string | null): number {
  const ts = statusChangedAt || fallback
  if (!ts) return 0
  const now = new Date()
  const changed = new Date(ts)
  return (now.getTime() - changed.getTime()) / (1000 * 60 * 60)
}

/**
 * Calculate days since status changed
 */
export function getDaysInStatus(statusChangedAt: string | null | undefined, fallback?: string | null): number {
  return getHoursInStatus(statusChangedAt, fallback) / 24
}

/**
 * Format time in status for display
 */
export function formatTimeInStatus(statusChangedAt: string | null | undefined, fallback?: string | null): string {
  const hours = getHoursInStatus(statusChangedAt, fallback)
  
  if (hours < 1) {
    const mins = Math.floor(hours * 60)
    if (mins < 1) return '1m'
    return `${mins}m`
  }
  if (hours < 2) return '1h'
  if (hours < 24) return `${Math.floor(hours)}h`
  
  const days = Math.floor(hours / 24)
  if (days === 1) return '1d'
  if (days < 7) return `${days}d`
  
  const weeks = Math.floor(days / 7)
  if (weeks === 1) return '1w'
  if (weeks < 4) return `${weeks}w`
  
  const months = Math.floor(weeks / 4)
  return `${months}mo`
}

/**
 * Determine if job is overdue (>3 days in status)
 */
export function isJobOverdue(statusChangedAt: string | null | undefined, fallback?: string | null): boolean {
  return getHoursInStatus(statusChangedAt, fallback) > 72 // 3 days
}

/**
 * Determine action group for a job
 */
export function getActionGroup(job: Job): ActionGroup {
  const hoursInStatus = getHoursInStatus(job.status_changed_at, job.created_at)
  
  // URGENT: Customer has arrived - HIGHEST PRIORITY
  if (hasCustomerArrived(job)) return 'URGENT'
  
  // URGENT: Delayed >24hrs, high priority ready to work, or deposit overdue >48hrs
  if (job.status === 'DELAYED' && hoursInStatus > 24) return 'URGENT'
  
  if (
    ['IN_REPAIR', 'PARTS_ARRIVED', 'RECEIVED'].includes(job.status) &&
    (job.priority_score || 50) >= 80 &&
    job.device_in_shop
  ) {
    return 'URGENT'
  }
  
  if (job.status === 'AWAITING_DEPOSIT' && hoursInStatus > 48) return 'URGENT'
  
  // READY_TO_WORK: Can be worked on right now
  if (job.status === 'IN_REPAIR' && job.device_in_shop) return 'READY_TO_WORK'
  if (job.status === 'DIAGNOSTIC' && job.device_in_shop) return 'READY_TO_WORK'
  if (job.status === 'PARTS_ARRIVED' && job.device_in_shop) return 'READY_TO_WORK'
  if (job.status === 'RECEIVED' && !job.parts_required && job.device_in_shop) return 'READY_TO_WORK'
  
  // Postal returns remain active until delivery confirmation.
  if (job.status === 'POSTAL_DISPATCHED') return 'WAITING'

  // WAITING: Blocked by something
  if (job.status === 'AWAITING_CUSTOMER') return 'WAITING'
  if (job.status === 'AWAITING_DEPOSIT') return 'WAITING'
  if (job.status === 'PARTS_ORDERED') return 'WAITING'
  if (job.status === 'AWAITING_DEVICE' || job.status === 'QUOTE_APPROVED') return 'WAITING'
  if (job.status === 'RECEIVED' && job.parts_required) return 'WAITING'
  
  // READY_TO_COLLECT: Waiting for customer
  if (job.status === 'READY_TO_COLLECT') return 'READY_TO_COLLECT'
  
  // IN_STORAGE: Long-held devices, show in OTHER to keep main view clean
  if (job.status === 'IN_STORAGE') return 'OTHER'
  
  // COLLECTED: Waiting for auto-close
  if (job.status === 'COLLECTED') return 'COLLECTED'
  
  return 'OTHER'
}

/**
 * Determine blocker type for a job
 */
export function getBlockerType(job: Job): BlockerType {
  if (job.status === 'AWAITING_CUSTOMER') return 'AWAITING_CUSTOMER'
  if (job.status === 'AWAITING_DEPOSIT') return 'DEPOSIT'
  if (job.status === 'PARTS_ORDERED') return 'PARTS_ORDERED'
  if (job.status === 'AWAITING_DEVICE' || job.status === 'QUOTE_APPROVED') return 'AWAITING_DROPOFF'
  if (job.status === 'DELAYED') return 'DELAYED'
  if (job.status === 'RECEIVED' && job.parts_required) return 'NEEDS_DEPOSIT'
  return null
}

/**
 * Get blocker display text
 */
export function getBlockerText(blockerType: BlockerType, job: Job): string | null {
  if (!blockerType) return null
  
  switch (blockerType) {
    case 'DEPOSIT':
      const depositDays = Math.floor(getDaysInStatus(job.status_changed_at, job.created_at))
      return depositDays > 2 ? `£ Deposit (${depositDays}d overdue)` : '£ Deposit'
    case 'PARTS_ORDERED':
      if (job.parts_expected_at) {
        const expectedDate = new Date(job.parts_expected_at)
        const now = new Date()
        if (expectedDate > now) {
          const daysUntil = Math.ceil((expectedDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
          return `📦 Parts (${daysUntil}d)`
        } else {
          return '📦 Parts (overdue)'
        }
      }
      return '📦 Parts ordered'
    case 'AWAITING_DROPOFF':
      return '📍 Awaiting drop-off'
    case 'AWAITING_CUSTOMER':
      return '💬 Awaiting customer'
    case 'DELAYED':
      return `⏰ ${job.delay_reason || 'Delayed'}`
    case 'NEEDS_DEPOSIT':
      return '£ Needs deposit'
    default:
      return null
  }
}

/**
 * Calculate deposit overdue days
 */
export function getDepositOverdueDays(job: Job): number {
  if (job.status !== 'AWAITING_DEPOSIT') return 0
  const days = getDaysInStatus(job.status_changed_at, job.created_at)
  return Math.max(0, days - 2) // Overdue after 2 days
}

/**
 * Enrich job with calculated metrics
 */
export function enrichJobWithMetrics(job: Job): JobWithMetrics {
  return {
    ...job,
    hoursInStatus: getHoursInStatus(job.status_changed_at, job.created_at),
    daysInStatus: getDaysInStatus(job.status_changed_at, job.created_at),
    actionGroup: getActionGroup(job),
    blockerType: getBlockerType(job),
    isOverdue: isJobOverdue(job.status_changed_at, job.created_at),
    depositOverdueDays: getDepositOverdueDays(job),
  }
}

/**
 * Check if customer has arrived (within last 30 minutes)
 */
export function hasCustomerArrived(job: Job): boolean {
  if (!job.customer_arrived_at) return false
  const arrivedAt = new Date(job.customer_arrived_at)
  const now = new Date()
  const minutesSinceArrival = (now.getTime() - arrivedAt.getTime()) / (1000 * 60)
  return minutesSinceArrival < 30
}

/**
 * Group jobs by action group and sort with customer arrivals first
 */
export function groupJobsByAction(jobs: Job[]): Record<ActionGroup, JobWithMetrics[]> {
  const enrichedJobs = jobs.map(enrichJobWithMetrics)
  
  // Sort function: customer arrived jobs first, then by priority score, then by time in status
  const sortJobs = (a: JobWithMetrics, b: JobWithMetrics) => {
    const aArrived = hasCustomerArrived(a)
    const bArrived = hasCustomerArrived(b)
    
    // Customer arrived jobs always come first
    if (aArrived && !bArrived) return -1
    if (!aArrived && bArrived) return 1
    
    // Then by priority score (higher first)
    const aPriority = a.priority_score || 50
    const bPriority = b.priority_score || 50
    if (aPriority !== bPriority) return bPriority - aPriority
    
    // Then by time in status (longer first)
    return b.hoursInStatus - a.hoursInStatus
  }
  
  return {
    URGENT: enrichedJobs.filter(j => j.actionGroup === 'URGENT').sort(sortJobs),
    READY_TO_WORK: enrichedJobs.filter(j => j.actionGroup === 'READY_TO_WORK').sort(sortJobs),
    WAITING: enrichedJobs.filter(j => j.actionGroup === 'WAITING').sort(sortJobs),
    READY_TO_COLLECT: enrichedJobs.filter(j => j.actionGroup === 'READY_TO_COLLECT').sort(sortJobs),
    COLLECTED: enrichedJobs.filter(j => j.actionGroup === 'COLLECTED').sort(sortJobs),
    OTHER: enrichedJobs.filter(j => j.actionGroup === 'OTHER').sort(sortJobs),
  }
}

/**
 * Get customer flag emoji
 */
export function getCustomerFlagEmoji(flag: string | null | undefined): string | null {
  if (!flag) return null
  
  switch (flag) {
    case 'vip': return '🚩'
    case 'sensitive': return '⚠️'
    case 'awkward': return '😤'
    case 'normal': return null
    default: return null
  }
}

/**
 * Get priority emoji (fire for high priority)
 */
export function getPriorityEmoji(priorityScore: number | null | undefined): string | null {
  if (!priorityScore) return null
  return priorityScore >= 80 ? '🔥' : null
}

/**
 * Check if tracking link is expired
 */
export function isTrackingLinkExpired(expiresAt: string | null | undefined, status?: string): boolean {
  // Reopened and ongoing repairs keep their existing link, even when an old
  // closure timestamp was left behind. Completed records still expire normally.
  if (status && !['COLLECTED', 'COMPLETED', 'CANCELLED'].includes(status)) return false
  if (!expiresAt) return false
  const now = new Date()
  const expires = new Date(expiresAt)
  return now > expires
}

/**
 * Check if a quote-action token is valid (present, not expired, not revoked).
 */
export function isQuoteActionTokenValid(
  token: string | null | undefined,
  expiresAt: string | null | undefined,
  revokedAt: string | null | undefined
): boolean {
  if (!token) return false
  if (revokedAt) return false
  // A token without an expiry was never properly issued — treat as invalid.
  // All issuance paths (migration backfill + send-quote/enquiry routes) set
  // token and expiry together, so NULL expiry is an inconsistent state.
  if (!expiresAt) return false
  return new Date() <= new Date(expiresAt)
}

/**
 * Default quote-action token validity window (60 days).
 */
export const QUOTE_ACTION_TOKEN_TTL_DAYS = 60

/**
 * Expiry timestamp for a freshly issued quote-action token.
 */
export function quoteActionTokenExpiry(): string {
  const d = new Date()
  d.setDate(d.getDate() + QUOTE_ACTION_TOKEN_TTL_DAYS)
  return d.toISOString()
}

/**
 * Generate a cryptographically-random quote-action token (64 hex chars).
 * Uses Node crypto when available; falls back to Web Crypto.
 */
export function generateQuoteActionToken(): string {
  try {
    // Use Node's crypto.randomBytes for a 256-bit random token.
    const nodeCrypto = require('crypto')
    return nodeCrypto.randomBytes(32).toString('hex')
  } catch {
    // Browser/edge fallback
    const arr = new Uint8Array(32)
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(arr)
      return Array.from(arr).map(b => b.toString(16).padStart(2, '0')).join('')
    }
    // Last-resort fallback (should not happen in practice)
    return Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)
  }
}
