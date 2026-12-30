'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import {
  JOB_STATUS_LABELS,
  JOB_STATUS_COLORS,
  SHOP_INFO,
} from '@/lib/constants'
import {
  Package,
  Clock,
  CheckCircle,
  MapPin,
  MessageSquare,
  ChevronDown,
  ChevronUp,
  Smartphone,
  Laptop,
  Tablet,
  Monitor,
  Gamepad2,
  Watch,
  AlertCircle,
  QrCode,
  RefreshCw,
} from 'lucide-react'
import CustomerPaymentSummary, {
  type TrackingPayment,
} from '@/components/CustomerPaymentSummary'
import CustomerWorkUpdates from '@/components/CustomerWorkUpdates'
import TrackingShopContact from '@/components/TrackingShopContact'
import { repairCategory, relatedRepairs } from '@/lib/related-repairs'
import { trackingStageTools } from '@/lib/tracking-presentation'
import {
  currentVisitEvents,
  approvalInCurrentVisit,
} from '@/lib/tracking-visit'
import { customerStatusMessage } from '@/lib/status-messages'
import type { DiagnosticReport } from '@/lib/diagnostic-reports'
import TrackingOptions, { TrackingOption } from '@/components/TrackingOptions'
import CustomerInvoice from '@/components/CustomerInvoice'
import CustomerDiagnosticReports from '@/components/CustomerDiagnosticReports'
import QRCodeDisplay from '@/components/QRCodeDisplay'
import ImHereButton from '@/components/ImHereButton'
import CustomerAftercare from '@/components/CustomerAftercare'
import CustomerRepairContact from '@/components/CustomerRepairContact'
import type { BookingChangeResult } from '@/components/BookingDetailsForm'
import { repairPaymentLink, shortTrackingLink } from '@/lib/utils'
import {
  getDeviceType,
  getTurnaroundEstimate,
  calculateProgressPercent,
  calculateVisitFrequency,
  getReassuranceMessage,
  getDeviceDescription,
  generateActivityLog,
  type ActivityEntry,
} from '@/lib/tracking-utils'

export default function TrackingPageClient({
  resolvedToken,
  shortToken,
}: {
  resolvedToken: string
  shortToken: string
}) {
  const [bookingChanged, setBookingChanged] =
    useState<BookingChangeResult | null>(null)
  const [paymentSummary, setPaymentSummary] = useState<TrackingPayment | null>(
    null,
  )
  const [job, setJob] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [showOptions, setShowOptions] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [publishedReport, setPublishedReport] =
    useState<DiagnosticReport | null>(null)
  const [hasReports, setHasReports] = useState(false)
  const [hasPaymentDetails, setHasPaymentDetails] = useState(false)
  const [showQRCode, setShowQRCode] = useState(false)
  const [lastUpdated, setLastUpdated] = useState<Date>(new Date())
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [showActivityLog, setShowActivityLog] = useState(false)
  const [statusChangedAt, setStatusChangedAt] = useState<Date | null>(null)
  const [previousStatus, setPreviousStatus] = useState<string | null>(null)
  const [isExpired, setIsExpired] = useState(false)
  const [shopCoordinates, setShopCoordinates] = useState({
    latitude: 55.7558,
    longitude: -3.9626,
    radius: 100,
  })
  const [pageViews, setPageViews] = useState<{ viewed_at: string }[]>([])
  const [visitFrequency, setVisitFrequency] = useState<{
    totalVisits: number
    visitsLastHour: number
    visitsLast24h: number
    tier: string
  }>({
    totalVisits: 0,
    visitsLastHour: 0,
    visitsLast24h: 0,
    tier: 'first',
  })
  const [activityLog, setActivityLog] = useState<ActivityEntry[]>([])
  const [jobEvents, setJobEvents] = useState<
    { created_at: string; status: string | null }[]
  >([])
  const [statusTimestamps, setStatusTimestamps] = useState<
    Record<string, string>
  >({})
  const [expandedStep, setExpandedStep] = useState<number | null>(null)
  const visitRequest = useRef<{
    token: string
    promise: Promise<unknown>
  } | null>(null)

  const getDeviceIcon = (deviceMake: string, deviceModel: string) => {
    const combined = `${deviceMake} ${deviceModel}`.toLowerCase()
    if (
      combined.includes('iphone') ||
      (combined.includes('samsung') &&
        !combined.includes('tab') &&
        !combined.includes('book')) ||
      combined.includes('pixel') ||
      combined.includes('oneplus') ||
      combined.includes('huawei') ||
      combined.includes('xiaomi') ||
      combined.includes('motorola') ||
      combined.includes('nokia') ||
      combined.includes('phone') ||
      combined.includes('smartphone') ||
      combined.includes('oppo')
    ) {
      return <Smartphone className="h-8 w-8 md:h-9 md:w-9 text-primary" />
    }
    if (
      combined.includes('ipad') ||
      combined.includes('tablet') ||
      combined.includes('tab ')
    ) {
      return <Tablet className="h-8 w-8 md:h-9 md:w-9 text-primary" />
    }
    if (
      combined.includes('macbook') ||
      combined.includes('laptop') ||
      combined.includes('notebook') ||
      combined.includes('chromebook')
    ) {
      return <Laptop className="h-8 w-8 md:h-9 md:w-9 text-primary" />
    }
    if (
      combined.includes('playstation') ||
      combined.includes('xbox') ||
      combined.includes('nintendo') ||
      combined.includes('switch') ||
      combined.includes('ps4') ||
      combined.includes('ps5') ||
      combined.includes('console')
    ) {
      return <Gamepad2 className="h-8 w-8 md:h-9 md:w-9 text-primary" />
    }
    if (combined.includes('watch') || combined.includes('fitbit')) {
      return <Watch className="h-8 w-8 md:h-9 md:w-9 text-primary" />
    }
    if (
      combined.includes('imac') ||
      combined.includes('desktop') ||
      combined.includes('monitor') ||
      combined.includes('pc')
    ) {
      return <Monitor className="h-8 w-8 md:h-9 md:w-9 text-primary" />
    }
    return <Smartphone className="h-8 w-8 md:h-9 md:w-9 text-primary" />
  }

  const loadJob = useCallback(
    async (showSpinner = false) => {
      if (bookingChanged?.linkChanged) return
      if (showSpinner) setIsRefreshing(true)

      try {
        // Share the initial request even if React runs this effect twice.
        // Automatic polling and the Refresh button only read the tracking data.
        if (visitRequest.current?.token !== resolvedToken) {
          const controller = new AbortController()
          const timeout = setTimeout(() => controller.abort(), 5000)
          visitRequest.current = {
            token: resolvedToken,
            promise: fetch('/api/tracking/view', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ trackingToken: resolvedToken }),
              signal: controller.signal,
            })
              .catch(() => null)
              .finally(() => clearTimeout(timeout)),
          }
        }
        await visitRequest.current.promise
        const res = await fetch(`/api/tracking/${resolvedToken}`, {
          cache: 'no-store',
        })
        if (res.status === 410) {
          setIsExpired(true)
          setLoading(false)
          return
        }
        if (!res.ok) {
          setLoading(false)
          return
        }
        const data = await res.json()
        const jobData = data.job
        const events = currentVisitEvents(
          data.events || [],
          jobData.tracking_visit_started_at,
        )
        const views = data.views || []

        setIsExpired(false)
        setJob(jobData)
        setLastUpdated(new Date())

        if (events.length > 0) {
          setStatusChangedAt(
            new Date(jobData.status_changed_at || events[0].created_at),
          )
          setJobEvents(events)

          // Build a map of status -> timestamp from events. The API now
          // returns a parsed `status` key (not the raw staff-authored
          // message), so no client-side parsing is needed.
          const timestamps: Record<string, string> = {}
          for (const event of events) {
            if (event.status && !timestamps[event.status]) {
              timestamps[event.status] = event.created_at
            }
          }
          if (!timestamps['QUOTE_APPROVED'] && !timestamps['RECEIVED']) {
            timestamps['RECEIVED'] =
              jobData.tracking_visit_started_at || jobData.created_at
          }
          setStatusTimestamps(timestamps)

          if (
            ['DELAYED', 'AWAITING_CUSTOMER', 'CANCELLED'].includes(
              jobData.status,
            ) &&
            events.length > 1
          ) {
            const transientStatuses = new Set([
              'DELAYED',
              'AWAITING_CUSTOMER',
              'CANCELLED',
            ])
            for (let i = 0; i < events.length; i++) {
              const statusKey = events[i].status
              if (statusKey && !transientStatuses.has(statusKey)) {
                setPreviousStatus(statusKey)
                break
              }
            }
          } else {
            setPreviousStatus(null)
          }
        } else {
          setStatusTimestamps({
            RECEIVED: jobData.tracking_visit_started_at || jobData.created_at,
          })
          setJobEvents([])
          setStatusChangedAt(
            new Date(jobData.status_changed_at || jobData.created_at),
          )
          setPreviousStatus(null)
        }

        setPageViews(views)
        const freq = calculateVisitFrequency(views)
        setVisitFrequency({ ...freq, ...(data.visitCounts || {}) })

        if (data.shopCoordinates) {
          setShopCoordinates(data.shopCoordinates)
        }
      } catch (e) {
        console.error('[tracking] Failed to load job:', e)
      } finally {
        setLoading(false)
        // Also release Refresh after an expired link or a failed read.
        if (showSpinner) setTimeout(() => setIsRefreshing(false), 800)
      }
    },
    [resolvedToken, bookingChanged?.linkChanged],
  )

  useEffect(() => {
    if (bookingChanged?.linkChanged) return
    loadJob()
    // Poll every 30 seconds for updates (replaces real-time subscription
    // which required auth — tracking links must work without login)
    const pollInterval = setInterval(() => loadJob(), 30000)
    return () => clearInterval(pollInterval)
  }, [loadJob, bookingChanged?.linkChanged])

  // Generate activity log when data changes
  useEffect(() => {
    if (job && jobEvents) {
      setActivityLog(
        generateActivityLog(job.status_changed_at, pageViews, jobEvents),
      )
    }
  }, [job, jobEvents, pageViews])

  const handleManualRefresh = () => {
    setRefreshKey((value) => value + 1)
    return loadJob(true)
  }
  const reportPanel = (
    <section
      hidden={!hasReports}
      aria-label="Published diagnostic report"
      className="overflow-hidden rounded-2xl border border-primary/30 bg-white dark:bg-gray-800 shadow-sm"
    >
      <TrackingOption title="View diagnostic report">
        <CustomerDiagnosticReports
          embedded
          onAvailableChange={setHasReports}
          onPublishedChange={setPublishedReport}
          refreshKey={refreshKey}
          visitStartedAt={job?.tracking_visit_started_at}
          endpoint={`/api/tracking/${resolvedToken}/diagnostic-reports`}
        />
      </TrackingOption>
    </section>
  )
  const newRepairPanel = (
    <section aria-label="Other repair services" className="rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4 sm:p-5 shadow-sm">
      <h2 className="font-bold text-gray-900 dark:text-white mb-3">Did you know we also repair…</h2>
      <div className="grid grid-cols-3 gap-2 mb-3">
        {relatedRepairs(repairCategory(job?.repair_category, job?.device_make, job?.device_model)).map(service => {
          const Icon = service.id === 'phone' ? Smartphone : service.id === 'computer' ? Laptop : service.id === 'console' ? Gamepad2 : Tablet
          return (
            <div key={service.id} className="rounded-xl bg-gray-50 dark:bg-gray-700/60 px-2 py-3 text-center">
              <Icon className="h-6 w-6 mx-auto mb-2 text-primary" aria-hidden="true" />
              <p className="text-xs sm:text-sm font-semibold text-gray-900 dark:text-white">{service.label}</p>
              <p className="text-xs text-gray-500 dark:text-gray-300 mt-1">{service.detail}</p>
            </div>
          )
        })}
      </div>
      <a
        href="https://nfdr.uk/quote/?utm_source=repair_tracking&amp;utm_medium=referral&amp;utm_campaign=other_repairs"
        target="_blank"
        rel="noopener noreferrer"
        className="block rounded-xl border border-primary/30 px-4 py-3 text-center font-bold text-primary hover:bg-primary/5"
      >
        Book another repair
      </a>
    </section>
  )

  const formatLastUpdated = () => {
    const now = new Date()
    const diffMs = now.getTime() - lastUpdated.getTime()
    const diffSecs = Math.floor(diffMs / 1000)
    if (diffSecs < 10) return 'Just now'
    if (diffSecs < 60) return `${diffSecs} seconds ago`
    const diffMins = Math.floor(diffSecs / 60)
    if (diffMins === 1) return '1 minute ago'
    if (diffMins < 60) return `${diffMins} minutes ago`
    return lastUpdated.toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
    })
  }

  const formatTimeSince = (date: Date | null) => {
    if (!date) return 'Unknown'
    const now = new Date()
    const diffMs = now.getTime() - date.getTime()
    const diffMins = Math.floor(diffMs / 1000 / 60)
    const diffHours = Math.floor(diffMins / 60)
    const diffDays = Math.floor(diffHours / 24)
    if (diffMins < 1) return 'Just now'
    if (diffMins === 1) return '1 minute ago'
    if (diffMins < 60) return `${diffMins} minutes ago`
    if (diffHours === 1) return '1 hour ago'
    if (diffHours < 24) return `${diffHours} hours ago`
    if (diffDays === 1) return '1 day ago'
    return `${diffDays} days ago`
  }

  const formatActivityTime = (timestamp: string) => {
    const d = new Date(timestamp)
    const now = new Date()
    const isToday = d.toDateString() === now.toDateString()
    const yesterday = new Date(now)
    yesterday.setDate(yesterday.getDate() - 1)
    const isYesterday = d.toDateString() === yesterday.toDateString()

    const time = d.toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
    })
    if (isToday) return `${time} — Today`
    if (isYesterday) return `${time} — Yesterday`
    return (
      d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) +
      ` — ${time}`
    )
  }

  const formatStageTimestamp = (timestamp: string | undefined) => {
    if (!timestamp) return null
    const d = new Date(timestamp)
    const now = new Date()
    const isToday = d.toDateString() === now.toDateString()
    const yesterday = new Date(now)
    yesterday.setDate(yesterday.getDate() - 1)
    const isYesterday = d.toDateString() === yesterday.toDateString()

    const time = d.toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
    })
    if (isToday) return `Today at ${time}`
    if (isYesterday) return `Yesterday at ${time}`
    return (
      d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) +
      ` at ${time}`
    )
  }

  // Get a short description for each status step
  const getStatusDescription = (step: string): string => {
    const descriptions: Record<string, string> = {
      QUOTE_APPROVED: 'Your repair is approved and we are ready to start.',
      AWAITING_DEVICE:
        'We have the parts in stock — just bring your device in whenever you are ready.',
      RECEIVED: 'We received your device and added it to our workshop queue.',
      DIAGNOSTIC:
        'We examined your device to identify exactly what needs fixing.',
      AWAITING_DEPOSIT: 'We need a deposit to order the parts for your repair.',
      PARTS_ORDERED: 'Parts have been ordered and are on their way to us.',
      PARTS_ARRIVED:
        'Parts have arrived — bring your device in or we will start if you have already dropped it off.',
      AWAITING_WORKSHOP:
        'Your device is safely checked in and awaiting dedicated workshop time. Some repairs require uninterrupted technician time to complete safely. We will update this page when the repair progresses; no additional update request is needed.',
      IN_REPAIR: 'Your device is being repaired by our technician.',
      READY_TO_COLLECT: 'Your device is ready for collection.',
      COLLECTED: 'You collected your device. Thank you for choosing us!',
    }
    return descriptions[step] || ''
  }

  if (bookingChanged?.linkChanged) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-900 p-5">
        <div className="max-w-md rounded-2xl border-2 border-gray-100 dark:border-gray-700 bg-white dark:bg-gray-800 p-6 shadow-lg space-y-4 text-gray-900 dark:text-white">
          <CheckCircle className="h-10 w-10 text-primary" />
          <h1 className="text-xl font-black">All done</h1>
          <p role="status" className="text-sm">
            {bookingChanged.message}
          </p>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Please use the latest repair link sent to the main contact number.
          </p>
          <a
            className="block rounded-xl bg-primary p-3 text-center font-bold text-white"
            href={`sms:${SHOP_INFO.phone}`}
          >
            Message us if you need a hand
          </a>
        </div>
      </main>
    )
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary"></div>
      </div>
    )
  }

  if (isExpired) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-primary/5 to-white dark:from-gray-900 dark:to-gray-800 flex items-center justify-center p-4">
        <div className="max-w-md mx-auto">
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg p-8 text-center">
            <div className="w-16 h-16 bg-gray-100 dark:bg-gray-700 rounded-full flex items-center justify-center mx-auto mb-4">
              <Package className="h-8 w-8 text-gray-400" />
            </div>
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">
              Repair Documents
            </h1>
            <p className="text-gray-600 dark:text-gray-400 mb-6">
              Live tracking for your previous visit has ended. If your device is
              back with us for another check, please wait for a new
              ready-to-collect message before travelling. Need an update or a
              hand with the link? Send us a message below and we can check it
              for you.
            </p>
          </div>
          <a
            href={`sms:${SHOP_INFO.phone}?body=${encodeURIComponent('Hi, my repair link is no longer showing live updates. Could you check the current repair status for me?')}`}
            className="block rounded-xl bg-primary px-5 py-4 text-center font-bold text-white mt-4 mb-4"
          >
            Message us about my repair link
          </a>
          <CustomerWorkUpdates
            token={resolvedToken}
            visitStartedAt={job?.tracking_visit_started_at}
          />
          <div className="space-y-4 mt-4">
            <CustomerAftercare
              key={`aftercare-${resolvedToken}`}
              token={resolvedToken}
            />
            <div className="overflow-hidden rounded-2xl bg-white dark:bg-gray-800 shadow-sm">
              <CustomerInvoice token={resolvedToken} />
            </div>
            {reportPanel}
            {newRepairPanel}
            <TrackingShopContact share />
            <TrackingOptions
              open={showOptions}
              onToggle={() => setShowOptions(!showOptions)}
            >
              <CustomerRepairContact
                compact
                key={`contact-${resolvedToken}`}
                token={resolvedToken}
                allowAdd={false}
                onBookingChanged={setBookingChanged}
              />
            </TrackingOptions>
          </div>
        </div>
      </div>
    )
  }

  if (!job) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-primary/5 to-white dark:from-gray-900 dark:to-gray-800 flex items-center justify-center p-4">
        <div className="max-w-md mx-auto">
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg p-8 text-center">
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">
              Repair link not found
            </h1>
            <p className="text-gray-600 dark:text-gray-400">
              This tracking link is invalid or has expired.
            </p>
          </div>
          <a
            href="https://nfdr.uk/quote/"
            target="_blank"
            rel="noopener noreferrer"
            className="block mt-4 bg-gradient-to-r from-primary to-primary/90 hover:from-primary/90 hover:to-primary rounded-2xl shadow-lg p-6 text-center transition-all active:scale-95"
          >
            <p className="text-white font-black text-xl mb-2">Need a Repair?</p>
            <p className="text-white/90 text-sm">
              Start a new repair request online
            </p>
          </a>
          <div className="mt-4">
            <TrackingShopContact share />
          </div>
        </div>
      </div>
    )
  }

  // Calculate all the dynamic values
  const deviceType = getDeviceType(job.device_make, job.device_model)
  const repairAgreed = approvalInCurrentVisit(
    job.repair_agreed_at,
    job.tracking_visit_started_at,
  )
  const hasPublishedReport =
    !!publishedReport &&
    (!job.tracking_visit_started_at ||
      new Date(publishedReport.published_at || '').getTime() >=
        new Date(job.tracking_visit_started_at).getTime())
  // A retained report from an earlier visit must not complete a new diagnostic stage.
  const reportForCurrentCheck =
    !!publishedReport?.published_at &&
    new Date(publishedReport.published_at).getTime() >=
      new Date(job.status_changed_at || job.created_at).getTime()
  const diagnosticFinished =
    job.status === 'DIAGNOSTIC' && (repairAgreed || reportForCurrentCheck)
  const stage = trackingStageTools(job.status)
  const localCollection = stage.collection && job.source !== 'hdmi_repair_uk'
  const returnedForCheck = !!job.tracking_visit_started_at || !!job.is_warranty
  // When repair is agreed, diagnostics are complete — treat as if we're moving to repair
  const effectiveStatus =
    job.status === 'DIAGNOSTIC' && repairAgreed ? 'IN_REPAIR' : job.status
  const estimate = getTurnaroundEstimate(
    job.device_make,
    job.device_model,
    job.issue,
    effectiveStatus,
  )
  const hoursInStatus = statusChangedAt
    ? (new Date().getTime() - statusChangedAt.getTime()) / (1000 * 60 * 60)
    : 0
  // If repair is agreed, diagnostic stage is 100% complete
  const progressPercent =
    job.status === 'DIAGNOSTIC' && repairAgreed
      ? 100
      : calculateProgressPercent(hoursInStatus, estimate)
  let reassuranceMessage = getReassuranceMessage(
    job.status,
    visitFrequency.tier as any,
    hoursInStatus,
    estimate,
    repairAgreed,
  )
  if (
    job.status === 'AWAITING_DEPOSIT' &&
    (job.deposit_received ||
      job.payment_received ||
      paymentSummary?.fully_paid ||
      (paymentSummary &&
        paymentSummary.deposit_due_pence === 0 &&
        paymentSummary.paid_pence > 0))
  ) {
    reassuranceMessage =
      'Payment received. We are arranging your parts order and will text you when the parts arrive.'
  }
  // Override PARTS_ARRIVED message if device is already in shop
  if (job.status === 'AWAITING_WORKSHOP') {
    reassuranceMessage =
      "Your device is safely checked in and waiting for workshop time. We'll update this page when there's progress and let you know when it's ready. If you need a hand or the link isn't working, please send us a message."
  }
  if (job.status === 'PARTS_ARRIVED' && job.device_in_shop) {
    reassuranceMessage = `Good news — your parts have arrived and we're getting started. ${estimate.display} from this point.`
  }
  if (job.status === 'DIAGNOSTIC' && reportForCurrentCheck && !repairAgreed) {
    reassuranceMessage =
      'Your diagnostic report is ready below. It explains what we found and any recommended next steps. Your device is not ready to collect unless we confirm it here.'
  }
  if (job.status === 'IN_STORAGE')
    reassuranceMessage =
      'Your device is still with us and ready to collect. Please check the opening hours below, or send us a message if you need to arrange collection.'
  if (
    job.repair_outcome === 'unrepaired' &&
    ['READY_TO_COLLECT', 'IN_STORAGE', 'COLLECTED', 'COMPLETED'].includes(
      job.status,
    )
  ) {
    reassuranceMessage = customerStatusMessage(job)
  }
  const deviceDesc = getDeviceDescription(job.device_make, job.device_model)

  // Build status steps
  const buildStatusSteps = () => {
    const steps: string[] = []
    const journeyBaseStatus =
      ['AWAITING_CUSTOMER', 'DELAYED', 'CANCELLED'].includes(job.status) &&
      previousStatus
        ? previousStatus
        : job.status

    if (job.source !== 'staff_manual' && !returnedForCheck) {
      // Use the last real journey status while a job is temporarily paused.
      steps.push(
        journeyBaseStatus === 'QUOTE_REQUESTED'
          ? 'QUOTE_REQUESTED'
          : journeyBaseStatus === 'AWAITING_DEVICE'
            ? 'AWAITING_DEVICE'
            : 'QUOTE_APPROVED',
      )
    }
    if (job.status === 'DROPPED_OFF' || statusTimestamps.DROPPED_OFF)
      steps.push('DROPPED_OFF')
    steps.push('RECEIVED')
    // Show DIAGNOSTIC step if the job has been through it or is currently/temporarily paused there.
    // We rely on the status field only — diagnosis_notes/diagnostic_report are
    // internal free-text fields and are no longer exposed to the customer.
    if (
      hasPublishedReport ||
      journeyBaseStatus === 'DIAGNOSTIC' ||
      (statusTimestamps && statusTimestamps.DIAGNOSTIC)
    ) {
      steps.push('DIAGNOSTIC')
    }
    const needsDepositStep =
      job.deposit_required || journeyBaseStatus === 'AWAITING_DEPOSIT'
    const needsPartsSteps =
      job.parts_required ||
      ['PARTS_ORDERED', 'PARTS_ARRIVED'].includes(journeyBaseStatus)
    if (needsDepositStep) steps.push('AWAITING_DEPOSIT')
    if (needsPartsSteps) {
      steps.push('PARTS_ORDERED')
      steps.push('PARTS_ARRIVED')
    }
    if (
      journeyBaseStatus === 'AWAITING_WORKSHOP' ||
      statusTimestamps.AWAITING_WORKSHOP
    )
      steps.push('AWAITING_WORKSHOP')
    steps.push('IN_REPAIR')
    steps.push('READY_TO_COLLECT')
    steps.push('COLLECTED')
    return steps
  }

  const statusSteps = buildStatusSteps()
  const getActualStepForPausedStatus = (): string => {
    if (previousStatus && statusSteps.includes(previousStatus))
      return previousStatus

    // Preserve the old delayed fallback behaviour.
    if (job.status === 'DELAYED') {
      if (job.parts_required || job.deposit_required) return 'PARTS_ORDERED'
      return 'IN_REPAIR'
    }

    // AWAITING_CUSTOMER is a temporary blocker, not a journey stage.
    return 'RECEIVED'
  }
  // When repair is agreed, DIAGNOSTIC is done — but we haven't started IN_REPAIR yet.
  // DELAYED and AWAITING_CUSTOMER stay anchored to the last real journey stage.
  const displayStatus = ['DELAYED', 'AWAITING_CUSTOMER', 'CANCELLED'].includes(
    job.status,
  )
    ? getActualStepForPausedStatus()
    : diagnosticFinished
      ? '__AGREED_WAITING__'
      : job.status === 'COMPLETED'
        ? 'COLLECTED'
        : job.status === 'IN_STORAGE'
          ? 'READY_TO_COLLECT'
          : job.status
  const currentStepIndex = diagnosticFinished
    ? statusSteps.indexOf('DIAGNOSTIC') // DIAGNOSTIC is the last completed step
    : statusSteps.indexOf(displayStatus)

  // Show progress bar only for active repair stages (not when diagnostics are complete)
  const showProgressBar =
    ['IN_REPAIR', 'PARTS_ARRIVED'].includes(job.status) ||
    (job.status === 'DIAGNOSTIC' && !diagnosticFinished)

  // Show turnaround time for active stages
  const showTurnaround =
    !diagnosticFinished &&
    ['RECEIVED', 'IN_REPAIR', 'PARTS_ARRIVED', 'DIAGNOSTIC'].includes(
      job.status,
    )

  const showPrimaryPayment = stage.payment

  const collectionQR = (
    <>
      {' '}
      {/* QR Code — Expandable */}
      {job.source !== 'hdmi_repair_uk' &&
        !['COLLECTED', 'COMPLETED', 'CANCELLED'].includes(job.status) && (
          <div className="overflow-hidden rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-sm">
            <button
              type="button"
              aria-expanded={showQRCode}
              aria-controls="collection-qr"
              onClick={() => setShowQRCode(!showQRCode)}
              className="w-full p-5 flex items-center justify-between hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors"
            >
              <div className="flex items-center">
                <QrCode className="h-6 w-6 text-primary mr-3" />
                <span className="font-bold text-gray-900 dark:text-white">
                  {localCollection
                    ? 'Show collection QR code'
                    : 'Collection QR Code'}
                </span>
              </div>
              {showQRCode ? (
                <ChevronUp className="h-5 w-5 text-gray-400" />
              ) : (
                <ChevronDown className="h-5 w-5 text-gray-400" />
              )}
            </button>
            {showQRCode && (
              <div
                id="collection-qr"
                className="px-6 pb-6 text-center border-t border-gray-100 dark:border-gray-700"
              >
                <p className="text-sm text-gray-600 mb-4 mt-4">
                  {localCollection
                    ? 'Show this code to the team when you collect your device.'
                    : 'Keep this code handy for collection. Please wait until we confirm your device is ready.'}
                </p>
                <div className="flex justify-center mb-4">
                  <div className="bg-white p-4 rounded-xl shadow-inner border-2 border-gray-100">
                    <QRCodeDisplay
                      value={shortTrackingLink(shortToken)}
                      size={200}
                    />
                  </div>
                </div>
                <p className="text-xs text-gray-500">
                  Save this page or take a screenshot for easy access
                </p>
              </div>
            )}
          </div>
        )}
    </>
  )

  return (
    <div className="min-h-screen bg-gradient-to-b from-primary/5 to-white dark:from-gray-900 dark:to-gray-800">
      <header className="bg-white dark:bg-gray-800 shadow-sm">
        <div className="max-w-2xl mx-auto px-4 py-4 text-center">
          <h1 className="text-lg font-bold text-gray-900 dark:text-white">
            {SHOP_INFO.name}
          </h1>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 py-6 space-y-4">
        {/* Device Info */}
        <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-sm p-4 md:p-5 border border-gray-200 dark:border-gray-700">
          <div className="flex items-center gap-4 md:gap-5">
            <div className="flex-shrink-0 w-12 h-12 md:w-14 md:h-14 bg-primary/10 rounded-2xl flex items-center justify-center">
              {getDeviceIcon(job.device_make, job.device_model)}
            </div>
            <div className="flex-1 min-w-0">
              <h1 className="text-xl md:text-2xl font-black text-gray-900 dark:text-white leading-tight mb-1">
                {job.device_make || job.device_model
                  ? `${job.device_make || ''} ${job.device_model || ''}`.trim()
                  : 'Your Device'}
              </h1>
              <p className="text-sm text-gray-600 dark:text-gray-300 break-words">
                {job.issue || 'Your repair'}
              </p>
            </div>
          </div>
        </div>

        {/* Current Status — Clean and Scannable */}
        <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg border-2 border-gray-100 dark:border-gray-700">
          <div className="p-5 md:p-6">
            <div className="flex items-center justify-between gap-3 mb-3">
              <h2 className="text-sm font-semibold text-gray-600 dark:text-gray-300">
                {stage.aftercare
                  ? 'Repair complete'
                  : returnedForCheck
                    ? 'Current return visit'
                    : 'Current repair status'}
              </h2>
              <button
                type="button"
                onClick={handleManualRefresh}
                disabled={isRefreshing}
                aria-label="Refresh repair status"
                className="min-h-[44px] inline-flex items-center gap-2 rounded-lg px-3 text-sm font-semibold text-primary hover:bg-primary/5 disabled:opacity-60"
              >
                <RefreshCw
                  aria-hidden="true"
                  className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`}
                />
                {isRefreshing ? 'Checking…' : 'Refresh'}
              </button>
            </div>
            {returnedForCheck && !stage.aftercare && (
              <div
                role="status"
                className="mb-4 rounded-xl bg-blue-50 dark:bg-blue-900/20 p-4 text-sm text-blue-900 dark:text-blue-200"
              >
                <p className="font-bold">
                  {job.is_warranty
                    ? 'Warranty check'
                    : job.device_in_shop
                      ? 'Your device is back with us'
                      : 'New repair visit'}
                </p>
                <p className="mt-1">
                  {stage.collection
                    ? 'This return visit is now ready for collection.'
                    : 'This is the current visit. Please wait for a new ready-to-collect message before coming to collect.'}
                </p>
              </div>
            )}
            {/* Status badge */}
            <div className="mb-3">
              <div
                className={`w-full py-3 md:py-4 rounded-xl font-black text-lg md:text-xl text-center ${
                  job.status === 'DIAGNOSTIC' && repairAgreed
                    ? 'bg-orange-600 text-white'
                    : JOB_STATUS_COLORS[
                        job.status as keyof typeof JOB_STATUS_COLORS
                      ]
                } shadow-md`}
              >
                {job.status === 'DIAGNOSTIC' && repairAgreed
                  ? 'Starting Soon'
                  : diagnosticFinished
                    ? 'Diagnostic report ready'
                    : job.status === 'AWAITING_CUSTOMER'
                      ? 'Waiting for your reply'
                      : job.repair_outcome === 'unrepaired' && stage.collection
                        ? 'Ready to collect — not repaired'
                        : JOB_STATUS_LABELS[
                            job.status as keyof typeof JOB_STATUS_LABELS
                          ]}
              </div>
            </div>

            {/* Next step remains visible, without opening any details. */}
            <div className="bg-primary/5 rounded-xl p-4">
              <h3 className="font-bold text-sm text-gray-900 dark:text-white mb-2">
                What happens next
              </h3>
              <p className="text-sm text-gray-700 dark:text-gray-200 leading-relaxed">
                {reassuranceMessage}
              </p>
            </div>

            {showPrimaryPayment && (
              <CustomerPaymentSummary
                token={resolvedToken}
                onPayment={setPaymentSummary}
                onAvailableChange={setHasPaymentDetails}
                collection={stage.collection}
                refreshKey={refreshKey}
              />
            )}
            {job.status === 'AWAITING_CUSTOMER' && (
              <a
                href={`sms:${SHOP_INFO.phone}`}
                className="mt-4 block rounded-xl bg-primary px-5 py-4 text-center font-bold text-white"
              >
                Reply about my repair
              </a>
            )}

            {job.source !== 'hdmi_repair_uk' &&
              ![
                'READY_TO_COLLECT',
                'IN_STORAGE',
                'COLLECTED',
                'COMPLETED',
                'CANCELLED',
              ].includes(job.status) &&
              (job.device_in_shop ||
                [
                  'DROPPED_OFF',
                  'RECEIVED',
                  'DIAGNOSTIC',
                  'AWAITING_WORKSHOP',
                  'IN_REPAIR',
                  'DELAYED',
                ].includes(job.status)) && (
                <div
                  role="status"
                  className="mt-4 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 p-4"
                >
                  <p className="font-bold text-amber-900 dark:text-amber-200">
                    Not ready to collect yet
                  </p>
                  <p className="text-sm text-amber-800 dark:text-amber-300 mt-1">
                    We&apos;ll let you know when your device is ready. Please
                    wait for our ready-to-collect message before making a trip.
                  </p>
                </div>
              )}
            {showTurnaround && (
              <p className="mt-4 text-sm text-gray-600 dark:text-gray-300">
                Usual time for this stage: {estimate.display}
              </p>
            )}
            {showProgressBar && (
              <div className="mt-3" aria-label="Estimated stage progress">
                <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2 overflow-hidden">
                  <div
                    className="bg-primary h-2 rounded-full transition-all duration-1000"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
                <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                  A time guide only — we&apos;ll confirm when your device is
                  ready.
                </p>
              </div>
            )}
            <p
              className="mt-4 text-xs text-gray-500 dark:text-gray-400"
              aria-live="polite"
            >
              Last checked: {formatLastUpdated()}
            </p>

            {/* Customer-facing update — only shown when staff have published
                a dedicated customer update via the tracking page. Free-text
                internal notes (customer_notes, diagnosis_notes, diagnostic_report)
                are no longer exposed to the customer. */}

            {/* Parts tracking */}
            {job.status === 'PARTS_ORDERED' &&
              job.show_tracking_to_customer &&
              job.parts_tracking_status && (
                <div className="mt-4 bg-purple-50 dark:bg-purple-900/20 border-2 border-purple-200 dark:border-purple-800 rounded-xl p-3 text-center">
                  <p className="text-sm text-purple-800 dark:text-purple-200 font-medium">
                    {job.parts_tracking_status === 'Delivered'
                      ? 'Parts delivered'
                      : job.parts_tracking_status === 'OutForDelivery'
                        ? 'Parts out for delivery today'
                        : job.parts_tracking_status === 'InTransit'
                          ? 'Parts on the way'
                          : job.parts_tracking_status === 'InfoReceived'
                            ? 'Parts order placed'
                            : `Parts status: ${job.parts_tracking_status}`}
                  </p>
                </div>
              )}
          </div>

          {!job.device_in_shop &&
            !job.terms_accepted &&
            ['AWAITING_DEVICE', 'PARTS_ARRIVED'].includes(job.status) && (
              <div className="px-5 md:px-6 pb-5">
                <div className="rounded-2xl border-2 border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-900/20 p-4 text-center">
                  <p className="font-black text-emerald-900 dark:text-emerald-200 text-lg">
                    ⚡ Fast Drop-Off
                  </p>
                  <p className="text-sm text-emerald-800 dark:text-emerald-300 mt-1">
                    Complete the one-minute repair agreement before you come in.
                    Then just hand us the device and go.
                  </p>
                  <a
                    href={`/f/${resolvedToken}`}
                    className="mt-4 block bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-3 px-5 rounded-xl transition-all active:scale-95"
                  >
                    Set Up Fast Drop-Off
                  </a>
                  <p className="text-xs text-emerald-700 dark:text-emerald-400 mt-2">
                    Optional — if you skip this, we can complete the check-in
                    with you when you arrive. No appointment needed.
                  </p>
                  <a
                    href={SHOP_INFO.google_maps_link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 mt-3 text-sm font-bold text-emerald-800 dark:text-emerald-300 underline"
                  >
                    <MapPin className="h-4 w-4" /> Directions & opening hours
                  </a>
                </div>
              </div>
            )}

          {/* READY_TO_COLLECT — directions and I'm Here button */}
          {localCollection && (
            <div className="px-5 md:px-6 pb-5 space-y-3">
              <ImHereButton
                jobId={job.id}
                token={resolvedToken}
                shopLatitude={shopCoordinates.latitude}
                shopLongitude={shopCoordinates.longitude}
                radiusMeters={shopCoordinates.radius}
              />
            </div>
          )}
        </div>

        {stage.invoice && (
          <div className="overflow-hidden rounded-2xl bg-white dark:bg-gray-800 shadow-sm border border-gray-200 dark:border-gray-700">
            <CustomerInvoice token={resolvedToken} />
          </div>
        )}
        {stage.aftercare && (
          <CustomerAftercare
            key={`aftercare-${resolvedToken}`}
            token={resolvedToken}
          />
        )}
        {reportPanel}
        <CustomerWorkUpdates
          token={resolvedToken}
          visitStartedAt={job?.tracking_visit_started_at}
        />

        {localCollection && collectionQR}
        {/* Repair Journey — hidden once the visit is finished; aftercare and
            the invoice matter then, not progress. */}
        {!stage.aftercare && (
        <section
          aria-label="Repair progress"
          className="rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-sm"
        >
          <h2 className="p-5 pb-3 font-bold text-gray-900 dark:text-white">
            Your repair progress
          </h2>
          <div id="repair-journey" className="px-5 pb-1">
            <div className="relative pl-1">
              {statusSteps.map((step, index) => {
                const isAgreedWaiting = displayStatus === '__AGREED_WAITING__'
                const isCurrent = isAgreedWaiting
                  ? false
                  : step === displayStatus
                const isCompleted = isAgreedWaiting
                  ? index <= currentStepIndex
                  : currentStepIndex >= 0
                    ? index < currentStepIndex
                    : false
                const isUpNext =
                  isAgreedWaiting && step === 'IN_REPAIR' && repairAgreed
                const isDelayed =
                  job.status === 'DELAYED' && step === displayStatus
                const isAwaitingCustomerPause =
                  job.status === 'AWAITING_CUSTOMER' && isCurrent
                const stageTimestamp = statusTimestamps[step]
                const isLast = index === statusSteps.length - 1

                return (
                  <div
                    key={step}
                    aria-current={isCurrent ? 'step' : undefined}
                    className="flex items-start gap-3 pb-3 relative"
                  >
                    {/* Line */}
                    {!isLast && (
                      <div
                        className={`absolute left-[7px] top-4 bottom-0 w-px ${isCompleted ? 'bg-green-400' : 'bg-gray-200 dark:bg-gray-700'}`}
                      />
                    )}

                    {/* Dot */}
                    <div
                      className={`flex-shrink-0 w-3.5 h-3.5 rounded-full mt-1.5 relative z-10 ${
                        isCompleted
                          ? 'bg-green-500'
                          : isCurrent
                            ? isDelayed
                              ? 'bg-red-500'
                              : isAwaitingCustomerPause
                                ? 'bg-amber-500'
                                : 'bg-primary'
                            : isUpNext
                              ? 'bg-orange-400'
                              : 'bg-gray-300 dark:bg-gray-600'
                      }`}
                    >
                      {isCurrent &&
                        !stage.newRepair &&
                        !isDelayed &&
                        !isAwaitingCustomerPause && (
                          <div className="absolute inset-0 rounded-full bg-primary animate-ping opacity-75" />
                        )}
                    </div>

                    {/* Text */}
                    <div className="flex-1 -mt-0.5">
                      <p
                        className={`text-sm font-semibold ${
                          isCurrent
                            ? isDelayed
                              ? 'text-red-600'
                              : isAwaitingCustomerPause
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-primary'
                            : isCompleted
                              ? 'text-gray-900 dark:text-white'
                              : isUpNext
                                ? 'text-orange-600 dark:text-orange-400'
                                : 'text-gray-400 dark:text-gray-500'
                        }`}
                      >
                        {
                          JOB_STATUS_LABELS[
                            step as keyof typeof JOB_STATUS_LABELS
                          ]
                        }
                      </p>
                      {isCurrent && (
                        <p
                          className={`text-xs mt-0.5 ${isAwaitingCustomerPause ? 'text-amber-600 dark:text-amber-400' : 'text-primary'}`}
                        >
                          {isAwaitingCustomerPause
                            ? 'Paused here — waiting for your reply'
                            : formatTimeSince(statusChangedAt)}
                        </p>
                      )}
                      {isCompleted && stageTimestamp && (
                        <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">
                          {formatStageTimestamp(stageTimestamp)}
                        </p>
                      )}
                      {isUpNext && (
                        <p className="text-xs text-orange-500 dark:text-orange-400 mt-0.5">
                          Waiting to start
                        </p>
                      )}
                      {diagnosticFinished &&
                        step === 'DIAGNOSTIC' &&
                        isCompleted && (
                          <p className="text-xs text-green-600 dark:text-green-400 mt-0.5">
                            {repairAgreed
                              ? 'Agreed — starting soon'
                              : 'Report ready'}
                          </p>
                        )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </section>
        )}

        {newRepairPanel}
        <TrackingOptions
          open={showOptions}
          onToggle={() => setShowOptions(!showOptions)}
        >
          {!stage.invoice && <CustomerInvoice token={resolvedToken} />}
          {job.status !== 'CANCELLED' && (
            <CustomerRepairContact
              compact
              key={`contact-${resolvedToken}`}
              token={resolvedToken}
              allowAdd={!['COLLECTED', 'COMPLETED'].includes(job.status)}
              onBookingChanged={setBookingChanged}
            />
          )}
          {!showPrimaryPayment && job.status !== 'CANCELLED' && (
            <TrackingOption title="Payment details" visible={hasPaymentDetails}>
              <CustomerPaymentSummary
                embedded
                refreshKey={refreshKey}
                token={resolvedToken}
                onPayment={setPaymentSummary}
                onAvailableChange={setHasPaymentDetails}
              />
            </TrackingOption>
          )}
          {/* Activity Log — Expandable */}
          {activityLog.length > 0 && (
            <div className="">
              <button
                onClick={() => setShowActivityLog(!showActivityLog)}
                aria-expanded={showActivityLog}
                aria-controls="repair-activity"
                className="w-full p-5 flex items-center justify-between hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <Clock className="h-5 w-5 text-primary flex-shrink-0" />
                  <span className="font-bold text-gray-900 dark:text-white text-sm">
                    Recent activity
                  </span>
                </div>
                {showActivityLog ? (
                  <ChevronUp className="h-5 w-5 text-gray-400" />
                ) : (
                  <ChevronDown className="h-5 w-5 text-gray-400" />
                )}
              </button>
              {showActivityLog && (
                <div
                  id="repair-activity"
                  className="px-5 pb-5 space-y-2 border-t border-gray-100 dark:border-gray-700 pt-4"
                >
                  {activityLog.map((entry, i) => (
                    <div key={i} className="flex items-start gap-3">
                      <div
                        className={`flex-shrink-0 w-2 h-2 rounded-full mt-1.5 ${entry.isStatusChange ? 'bg-green-500' : 'bg-gray-300'}`}
                      />
                      <div className="flex-1">
                        <p
                          className={`text-sm ${entry.isStatusChange ? 'font-semibold text-gray-900 dark:text-white' : 'text-gray-600 dark:text-gray-400'}`}
                        >
                          {entry.label}
                        </p>
                        <p className="text-xs text-gray-400 dark:text-gray-500">
                          {formatActivityTime(entry.timestamp)}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {!localCollection && collectionQR}
        </TrackingOptions>
        <TrackingShopContact share={stage.newRepair} />
      </main>
    </div>
  )
}
