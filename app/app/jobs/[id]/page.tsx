'use client'

import { useEffect, useState, useRef } from 'react'
import { createClient } from '@/lib/supabase-browser'
import { Job, JobEvent, SMSLog, EmailLog, JobStatus } from '@/lib/types-v3'
import { JOB_STATUS_LABELS, JOB_STATUS_COLORS, jobStatusLabel } from '@/lib/constants'
import { ArrowLeft, Home, Clock, Package, CheckCircle, Wrench, AlertCircle, RefreshCw, Smartphone, Laptop, Tablet, Monitor, Gamepad2, Watch, Edit, MessageSquare, Eye, EyeOff, Lock, ShieldCheck, Coins, FileText, Send, User, Star, StickyNote, Link2, PoundSterling, Plus, Shield, MessageCircle, Stethoscope, Truck, ExternalLink, DollarSign, XCircle, Phone, ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import ContactActions from '@/components/ContactActions'
import { isPostalRepair } from '@/lib/postal-repair'
import { repairPaymentLink, shortTrackingLink, shortHoursLink } from '@/lib/utils'
import { getFirstName } from '@/lib/sms-template'
import { buildStatusUpdateMessage } from '@/lib/status-messages'
import { pollAiCallStatus, describeAiCallStatus } from '@/lib/ai-call-status'
import { isUkLandline, isLandlineCallPurpose, landlineConsentMessage } from '@/lib/landline-contact'
import StatusChangeModal from '@/components/StatusChangeModal'
import StatusSelectorModal from '@/components/StatusSelectorModal'
import OnboardingGate from '@/components/OnboardingGate'
import DelayReasonModal from '@/components/DelayReasonModal'
import CancellationReasonModal from '@/components/CancellationReasonModal'
import CustomerFlagControls from '@/components/CustomerFlagControls'
import ReviewPlatformControls from '@/components/ReviewPlatformControls'
import CustomerArrivedPrompt from '@/components/CustomerArrivedPrompt'
import JobCompletionChecks from '@/components/JobCompletionChecks'
import { completionChanges, emptyCompletionDraft, type CompletionDraft } from '@/lib/job-completion-checks'
import { jobPaymentState } from '@/lib/job-payment-state'
import TechnicianWorkspace from '@/components/TechnicianWorkspace'
import EditCustomerDetails from '@/components/EditCustomerDetails'
import SlideUpPanel from '@/components/SlideUpPanel'
import DiagnosticReportEditor from '@/components/DiagnosticReportEditor'
import HistoryTabs from '@/components/HistoryTabs'
import CustomSmsComposer from '@/components/CustomSmsComposer'
import PriceSetterModal from '@/components/PriceSetterModal'
import QuickActionsModal from '@/components/QuickActionsModal'
import ConversationThread from '@/components/ConversationThread'
import HdmiPostalPanel from '@/components/HdmiPostalPanel'
import TrackingActivity from '@/components/TrackingActivity'
import PostalTrackingModal from '@/components/PostalTrackingModal'
import PostalWorkshopActions from '@/components/PostalWorkshopActions'
import AuthorisedRepairContacts from '@/components/AuthorisedRepairContacts'

const isIncompleteIntakeValue = (value?: string | null) =>
  !value || ['unknown', 'to be added', 'to be assessed', 'repair needed'].includes(value.trim().toLowerCase())

const jobNeedsIntake = (job: Job) =>
  !job.terms_accepted ||
  isIncompleteIntakeValue(job!.device_make) ||
  isIncompleteIntakeValue(job!.device_model) ||
  isIncompleteIntakeValue(job!.issue)

type PaymentRow = {
  id: string; kind: string; status: string; amount_pence: number
  description?: string | null; customer_email?: string | null
  paid_at?: string | null; created_at?: string | null
}

/**
 * One-line description of a payments-table row for the ledger.
 * 'open' = a Stripe Checkout session was created — the customer pressed Pay
 * but nothing has been taken. Sessions die after ~24h at Stripe, so an 'open'
 * row older than that is abandoned even if the expiry webhook never arrived.
 */
function paymentDisplay(p: PaymentRow) {
  const staleOpen = p.status === 'open' && p.created_at
    ? Date.now() - new Date(p.created_at).getTime() > 24 * 60 * 60 * 1000
    : false
  const effectiveStatus = staleOpen ? 'expired' : p.status
  const kindLabel =
    p.kind === 'job_deposit' || p.kind === 'enquiry_deposit' ? 'Deposit'
    : p.kind === 'job_payment' || p.kind === 'enquiry_payment' ? 'Payment'
    : p.kind === 'postal_initial' ? 'Postal booking payment'
    : p.kind === 'postal_balance' ? 'Repair balance'
    : p.kind === 'postal_extra' ? 'Postage payment'
    : p.kind === 'fund_topup' ? 'Fund top-up'
    : p.kind === 'remote_support' ? 'Remote support'
    : 'Payment'
  const line =
    effectiveStatus === 'paid' ? `${kindLabel} received`
    : effectiveStatus === 'refunded' ? `${kindLabel} refunded`
    : effectiveStatus === 'failed' ? 'Payment failed'
    : effectiveStatus === 'expired' ? 'Payment screen opened — expired'
    : effectiveStatus === 'open' ? 'Payment screen opened — unpaid'
    : `${kindLabel} ${effectiveStatus}`
  const badgeLabel =
    effectiveStatus === 'paid' ? 'Paid'
    : effectiveStatus === 'refunded' ? 'Refunded'
    : effectiveStatus === 'failed' ? 'Failed'
    : effectiveStatus === 'expired' ? 'Expired'
    : effectiveStatus === 'open' ? 'Opened — unpaid'
    : effectiveStatus
  const badgeStyle =
    effectiveStatus === 'paid' ? 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300'
    : effectiveStatus === 'refunded' || effectiveStatus === 'failed' ? 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300'
    : effectiveStatus === 'open' ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
    : 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300'
  const dotStyle =
    effectiveStatus === 'paid' ? 'bg-green-500'
    : effectiveStatus === 'refunded' || effectiveStatus === 'failed' ? 'bg-red-500'
    : effectiveStatus === 'open' ? 'bg-amber-500'
    : 'bg-gray-400'
  return { effectiveStatus, kindLabel, line, badgeLabel, badgeStyle, dotStyle }
}

export default function JobDetailPage({ params }: { params: { id: string } }) {
  const [job, setJob] = useState<Job | null>(null)
  const [events, setEvents] = useState<JobEvent[]>([])
  const [smsLogs, setSmsLogs] = useState<SMSLog[]>([])
  const [emailLogs, setEmailLogs] = useState<EmailLog[]>([])
  const [payments, setPayments] = useState<PaymentRow[]>([])
  const [postalPayment, setPostalPayment] = useState<{paid:number;total:number}|null>(null)
  const [paymentDetail, setPaymentDetail] = useState<PaymentRow | null>(null)
  const [loading, setLoading] = useState(true)
  const [actionLoading, setActionLoading] = useState(false)
  const actionLoadingRef = useRef(false)
  const [showStatusModal, setShowStatusModal] = useState(false)
  const [showStatusSelector, setShowStatusSelector] = useState(false)
  const [showSimpleConfirm, setShowSimpleConfirm] = useState(false)
  const [completionDraft, setCompletionDraft] = useState<CompletionDraft>(emptyCompletionDraft({}))
  const [completionError, setCompletionError] = useState('')
  const [showDelayModal, setShowDelayModal] = useState(false)
  const [showDelayConfirm, setShowDelayConfirm] = useState(false)
  const [showCancellationModal, setShowCancellationModal] = useState(false)
  const [showCancellationConfirm, setShowCancellationConfirm] = useState(false)
  const [newStatus, setNewStatus] = useState<JobStatus | null>(null)
  const [pendingWorkflowStatus, setPendingWorkflowStatus] = useState<JobStatus | null>(null)
  const [pendingDelayReason, setPendingDelayReason] = useState<string>('')
  const [pendingDelayNotes, setPendingDelayNotes] = useState<string>('')
  const [pendingCancellationReason, setPendingCancellationReason] = useState<string>('')
  const [pendingCancellationNotes, setPendingCancellationNotes] = useState<string>('')
  const [willSendSMS, setWillSendSMS] = useState(false)
  const [willSendEmail, setWillSendEmail] = useState(false)
  const [overrideSMS, setOverrideSMS] = useState(false)
  const [overrideEmail, setOverrideEmail] = useState(false)
  const [sendPriceInSms, setSendPriceInSms] = useState(true)
  const [sendPaymentLinkInSms, setSendPaymentLinkInSms] = useState(true)
  const [showPassword, setShowPassword] = useState(false)
  const [showBigPassword, setShowBigPassword] = useState(false)
  const [requestingPasscode, setRequestingPasscode] = useState(false)
  const [passcodeRequestResult, setPasscodeRequestResult] = useState<{ success: boolean; message: string } | null>(null)
  const [decryptedPassword, setDecryptedPassword] = useState<string | null>(null)
  const [showTrackingLinkModal, setShowTrackingLinkModal] = useState(false)
  const [linkCopied, setLinkCopied] = useState(false)
  const [showCustomerArrivedPrompt, setShowCustomerArrivedPrompt] = useState(false)
  const [activePanel, setActivePanel] = useState<'device' | 'customer' | 'diagnostic' | 'history' | 'notes' | 'postal' | null>(null)
  const [showDiagnosticFollowUp, setShowDiagnosticFollowUp] = useState(false)
  const [showDiagnosticResponse, setShowDiagnosticResponse] = useState(false)
  const [historyTab, setHistoryTab] = useState<'all' | 'status' | 'messages' | 'notes' | 'emails' | 'conversation'>('all')
  const [showSmsComposer, setShowSmsComposer] = useState(false)
  const [showPriceModal, setShowPriceModal] = useState(false)
  const [showQuickActions, setShowQuickActions] = useState(false)
  const [aftercareSending, setAftercareSending] = useState(false)
  const [editingName, setEditingName] = useState(false)
  const [nameValue, setNameValue] = useState('')
  const [editingPhone, setEditingPhone] = useState(false)
  const [phoneValue, setPhoneValue] = useState('')
  const [editingEmail, setEditingEmail] = useState(false)
  const [emailValue, setEmailValue] = useState('')
  const [diagnosticSmsMessage, setDiagnosticSmsMessage] = useState<string | null>(null)
  const [statusUpdateSmsMessage, setStatusUpdateSmsMessage] = useState<string | null>(null)
  const [reviewToggling, setReviewToggling] = useState(false)
  const [showReviewReason, setShowReviewReason] = useState(false)
  const [showReviewPlatforms, setShowReviewPlatforms] = useState(false)
  const [partsCarrier, setPartsCarrier] = useState<'auto' | 'royalmail' | 'dpd' | 'evri'>('auto')
  const [partsTrackingNumber, setPartsTrackingNumber] = useState('')
  const [showPartsTrackingForm, setShowPartsTrackingForm] = useState(false)
  const [savingPartsInfo, setSavingPartsInfo] = useState(false)
  // Manual "part used" — for jobs the auto-matcher can't confidently place.
  const [showStockPicker, setShowStockPicker] = useState(false)
  const [stockPickerItems, setStockPickerItems] = useState<{ id: string; name: string; category: string; quantity: number }[]>([])
  const [stockPickerSearch, setStockPickerSearch] = useState('')
  const [stockPickerMsg, setStockPickerMsg] = useState('')
  const [stockPickerBusy, setStockPickerBusy] = useState(false)
  const [bookingHoldBusy, setBookingHoldBusy] = useState(false)
  const [bookingHoldError, setBookingHoldError] = useState('')
  const router = useRouter()
  const searchParams = useSearchParams()
  const supabase = createClient() as any

  const requestPasscode = async () => {
    if (!job || requestingPasscode || job.device_password || job.password_not_applicable) return
    if (!window.confirm('Send the customer a secure link to provide their device password or passcode?')) return
    setRequestingPasscode(true)
    setPasscodeRequestResult(null)
    try {
      const response = await fetch('/api/password/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: job.id }),
      })
      const data = await response.json()
      if (!response.ok || !data.success) throw new Error(data.error || 'The request could not be sent. Please try again.')
      setPasscodeRequestResult({ success: true, message: `Secure passcode request sent by ${data.channel === 'email' ? 'email' : 'text'}.` })
    } catch (error) {
      setPasscodeRequestResult({ success: false, message: error instanceof Error ? error.message : 'The request could not be sent.' })
    } finally {
      setRequestingPasscode(false)
    }
  }

  const openStockPicker = async () => {
    setShowStockPicker(true)
    setStockPickerMsg('')
    setStockPickerSearch('')
    try {
      const res = await fetch('/api/stock')
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not load stock')
      setStockPickerItems(data.items || [])
    } catch (e: any) {
      setStockPickerMsg(e.message || 'Could not load stock')
    }
  }

  const takeStockItem = async (itemId: string, name: string) => {
    setStockPickerBusy(true)
    setStockPickerMsg('')
    try {
      const res = await fetch('/api/stock/use-for-job', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: params.id, itemId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || data.error) {
        setStockPickerMsg(data.error || 'Could not update stock')
      } else if (data.already) {
        setStockPickerMsg(`${name} was already counted for this job`)
      } else {
        setShowStockPicker(false)
        loadJobData()
      }
    } catch {
      setStockPickerMsg('No connection — try again')
    }
    setStockPickerBusy(false)
  }

  const changeBookingHold = async (keepOpen: boolean) => {
    if (!job || bookingHoldBusy) return
    const note = keepOpen ? window.prompt('Optional: when is the customer planning to come in?', '') : ''
    if (note === null) return
    setBookingHoldBusy(true)
    setBookingHoldError('')
    try {
      const res = await fetch(`/api/jobs/${job.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ booking_keep_open: keepOpen, booking_keep_open_reason: note }),
      })
      const result = await res.json()
      if (!res.ok) throw new Error(result.error || 'Could not update booking')
      await loadJobData()
    } catch (error: any) {
      setBookingHoldError(error.message || 'Could not update booking')
    } finally { setBookingHoldBusy(false) }
  }

  const getDeviceIcon = (deviceMake: string, deviceModel: string) => {
    const combined = `${deviceMake} ${deviceModel}`.toLowerCase()
    
    if (combined.includes('iphone') || combined.includes('samsung') || combined.includes('pixel') || combined.includes('phone')) {
      return <Smartphone className="h-16 w-16 md:h-20 md:w-20 text-primary" />
    }
    if (combined.includes('ipad') || combined.includes('tablet')) {
      return <Tablet className="h-16 w-16 md:h-20 md:w-20 text-primary" />
    }
    if (combined.includes('macbook') || combined.includes('laptop')) {
      return <Laptop className="h-16 w-16 md:h-20 md:w-20 text-primary" />
    }
    if (combined.includes('playstation') || combined.includes('xbox') || combined.includes('switch')) {
      return <Gamepad2 className="h-16 w-16 md:h-20 md:w-20 text-primary" />
    }
    if (combined.includes('watch')) {
      return <Watch className="h-16 w-16 md:h-20 md:w-20 text-primary" />
    }
    if (combined.includes('imac') || combined.includes('monitor')) {
      return <Monitor className="h-16 w-16 md:h-20 md:w-20 text-primary" />
    }
    return <Smartphone className="h-16 w-16 md:h-20 md:w-20 text-primary" />
  }

  useEffect(() => {
    loadJobData()
    
    // Check if arrived from customer arrival notification
    const arrivedParam = searchParams.get('customer_arrived')
    if (arrivedParam === 'true') {
      setShowCustomerArrivedPrompt(true)
    }

    // Real-time subscription for this job
    // Skip loadJobData when an action is in progress to prevent race conditions
    // where stale data overwrites optimistic updates
    const jobSubscription = supabase
      .channel(`job-${params.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'jobs', filter: `id=eq.${params.id}` }, () => {
        if (!actionLoadingRef.current) loadJobData()
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'job_events', filter: `job_id=eq.${params.id}` }, () => {
        if (!actionLoadingRef.current) loadJobData()
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sms_logs', filter: `job_id=eq.${params.id}` }, () => {
        if (!actionLoadingRef.current) loadJobData()
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'email_logs', filter: `job_id=eq.${params.id}` }, () => {
        if (!actionLoadingRef.current) loadJobData()
      })
      .subscribe()

    return () => {
      jobSubscription.unsubscribe()
    }
  }, [params.id])

  // Auto-show customer arrived prompt if customer is waiting (within last 30 minutes)
  useEffect(() => {
    if (job && job.customer_arrived_at && job!.status === 'READY_TO_COLLECT') {
      const arrivedAt = new Date(job.customer_arrived_at)
      const now = new Date()
      const minutesSinceArrival = (now.getTime() - arrivedAt.getTime()) / (1000 * 60)
      
      // Show prompt if customer arrived within last 30 minutes
      if (minutesSinceArrival < 30) {
        setShowCustomerArrivedPrompt(true)
      }
    }
  }, [job])

  useEffect(() => {
    if (job?.id) void loadScheduledCalls()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.id])

  // QR scans and tile quick actions go through the same price/payment checks.
  useEffect(() => {
    const intent = searchParams.get('complete') || (searchParams.get('collect') === 'true' ? 'COLLECTED' : null)
    if (job && (intent === 'READY_TO_COLLECT' || intent === 'COLLECTED')) {
      router.replace(`/app/jobs/${params.id}`)
      void handleWorkflowStatusChange(intent)
    }
  }, [job?.id, searchParams])

  const loadJobData = async () => {
    const { data: jobData } = await supabase
      .from('jobs')
      .select('*')
      .eq('id', params.id)
      .single()

    const { data: eventsData } = await supabase
      .from('job_events')
      .select('*')
      .eq('job_id', params.id)
      .order('created_at', { ascending: false })

    const { data: smsData } = await supabase
      .from('sms_logs')
      .select('*')
      .eq('job_id', params.id)
      .order('created_at', { ascending: false })

    const { data: emailData } = await supabase
      .from('email_logs')
      .select('*')
      .eq('job_id', params.id)
      .order('created_at', { ascending: false })

    // HDMI postal jobs send customer emails via hdmi_outbox (keyed on the
    // booking, not the job) — fold them into the email log so History shows
    // everything that actually went out. Tables are RLS-locked, so this goes
    // through the staff API.
    let hdmiEmails: any[] = []
    let currentPostalPayment: {paid:number;total:number}|null = null
    if (jobData?.source === 'hdmi_repair_uk') {
      try {
        const res = await fetch(`/api/jobs/${params.id}/hdmi-refund`)
        const d = res.ok ? await res.json() : null
        hdmiEmails = d?.emails || []
        if(Number.isInteger(d?.paid_pence)&&Number.isInteger(d?.total_pence)) currentPostalPayment={paid:d.paid_pence,total:d.total_pence}
      } catch { /* panel data is non-critical */ }
    }

    setPostalPayment(currentPostalPayment)
    if (jobData) {
      setJob(jobData)
      setPartsTrackingNumber(jobData.parts_tracking_number || '')
    }
    if (eventsData) setEvents(eventsData)
    if (smsData) setSmsLogs(smsData)
    if (emailData || hdmiEmails.length) setEmailLogs([...(emailData || []), ...hdmiEmails])
    // Payments table is service-role only — read it through the staff API
    fetch(`/api/jobs/${params.id}/payments`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.payments) setPayments(d.payments); if(d?.postalPayment) setPostalPayment(d.postalPayment) })
      .catch(() => {})
    setLoading(false)
  }

  // For manual status changes (from selector modal) - use triple confirmation
  const handleManualStatusChange = async (status: JobStatus) => {
    if (status === 'READY_TO_COLLECT' || status === 'COLLECTED') {
      setShowStatusSelector(false)
      await handleWorkflowStatusChange(status)
      return
    }
    setNewStatus(status)
    
    // Special handling for DELAYED status - show delay reason modal
    if (status === 'DELAYED') {
      setShowDelayModal(true)
      return
    }
    
    // Special handling for CANCELLED status - show cancellation reason modal
    if (status === 'CANCELLED') {
      setShowCancellationModal(true)
      return
    }
    
    // Check notification config for this status
    const { data: config } = await supabase
      .from('notification_config')
      .select('send_sms, send_email, is_active')
      .eq('status_key', status)
      .single()
    
    // Only offer channels the customer actually has. If this status is
    // normally SMS-only but the customer has no phone, offer email instead.
    const hasPhone = !isPostalRepair(job) && !!String(job?.customer_phone || '').trim() && !isUkLandline(job?.customer_phone)
    const hasEmail = !isPostalRepair(job) && !!String(job?.customer_email || '').trim()
    let shouldSendSMS = !!(config?.send_sms && config?.is_active && hasPhone)
    if (status === 'PARTS_ARRIVED' && job?.device_in_shop) {
      shouldSendSMS = false
    }
    const shouldSendEmail = !!(
      config?.is_active &&
      hasEmail &&
      (config?.send_email || (!hasPhone && config?.send_sms))
    )
    
    setWillSendSMS(shouldSendSMS)
    setWillSendEmail(shouldSendEmail)
    setOverrideSMS(false)
    setOverrideEmail(false)
    setSendPriceInSms(true)
    
    setShowStatusModal(true)
  }

  const handleSaveName = async () => {
    if (!nameValue.trim()) return
    setActionLoading(true)
    try {
      await supabase.from('jobs').update({ customer_name: nameValue.trim() }).eq('id', job!.id)
      await supabase.from('job_events').insert({
        job_id: job!.id,
        type: 'SYSTEM',
        message: `Customer name updated to: ${nameValue.trim()}`,
      })
      setEditingName(false)
      loadJobData()
    } catch (err) {
      console.error('Failed to update name:', err)
    } finally {
      setActionLoading(false)
    }
  }

  const handleSavePhone = async () => {
    if (!phoneValue.trim()) return
    setActionLoading(true)
    try {
      await supabase.from('jobs').update({ customer_phone: phoneValue.trim() }).eq('id', job!.id)
      await supabase.from('job_events').insert({
        job_id: job!.id,
        type: 'SYSTEM',
        message: `Customer phone updated to: ${phoneValue.trim()}`,
      })
      setEditingPhone(false)
      loadJobData()
    } catch (err) {
      console.error('Failed to update phone:', err)
    } finally {
      setActionLoading(false)
    }
  }

  const handleSaveEmail = async () => {
    setActionLoading(true)
    try {
      await supabase.from('jobs').update({ customer_email: emailValue.trim() || null }).eq('id', job!.id)
      await supabase.from('job_events').insert({
        job_id: job!.id,
        type: 'SYSTEM',
        message: emailValue.trim() ? `Customer email updated to: ${emailValue.trim()}` : 'Customer email cleared',
      })
      setEditingEmail(false)
      loadJobData()
    } catch (err) {
      console.error('Failed to update email:', err)
    } finally {
      setActionLoading(false)
    }
  }

  const handleSavePartsInfo = async () => {
    if (!job) return
    setSavingPartsInfo(true)
    try {
      const updateData: any = {
        parts_tracking_number: partsTrackingNumber.trim() || null,
      }
      await supabase.from('jobs').update(updateData).eq('id', job!.id)
      await supabase.from('job_events').insert({
        job_id: job!.id,
        type: 'SYSTEM',
        message: `Parts tracking info updated${partsTrackingNumber ? ` - Tracking: ${partsTrackingNumber} (${partsCarrier === 'auto' ? 'auto-detect' : partsCarrier})` : ''}`,
      })

      await loadJobData()
    } catch (err) {
      console.error('Failed to save parts info:', err)
    } finally {
      setSavingPartsInfo(false)
    }
  }

  const getCarrierTrackingUrl = (carrier: string, trackingNumber: string) => {
    const tn = trackingNumber.trim().toUpperCase()
    switch (carrier) {
      case 'royalmail':
        return `https://www.royalmail.com/track-your-item?trackNumber=${tn}`
      case 'dpd':
        return `https://track.dpd.co.uk/search?parcelRef=${trackingNumber.trim()}`
      case 'evri':
        return `https://www.evri.com/track/${trackingNumber.trim()}`
      default:
        // Auto-detect from tracking number format
        if (/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(tn)) return `https://www.royalmail.com/track-your-item?trackNumber=${tn}`
        if (/^\d{14,15}$/.test(tn)) return `https://track.dpd.co.uk/search?parcelRef=${trackingNumber.trim()}`
        return `https://www.evri.com/track/${trackingNumber.trim()}`
    }
  }

  const getCarrierFromJob = () => {
    if (!job?.parts_tracking_number) return null
    const tn = job!.parts_tracking_number.trim().toUpperCase()
    if (/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(tn)) return 'royalmail'
    if (/^\d{14,15}$/.test(tn)) return 'dpd'
    return 'evri'
  }

  const handleQuickReviewToggle = async () => {
    setReviewToggling(true)
    try {
      const newValue = !job!.skip_review_request
      await supabase.from('jobs').update({ skip_review_request: newValue } as any).eq('id', job!.id)
      await supabase.from('job_events').insert({
        job_id: job!.id,
        type: 'SYSTEM',
        message: `Review request ${newValue ? 'DISABLED' : 'ENABLED'}`,
      } as any)
      loadJobData()
    } catch (err) {
      console.error('Failed to toggle review:', err)
    } finally {
      setReviewToggling(false)
    }
  }

  // Postal job status triggers touch server-only booking/outbox tables. Keep
  // the browser role away from those tables; use the staff-verified endpoint.
  const persistJobStatus = async (patch: Record<string, unknown>): Promise<{error: {message: string} | null}> => {
    if (!job) return {error: {message: 'Repair not loaded'}}
    if (!isPostalRepair(job)) {
      const {error} = await supabase.from('jobs').update(patch).eq('id', job.id)
      return {error}
    }
    try {
      const response = await fetch(`/api/jobs/${job.id}/postal-status`, {
        method: 'PATCH', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(patch),
      })
      const result = await response.json()
      return { error: response.ok ? null : {message: result.error || 'Postal status update failed'} }
    } catch {
      return {error: {message: 'Could not reach the repair server. Please try again.'}}
    }
  }

  // For workflow status changes - use single confirmation with notification check
  const handleWorkflowStatusChange = async (status: JobStatus, outcome?: 'repaired' | 'unrepaired') => {
    setPendingWorkflowStatus(status)
    const draft = emptyCompletionDraft(job || {})
    setCompletionDraft(outcome && isPostalRepair(job) ? {...draft, outcome} : draft)
    setCompletionError('')
    
    // Check notification config for this status
    const { data: config } = await supabase
      .from('notification_config')
      .select('send_sms, send_email, is_active')
      .eq('status_key', status)
      .single()
    
    // Only offer channels the customer actually has. If this status is
    // normally SMS-only but the customer has no phone, offer email instead.
    const hasPhone = !isPostalRepair(job) && !!String(job?.customer_phone || '').trim() && !isUkLandline(job?.customer_phone)
    const hasEmail = !isPostalRepair(job) && !!String(job?.customer_email || '').trim()
    let shouldSendSMS = !!(config?.send_sms && config?.is_active && hasPhone)
    if (status === 'PARTS_ARRIVED' && job?.device_in_shop) {
      shouldSendSMS = false
    }
    const shouldSendEmail = !!(
      config?.is_active &&
      hasEmail &&
      (config?.send_email || (!hasPhone && config?.send_sms))
    )
    
    setWillSendSMS(shouldSendSMS)
    setWillSendEmail(shouldSendEmail)
    setOverrideSMS(false)
    setOverrideEmail(false)
    setSendPriceInSms(true)
    setSendPaymentLinkInSms(true)

    setShowSimpleConfirm(true)
  }

  const confirmWorkflowStatusChange = async () => {
    if (!job || !pendingWorkflowStatus || actionLoadingRef.current) return
    const completion = completionChanges(job, pendingWorkflowStatus, completionDraft)
    if (completion.error) { setCompletionError(completion.error); return }
    actionLoadingRef.current = true
    setActionLoading(true)
    setShowSimpleConfirm(false)

    // Prepare update object with status and device_in_shop
    const updateData: any = { status: pendingWorkflowStatus, status_changed_at: new Date().toISOString(), ...completion.patch }
    
    // Set device_in_shop based on status transition
    if (['RECEIVED', 'DIAGNOSTIC', 'IN_REPAIR', 'READY_TO_COLLECT', 'IN_STORAGE', 'DELAYED'].includes(pendingWorkflowStatus)) {
      updateData.device_in_shop = true  // Device must be in shop for any workshop status
    } else if (pendingWorkflowStatus === 'COLLECTED') {
      updateData.device_in_shop = false  // Device no longer in shop
      updateData.customer_arrived_at = null  // Clear arrival indicator

    }

    let { error: updateError } = await persistJobStatus(updateData)

    if (updateError) {
      console.error('Failed to update job:', updateError)
      // If repair_outcome column doesn't exist yet, retry without it
      if (updateError.message.includes('repair_outcome') || updateError.message.includes('Could not find')) {
        const { repair_outcome, ...dataWithoutOutcome } = updateData
        const { error: retryError } = await persistJobStatus(dataWithoutOutcome)
        updateError = retryError
      }
    }

    // If the update still failed, abort — don't proceed with events/SMS/email
    if (updateError) {
      console.error('Status update failed, aborting:', updateError)
      alert(`Failed to update status: ${updateError.message}`)
      await loadJobData()
      actionLoadingRef.current = false
      setActionLoading(false)
      setPendingWorkflowStatus(null)
      return
    }

    if (['READY_TO_COLLECT', 'COLLECTED'].includes(pendingWorkflowStatus)) {
      await supabase.from('job_events').insert({ job_id: job.id, type: 'NOTE', message: completionDraft.noCharge ? `No-charge repair confirmed: ${completionDraft.noChargeReason.trim()}` : `Repair total confirmed: £${Number(completion.patch.price_total).toFixed(2)}${pendingWorkflowStatus === 'COLLECTED' ? completionDraft.payment === 'paid' ? ' — payment confirmed in full' : ' — collected with payment outstanding' : ''}` })
    }

    // Optimistic update - update local state immediately
    setJob({ ...job, ...updateData } as Job)

    // Allocate a confirmed shelf part when the device arrives, not only on completion.
    // The stock RPC deduplicates allocation, manual use and completion.
    const receivingPart = ['RECEIVED','IN_REPAIR'].includes(pendingWorkflowStatus)
    if (receivingPart || ['READY_TO_COLLECT','COLLECTED'].includes(pendingWorkflowStatus)) {
      try {
        const stockResponse = await fetch('/api/stock/use-for-job', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jobId: job!.id, outcome: receivingPart ? null : completionDraft.outcome, allocate: receivingPart }),
        })
        if (!stockResponse.ok) console.error('Stock allocation failed', await stockResponse.text())
      } catch (error) { console.error('Stock allocation failed', error) }
    }

    await supabase.from('job_events').insert({
      job_id: job!.id,
      type: 'STATUS_CHANGE',
      message: `Status changed to ${jobStatusLabel(pendingWorkflowStatus, job.source)}`,
    })

    await supabase.from('notifications').insert({
      type: 'STATUS_UPDATE',
      title: `Job ${job!.job_ref} updated`,
      body: `Status changed to ${jobStatusLabel(pendingWorkflowStatus, job.source)}`,
      job_id: job!.id,
    })

    // Queue SMS for status change (unless overridden)
    if (!overrideSMS) {
      try {
        const response = await fetch('/api/jobs/queue-status-sms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jobId: job!.id,
            status: pendingWorkflowStatus,
            sendPriceInSms,
            sendPaymentLinkInSms,
          }),
        })
        if (!response.ok) {
          const error = await response.text()
          console.error('SMS queue failed:', error)
        }
      } catch (error) {
        console.error('Failed to queue status SMS:', error)
      }
    }

    // Send email notification (unless overridden)
    if (!overrideEmail) {
      if (job!.customer_email) {
        try {
          const emailResponse = await fetch('/api/email/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jobId: job!.id,
              type: 'STATUS_UPDATE',
              sendPriceInSms,
            }),
          })
          await emailResponse.json()
        } catch (error) {
          console.error('Failed to send email:', error)
        }
      }
    }

    await loadJobData()
    actionLoadingRef.current = false
    setActionLoading(false)
    setPendingWorkflowStatus(null)
  }

  const handleDelayReasonSubmit = async (reason: string, notes: string) => {
    // Store delay reason and notes, then check notification config
    setPendingDelayReason(reason)
    setPendingDelayNotes(notes)
    setShowDelayModal(false)
    
    // Check notification config for DELAYED status
    const { data: config } = await supabase
      .from('notification_config')
      .select('send_sms, send_email, is_active')
      .eq('status_key', 'DELAYED')
      .single()
    
    {
      const hasPhone = !isPostalRepair(job) && !!String(job?.customer_phone || '').trim() && !isUkLandline(job?.customer_phone)
      const hasEmail = !isPostalRepair(job) && !!String(job?.customer_email || '').trim()
      setWillSendSMS(!!(config?.send_sms && config?.is_active && hasPhone))
      setWillSendEmail(!!(
        config?.is_active &&
        hasEmail &&
        (config?.send_email || (!hasPhone && config?.send_sms))
      ))
    }
    setOverrideSMS(false)
    setOverrideEmail(false)
    setSendPriceInSms(true)
    
    // Show confirmation modal
    setShowDelayConfirm(true)
  }

  const confirmDelayStatusChange = async () => {
    if (!job) return
    setActionLoading(true)
    setShowDelayConfirm(false)

    // Update job with DELAYED status and delay reason/notes
    const {error: updateError} = await persistJobStatus({
      status: 'DELAYED', delay_reason: pendingDelayReason, delay_notes: pendingDelayNotes,
    })
    if (updateError) {
      alert(`Failed to update status: ${updateError.message}`)
      await loadJobData()
      setActionLoading(false)
      return
    }

    await supabase.from('job_events').insert({
      job_id: job!.id,
      type: 'STATUS_CHANGE',
      message: `Status changed to Delayed - ${pendingDelayReason}`,
    } as any)

    await supabase.from('notifications').insert({
      type: 'STATUS_UPDATE',
      title: `Job ${job!.job_ref} delayed`,
      body: `Delay reason: ${pendingDelayReason}`,
      job_id: job!.id,
    } as any)

    // Queue SMS for DELAYED status (will include delay_reason and delay_notes) - unless overridden
    if (!overrideSMS) {
      try {
        await fetch('/api/jobs/queue-status-sms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jobId: job!.id,
            status: 'DELAYED',
            sendPriceInSms,
          }),
        })
      } catch (error) {
        console.error('Failed to queue delay SMS:', error)
      }
    }

    // Send email notification (unless overridden)
    if (!overrideEmail) {
      if (job!.customer_email) {
        try {
          await fetch('/api/email/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jobId: job!.id,
              type: 'STATUS_UPDATE',
              sendPriceInSms,
            }),
          })
        } catch (error) {
          console.error('Failed to send delay email:', error)
        }
      }
    }

    await loadJobData()
    setActionLoading(false)
    setPendingDelayReason('')
    setPendingDelayNotes('')
  }

  const handleCancellationReasonSubmit = async (reason: string, notes: string) => {
    // Store cancellation reason and notes, then check notification config
    setPendingCancellationReason(reason)
    setPendingCancellationNotes(notes)
    setShowCancellationModal(false)
    
    // Check notification config for CANCELLED status
    const { data: config } = await supabase
      .from('notification_config')
      .select('send_sms, send_email, is_active')
      .eq('status_key', 'CANCELLED')
      .single()
    
    {
      const hasPhone = !isPostalRepair(job) && !!String(job?.customer_phone || '').trim() && !isUkLandline(job?.customer_phone)
      const hasEmail = !isPostalRepair(job) && !!String(job?.customer_email || '').trim()
      setWillSendSMS(!!(config?.send_sms && config?.is_active && hasPhone))
      setWillSendEmail(!!(
        config?.is_active &&
        hasEmail &&
        (config?.send_email || (!hasPhone && config?.send_sms))
      ))
    }
    setOverrideSMS(false)
    setOverrideEmail(false)
    setSendPriceInSms(true)
    
    // Show confirmation modal
    setShowCancellationConfirm(true)
  }

  const confirmCancellationStatusChange = async () => {
    if (!job) return
    setActionLoading(true)
    setShowCancellationConfirm(false)

    // Update job with CANCELLED status and cancellation reason/notes
    const {error: updateError} = await persistJobStatus({
      status: 'CANCELLED', cancellation_reason: pendingCancellationReason, cancellation_notes: pendingCancellationNotes,
    })
    if (updateError) {
      alert(`Failed to update status: ${updateError.message}`)
      await loadJobData()
      setActionLoading(false)
      return
    }

    await supabase.from('job_events').insert({
      job_id: job!.id,
      type: 'STATUS_CHANGE',
      message: `Status changed to Cancelled - ${pendingCancellationReason}`,
    } as any)

    await supabase.from('notifications').insert({
      type: 'STATUS_UPDATE',
      title: `Job ${job!.job_ref} cancelled`,
      body: `Cancellation reason: ${pendingCancellationReason}`,
      job_id: job!.id,
    } as any)

    // Queue SMS for CANCELLED status (will include cancellation_reason and cancellation_notes) - unless overridden
    if (!overrideSMS) {
      try {
        await fetch('/api/jobs/queue-status-sms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jobId: job!.id,
            status: 'CANCELLED',
            sendPriceInSms,
          }),
        })
      } catch (error) {
        console.error('Failed to queue cancellation SMS:', error)
      }
    }

    // Send email notification (unless overridden)
    if (!overrideEmail) {
      if (job!.customer_email) {
        try {
          await fetch('/api/email/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jobId: job!.id,
              type: 'STATUS_UPDATE',
              sendPriceInSms,
            }),
          })
        } catch (error) {
          console.error('Failed to send cancellation email:', error)
        }
      }
    }

    await loadJobData()
    setActionLoading(false)
    setPendingCancellationReason('')
    setPendingCancellationNotes('')
  }

  const confirmStatusChange = async (overrideSMSParam: boolean, overrideEmailParam: boolean) => {
    if (!job || !newStatus) return
    if (newStatus === 'READY_TO_COLLECT' || newStatus === 'COLLECTED') {
      setShowStatusModal(false)
      await handleWorkflowStatusChange(newStatus)
      return
    }
    
    actionLoadingRef.current = true
    setActionLoading(true)
    setShowStatusModal(false)

    const message = `Status changed to ${jobStatusLabel(newStatus, job?.source)}`

    // Prepare update object with status and device_in_shop
    const updateData: any = { status: newStatus, status_changed_at: new Date().toISOString() }
    
    // Set device_in_shop based on status transition
    if (['RECEIVED', 'DIAGNOSTIC', 'IN_REPAIR', 'READY_TO_COLLECT', 'IN_STORAGE', 'DELAYED'].includes(newStatus)) {
      updateData.device_in_shop = true  // Device must be in shop for any workshop status
    }

    const { error: updateError } = await persistJobStatus(updateData)

    if (updateError) {
      console.error('Status update failed, aborting:', updateError)
      alert(`Failed to update status: ${updateError.message}`)
      await loadJobData()
      actionLoadingRef.current = false
      setActionLoading(false)
      setNewStatus(null)
      return
    }

    // Optimistic update - update local state immediately
    setJob({ ...job, ...updateData } as Job)

    await supabase.from('job_events').insert({
      job_id: job!.id,
      type: 'STATUS_CHANGE',
      message,
    } as any)

    await supabase.from('notifications').insert({
      type: 'STATUS_UPDATE',
      title: `Job ${job!.job_ref} updated`,
      body: message,
      job_id: job!.id,
    } as any)

    // Queue SMS for status change (unless overridden) - use parameter directly
    if (!overrideSMSParam) {
      try {
        const response = await fetch('/api/jobs/queue-status-sms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jobId: job!.id,
            status: newStatus,
            sendPriceInSms,
            sendPaymentLinkInSms,
          }),
        })
        if (!response.ok) {
          const error = await response.text()
          console.error('SMS queue failed:', error)
        }
      } catch (error) {
        console.error('Failed to queue status SMS:', error)
      }
    }

    // Send email notification (unless overridden) - use parameter directly
    if (!overrideEmailParam) {
      if (job!.customer_email) {
        try {
          const emailResponse = await fetch('/api/email/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jobId: job!.id,
              type: 'STATUS_UPDATE',
              sendPriceInSms,
            }),
          })
          await emailResponse.json()
        } catch (error) {
          console.error('Failed to send email:', error)
        }
      }
    }

    await loadJobData()
    actionLoadingRef.current = false
    setActionLoading(false)
    setNewStatus(null)
  }

  const markDepositReceived = async () => {
    if (!job) return
    setActionLoading(true)

    const depositAmount = 20.00
    const now = new Date().toISOString()

    await supabase
      .from('jobs')
      .update({
        deposit_received: true,
        deposit_received_at: now,
        deposit_amount: depositAmount,
        status: 'PARTS_ORDERED',
        status_changed_at: now,
        parts_ordered_at: now,
      } as any)
      .eq('id', job!.id)

    await supabase.from('job_events').insert({
      job_id: job!.id,
      type: 'DEPOSIT_PAID',
      message: `Deposit of £${depositAmount.toFixed(2)} received (marked by staff)`,
      metadata: { amount: depositAmount, source: 'staff_manual' },
    } as any)

    await loadJobData()
    setActionLoading(false)
  }

  const [depositSending, setDepositSending] = useState(false)
  const sendDepositRequest = async () => {
    if (!job) return
    setDepositSending(true)

    try {
      const response = await fetch(`/api/jobs/${job!.id}/request-deposit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deposit_amount: 20.00 }),
      })
      const data = await response.json()

      if (data.success) {
        await supabase.from('job_events').insert({
          job_id: job!.id,
          type: 'SYSTEM',
          message: 'Deposit request SMS sent to customer',
        } as any)
        await loadJobData()
      }
    } catch (error) {
      console.error('Failed to send deposit request:', error)
    }

    setDepositSending(false)
  }

  const [fundApplying, setFundApplying] = useState(false)
  const [fundApplyMsg, setFundApplyMsg] = useState('')
  const applyRepairFund = async () => {
    if (!job) return
    setFundApplying(true)
    setFundApplyMsg('')
    try {
      const response = await fetch('/api/jobs/apply-fund', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ job_id: job.id }),
      })
      const data = await response.json()
      if (data.ok) {
        setFundApplyMsg(`Applied £${(data.applied_pence / 100).toFixed(2)} from the repair fund.`)
        await loadJobData()
      } else {
        setFundApplyMsg(data.error || 'No usable fund found.')
      }
    } catch (error) {
      console.error('Failed to apply repair fund:', error)
      setFundApplyMsg('Could not apply fund.')
    }
    setFundApplying(false)
  }

  const jobPhone = job?.customer_phone
  const landline = isUkLandline(jobPhone)
  const landlineConsentRecorded = landline && !!jobPhone && events.some(event => event.type === 'SYSTEM' && event.message === landlineConsentMessage(jobPhone))
  const [aiCalling, setAiCalling] = useState(false)
  const [aiCallFeedback, setAiCallFeedback] = useState<string | null>(null)
  const [scheduledCalls, setScheduledCalls] = useState<{ id: string; call_at: string; body: any }[]>([])
  const [aiCallWhen, setAiCallWhen] = useState('in_1h')
  const buildAiCallPayload = (
    purpose: 'personalised_quote' | 'diagnostic_results' | 'collection_chase' | 'quote_followup',
    overridePrice?: number | null,
  ) => {
    // quoted_price 0 means "not set" — fall back to the real total so the
    // call still states the amount due.
    const priceVal = overridePrice ?? (job!.quoted_price || job!.price_total) ?? null
    const priceText = priceVal && priceVal > 0 ? `£${Number(priceVal).toFixed(2).replace(/\.00$/, '')}` : undefined
    const diagSummary = [job!.diagnosis_notes, job!.diagnostic_report].filter(Boolean).join(' — ') || undefined
    return {
      to: job!.customer_phone,
      purpose,
      customerName: job!.customer_name,
      device: `${job!.device_make || ''} ${job!.device_model || ''}`.trim() || 'your device',
      repair: job!.issue || 'repair',
      priceText,
      diagnosticSummary: diagSummary,
      notes: job!.customer_notes || undefined,
      jobId: job!.id,
      jobRef: job!.job_ref,
      // Staff-triggered calls are deliberate — allow them outside shop hours
      // (e.g. a morning call to a landline before the shop opens).
      allowOutsideHours: true,
    }
  }
  const loadScheduledCalls = async () => {
    if (!job?.id) return
    try {
      const res = await fetch(`/api/jobs/${job.id}/schedule-ai-call`)
      const d = await res.json()
      if (res.ok) setScheduledCalls(d.calls || [])
    } catch { /* non-fatal */ }
  }
  const scheduleAiCall = async (
    purpose: 'personalised_quote' | 'diagnostic_results' | 'collection_chase' | 'quote_followup',
  ) => {
    if (!job) return
    setAiCalling(true)
    setAiCallFeedback(null)
    try {
      const res = await fetch(`/api/jobs/${job.id}/schedule-ai-call`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ when: aiCallWhen, call: buildAiCallPayload(purpose) }),
      })
      const d = await res.json()
      if (res.ok && d.ok) {
        setAiCallFeedback(
          `Call scheduled for ${new Date(d.call.call_at).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`,
        )
        await loadScheduledCalls()
      } else {
        setAiCallFeedback(d.error || 'Could not schedule the call.')
      }
    } catch {
      setAiCallFeedback('Could not schedule the call.')
    }
    setAiCalling(false)
  }
  const cancelScheduledCall = async (id: string) => {
    if (!job) return
    await fetch(`/api/jobs/${job.id}/schedule-ai-call`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    })
    await loadScheduledCalls()
  }
  const triggerAiOutboundCall = async (
    purpose: 'personalised_quote' | 'diagnostic_results' | 'collection_chase' | 'quote_followup',
    overridePrice?: number | null
  ) => {
    if (!job || !job.customer_phone) {
      alert('No customer phone number on this job.')
      return
    }
    if (landline && (!landlineConsentRecorded || !isLandlineCallPurpose(purpose))) {
      setAiCallFeedback('Home phone calls require consent and are limited to diagnostics or collection.')
      return
    }
    setAiCalling(true)
    setAiCallFeedback(null)
    try {
      const res = await fetch('/api/ai-desk/outbound-call', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildAiCallPayload(purpose, overridePrice)),
      })
      const data = await res.json()
      if (res.ok && data.ok) {
        const name = job.customer_name || 'the customer'
        setAiCallFeedback(`Alex is calling ${name} now...`)
        if (data.callSid) {
          pollAiCallStatus(data.callSid, (d) => {
            const label = describeAiCallStatus(d, name)
            if (label) setAiCallFeedback(label)
          })
        }
      } else {
        setAiCallFeedback(data.error || 'Could not start AI call.')
      }
    } catch {
      setAiCallFeedback('Could not reach AI Desk.')
    }
    setAiCalling(false)
  }

  const handleSendAftercare = async () => {
    if (!job) return
    setAftercareSending(true)
    try {
      const response = await fetch('/api/jobs/send-aftercare-sms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: job!.id }),
      })
      const data = await response.json()

      if (data.success) {
        await supabase.from('job_events').insert({
          job_id: job!.id,
          type: 'SYSTEM',
          message: 'Aftercare SMS sent manually from job page',
        } as any)
        await loadJobData()
      } else if (data.alreadySent) {
        alert('Aftercare SMS was already sent for this job.')
      } else if (data.skipped) {
        alert(`Aftercare skipped: ${data.message}`)
      } else {
        alert(`Failed to send aftercare: ${data.error || data.message || 'Unknown error'}`)
      }
    } catch (error) {
      console.error('Failed to send aftercare SMS:', error)
      alert('Failed to send aftercare SMS')
    }
    setAftercareSending(false)
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    )
  }

  if (!job) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <p className="text-gray-500">Job not found</p>
      </div>
    )
  }

  const handleCustomerArrivedConfirm = () => {
    setShowCustomerArrivedPrompt(false)
    handleWorkflowStatusChange('COLLECTED')
  }

  // Amount actually received so far (Stripe rows + a staff-marked deposit)
  // and what's still owed — drives the part-payment displays.
  const payState = jobPaymentState(job, payments.filter(p => p.status === 'paid'))
  const livePostalPayment = isPostalRepair(job) ? postalPayment : null
  const paidSoFar = (livePostalPayment?.paid ?? payState.paid) / 100
  const balanceDue = (livePostalPayment ? Math.max(0,livePostalPayment.total-livePostalPayment.paid) : payState.balance) / 100
  const displayPaidInFull = livePostalPayment ? livePostalPayment.total > 0 && balanceDue === 0 : job.payment_received || (paidSoFar > 0 && balanceDue === 0)
  const displayPaymentTotal = livePostalPayment ? livePostalPayment.total / 100 : Number(job.price_total || 0)

  return (
    <div className="min-h-screen bg-gradient-to-b from-primary/5 to-white dark:from-gray-900 dark:to-gray-800">
      <header className="bg-white dark:bg-gray-800 shadow-sm sticky top-0 z-10">
        <div className="px-4 py-4">
          <div className="flex items-center gap-2 mb-3">
            <Link href="/app/jobs" className="inline-flex items-center justify-center w-10 h-10 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors" title="Home">
              <Home className="h-5 w-5 text-primary" />
            </Link>
            <Link href="/app/jobs/create" className="inline-flex items-center justify-center w-10 h-10 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors" title="Create New Job">
              <Plus className="h-5 w-5 text-primary" />
            </Link>
          </div>
        </div>
      </header>

      <main className="p-4 space-y-3 max-w-2xl mx-auto">
        {/* Customer Arrived Prompt - inline banner */}
        {showCustomerArrivedPrompt && job && !isPostalRepair(job) && (
          <CustomerArrivedPrompt
            jobRef={job!.job_ref}
            onConfirm={handleCustomerArrivedConfirm}
            onDismiss={() => setShowCustomerArrivedPrompt(false)}
          />
        )}

        <Link href={`/app/invoices?jobId=${job!.id}`} className="block rounded-xl border border-primary/30 p-4 font-bold text-primary bg-white dark:bg-gray-800">Invoice · preview, download or email</Link>
        {/* Device Info Card */}
        <div className="bg-gradient-to-br from-gray-50 to-white dark:from-gray-800 dark:to-gray-900 rounded-2xl shadow-lg p-5 border-2 border-gray-100 dark:border-gray-700">
          <div className="flex items-start gap-4 mb-3">
            <div className="flex-shrink-0 w-14 h-14 bg-primary/10 rounded-xl flex items-center justify-center">
              {getDeviceIcon(job!.device_make || '', job!.device_model || '')}
            </div>
            <div className="flex-1 min-w-0">
              <h1 className="text-lg font-black text-gray-900 dark:text-white leading-tight">{job!.device_make} {job!.device_model}</h1>
              {job!.device_colour && <p className="text-sm font-semibold text-gray-500 dark:text-gray-400 mt-0.5">Colour: {job!.device_colour}</p>}
              <p className="text-sm text-gray-600 dark:text-gray-400 mt-0.5">{job!.issue}</p>
              <p className="text-sm font-semibold text-gray-700 dark:text-gray-300 mt-1">{job!.customer_name}</p>
            </div>
            {job.is_warranty ? (
              <div className="text-right flex-shrink-0">
                <div className="flex items-center gap-1.5 bg-green-100 dark:bg-green-900/30 px-3 py-1.5 rounded-lg">
                  <Shield className="h-5 w-5 text-green-600 dark:text-green-400" />
                  <span className="text-sm font-black text-green-700 dark:text-green-300 uppercase">Warranty</span>
                </div>
                <p className="text-xs text-green-600 font-bold mt-1">No charge</p>
              </div>
            ) : (
              <button
                onClick={() => setShowPriceModal(true)}
                className="text-right flex-shrink-0 active:scale-95 transition-transform"
              >
                <p className="text-2xl font-black text-primary">£{displayPaymentTotal.toFixed(2)}</p>
                {displayPaidInFull && (
                  <p className="text-xs text-green-600 font-bold">Paid in full</p>
                )}
                {!displayPaidInFull && paidSoFar > 0 && balanceDue > 0 && (
                  <p className="text-xs text-green-600 font-bold">
                    £{paidSoFar.toFixed(2)} paid · £{balanceDue.toFixed(2)} due
                  </p>
                )}
                {!displayPaidInFull && paidSoFar === 0 && job!.deposit_required && !job!.deposit_received && (
                  <p className="text-xs text-yellow-600 font-bold">Deposit needed</p>
                )}
                {!displayPaidInFull && paidSoFar === 0 && job!.price_total > 0 && (
                  <p className="text-xs text-orange-600 font-bold">Payment due</p>
                )}
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 mt-3 pt-3 border-t border-gray-100 dark:border-gray-700">
            <span className={`inline-block px-3 py-1 rounded-lg font-bold text-sm ${JOB_STATUS_COLORS[job!.status]}`}>
              {jobStatusLabel(job!.status, job!.source, true)}
            </span>
            {job.repair_outcome && (
              <span className={`text-xs px-2.5 py-1 rounded-lg font-bold ${
                job.repair_outcome === 'repaired' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'
              }`}>
                {job.repair_outcome === 'repaired' ? 'Fixed' : 'Not Fixed'}
              </span>
            )}
            <div className="flex items-center gap-2 flex-wrap">
              {job.device_in_shop && (
                <span className="text-xs px-2.5 py-1 bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300 rounded-lg font-bold flex items-center gap-1">
                  <CheckCircle className="h-3.5 w-3.5" />
                  In Shop
                </span>
              )}
              {job.onboarding_completed && (
                <span className="text-xs px-2.5 py-1 bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 rounded-lg font-bold flex items-center gap-1" title="Onboarding completed">
                  <CheckCircle className="h-3.5 w-3.5" />
                  Onboarded
                </span>
              )}
              {job.terms_accepted && (
                <span className="text-xs px-2.5 py-1 bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300 rounded-lg font-bold flex items-center gap-1" title="Terms accepted">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Terms
                </span>
              )}
              {job.diagnostic_report && (
                <button
                  onClick={() => setActivePanel('diagnostic')}
                  className="text-xs px-2.5 py-1 bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 rounded-lg font-bold flex items-center gap-1 hover:bg-purple-200 dark:hover:bg-purple-900/60 transition-colors"
                >
                  <FileText className="h-3.5 w-3.5" />
                  Diagnostic
                </button>
              )}
              {job.is_warranty && (
                <span className="text-xs px-2.5 py-1 bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300 rounded-lg font-bold flex items-center gap-1">
                  <Shield className="h-3.5 w-3.5" />
                  Warranty
                </span>
              )}
              {job.message_preference === 'whatsapp' && (
                <span className="text-xs px-2.5 py-1 bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 rounded-lg font-bold flex items-center gap-1" title="Customer prefers WhatsApp">
                  <MessageCircle className="h-3.5 w-3.5" />
                  WhatsApp
                </span>
              )}
            </div>
          </div>
        </div>

        {!job.device_in_shop && ['AWAITING_DEVICE','QUOTE_APPROVED','AWAITING_DEPOSIT','PARTS_ARRIVED'].includes(job.status) && (
          <div className="card space-y-2">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="font-bold text-sm">{job.booking_keep_open_at ? 'Booking protected' : 'Booking reminders'}</p>
                <p className="text-xs text-gray-600 dark:text-gray-300">
                  {job.booking_keep_open_at
                    ? job.booking_keep_open_reason || 'Automatic reminders and cancellation paused.'
                    : 'Keep this booking open if the customer is coming later.'}
                </p>
              </div>
              <button type="button" disabled={bookingHoldBusy} onClick={() => changeBookingHold(!job.booking_keep_open_at)}
                className={`shrink-0 rounded-lg px-3 py-2 text-sm font-bold border disabled:opacity-50 ${job.booking_keep_open_at ? 'border-gray-300 dark:border-gray-600' : 'bg-green-600 text-white border-green-600'}`}>
                {bookingHoldBusy ? 'Saving…' : job.booking_keep_open_at ? 'Remove hold' : 'Keep booking open'}
              </button>
            </div>
            {job.booking_keep_open_at && <p className="text-xs text-green-700 dark:text-green-300">No more automatic drop-off reminders or booking cancellation while protected.</p>}
            {bookingHoldError && <p className="text-xs text-red-600">{bookingHoldError}</p>}
          </div>
        )}

        {/* Payments ledger — amount, what happened, when. Tap for detail. */}
        {payments.length > 0 && (
          <div className="card space-y-2">
            <p className="text-sm font-black text-gray-700 dark:text-gray-300 uppercase tracking-wide">Payments</p>
            {payments.map((p) => {
              const d = paymentDisplay(p)
              const when = p.paid_at || p.created_at
              return (
                <button
                  key={p.id}
                  onClick={() => setPaymentDetail(p)}
                  className="w-full flex items-center gap-3 border-t border-gray-100 dark:border-gray-700 pt-2 first:border-0 first:pt-0 text-left transition-transform active:scale-[0.99]"
                >
                  <span className={`shrink-0 h-2 w-2 rounded-full ${d.dotStyle}`} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-bold text-gray-900 dark:text-white truncate">
                      £{(p.amount_pence / 100).toFixed(2)} · {d.line}
                    </p>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                      {when ? new Date(when).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}
                    </p>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-gray-400" />
                </button>
              )
            })}
          </div>
        )}

        {isPostalRepair(job) && (
          <PostalWorkshopActions
            key={job.id}
            jobId={job.id}
            refreshKey={activePanel}
            status={job.status}
            actionLoading={actionLoading}
            onStatus={status => void handleWorkflowStatusChange(status)}
            onUnrepaired={() => void handleWorkflowStatusChange('READY_TO_COLLECT', 'unrepaired')}
            onNotes={() => setActivePanel('notes')}
            onEmail={() => setShowSmsComposer(true)}
            onReturn={() => setActivePanel('postal')}
            onTracking={() => setShowTrackingLinkModal(true)}
          />
        )}

        {/* Mini Action Buttons Row 1 - info panels (square) */}
        <div className="grid grid-cols-5 gap-2">
          <button
            onClick={() => setActivePanel('device')}
            className="aspect-square flex flex-col items-center justify-center gap-1 bg-white dark:bg-gray-800 border-2 border-gray-200 dark:border-gray-700 rounded-xl hover:border-primary transition-colors active:scale-95"
          >
            <Smartphone className="h-5 w-5 text-primary" />
            <span className="text-[10px] font-medium text-gray-700 dark:text-gray-300">Device</span>
          </button>
          <button
            onClick={() => setActivePanel('customer')}
            className="aspect-square flex flex-col items-center justify-center gap-1 bg-white dark:bg-gray-800 border-2 border-gray-200 dark:border-gray-700 rounded-xl hover:border-primary transition-colors active:scale-95"
          >
            <User className="h-5 w-5 text-primary" />
            <span className="text-[10px] font-medium text-gray-700 dark:text-gray-300">Customer</span>
          </button>
          <button
            onClick={() => setActivePanel('diagnostic')}
            className="aspect-square flex flex-col items-center justify-center gap-1 bg-white dark:bg-gray-800 border-2 border-gray-200 dark:border-gray-700 rounded-xl hover:border-primary transition-colors active:scale-95"
          >
            <FileText className="h-5 w-5 text-primary" />
            <span className="text-[10px] font-medium text-gray-700 dark:text-gray-300">Diagnostic</span>
          </button>
          <button
            onClick={() => setActivePanel('history')}
            className="aspect-square flex flex-col items-center justify-center gap-1 bg-white dark:bg-gray-800 border-2 border-gray-200 dark:border-gray-700 rounded-xl hover:border-primary transition-colors active:scale-95"
          >
            <Clock className="h-5 w-5 text-primary" />
            <span className="text-[10px] font-medium text-gray-700 dark:text-gray-300">History</span>
          </button>
          {job.device_password && !job.password_not_applicable ? (
            <button
              onClick={async () => {
                if (job.device_password?.startsWith('ENCRYPTED:') && !decryptedPassword) {
                  try {
                    const res = await fetch('/api/password/decrypt', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ jobId: job!.id }),
                    })
                    const data = await res.json()
                    if (data.password) setDecryptedPassword(data.password)
                    else if (data.notApplicable) setDecryptedPassword('N/A')
                  } catch (e) { console.error('Decrypt failed:', e) }
                }
                setShowPassword(!showPassword)
              }}
              onContextMenu={(e) => { e.preventDefault(); setShowBigPassword(true) }}
              onTouchStart={(e) => {
                const timer = setTimeout(() => setShowBigPassword(true), 500)
                ;(e.currentTarget as HTMLElement).dataset.longPressTimer = String(timer)
              }}
              onTouchEnd={(e) => {
                const timer = (e.currentTarget as HTMLElement).dataset.longPressTimer
                if (timer) clearTimeout(Number(timer))
              }}
              onTouchMove={(e) => {
                const timer = (e.currentTarget as HTMLElement).dataset.longPressTimer
                if (timer) clearTimeout(Number(timer))
              }}
              className="aspect-square flex flex-col items-center justify-center gap-1 bg-blue-50 dark:bg-blue-900/30 border-2 border-blue-200 dark:border-blue-700 rounded-xl hover:border-blue-400 transition-colors active:scale-95 select-none"
            >
              <Lock className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              <span className="text-[10px] font-medium text-blue-700 dark:text-blue-300 truncate max-w-full px-1">{showPassword ? (decryptedPassword || (job.device_password?.startsWith('ENCRYPTED:') ? 'Loading...' : job.device_password)) : 'Password'}</span>
            </button>
          ) : !job.password_not_applicable && !['COLLECTED', 'COMPLETED', 'CANCELLED'].includes(job.status) ? (
            <button type="button" onClick={() => setActivePanel('device')} className="aspect-square flex flex-col items-center justify-center gap-1 bg-amber-50 dark:bg-amber-900/20 border-2 border-amber-200 dark:border-amber-700 rounded-xl active:scale-95" aria-label="Request passcode">
              <Lock className="h-5 w-5 text-amber-600 dark:text-amber-400" />
              <span className="text-[10px] font-medium text-amber-800 dark:text-amber-300 text-center leading-tight">Request passcode</span>
            </button>
          ) : (
            <div className="aspect-square flex flex-col items-center justify-center gap-1 bg-gray-50 dark:bg-gray-800/50 border-2 border-gray-100 dark:border-gray-700/50 rounded-xl opacity-50">
              <Lock className="h-5 w-5 text-gray-400" />
              <span className="text-[10px] font-medium text-gray-400">N/A</span>
            </div>
          )}
        </div>

        {/* Mini Action Buttons Row 2 - quick actions (square) */}
        <div className="grid grid-cols-5 gap-2">
          <button
            onClick={() => setShowSmsComposer(true)}
            className="aspect-square flex flex-col items-center justify-center gap-1 bg-primary text-white font-bold rounded-xl hover:bg-primary-dark transition-colors active:scale-95"
          >
            <Send className="h-5 w-5" />
            <span className="text-[10px]">{isPostalRepair(job) ? 'Email' : 'Message'}</span>
          </button>
          {job.is_warranty ? (
            <div className="aspect-square flex flex-col items-center justify-center gap-1 bg-green-50 dark:bg-green-900/20 border-2 border-green-200 dark:border-green-800 rounded-xl">
              <Shield className="h-5 w-5 text-green-600 dark:text-green-400" />
              <span className="text-[10px] text-green-700 dark:text-green-300 font-bold">Warranty</span>
            </div>
          ) : (
            <button
              onClick={() => setShowPriceModal(true)}
              className="aspect-square flex flex-col items-center justify-center gap-1 bg-white dark:bg-gray-800 border-2 border-gray-200 dark:border-gray-700 text-gray-900 dark:text-white font-bold rounded-xl hover:border-primary transition-colors active:scale-95"
            >
              <PoundSterling className="h-5 w-5 text-primary" />
              <span className="text-[10px] text-gray-700 dark:text-gray-300">Price</span>
            </button>
          )}
          <button
            onClick={() => setActivePanel('notes')}
            className="aspect-square flex flex-col items-center justify-center gap-1 bg-white dark:bg-gray-800 border-2 border-gray-200 dark:border-gray-700 text-gray-900 dark:text-white font-bold rounded-xl hover:border-primary transition-colors active:scale-95"
          >
            <StickyNote className="h-5 w-5 text-primary" />
            <span className="text-[10px] text-gray-700 dark:text-gray-300">Technician</span>
          </button>
          <button
            onClick={() => setShowTrackingLinkModal(true)}
            className="aspect-square flex flex-col items-center justify-center gap-1 bg-white dark:bg-gray-800 border-2 border-gray-200 dark:border-gray-700 text-gray-900 dark:text-white font-bold rounded-xl hover:border-primary transition-colors active:scale-95"
          >
            <Link2 className="h-5 w-5 text-primary" />
            <span className="text-[10px] text-gray-700 dark:text-gray-300">Tracking</span>
          </button>
          <button
            onClick={() => setShowReviewPlatforms(true)}
            onContextMenu={(e) => { e.preventDefault(); setShowReviewReason(true) }}
            className={`aspect-square flex flex-col items-center justify-center gap-1 border-2 font-bold rounded-xl transition-colors active:scale-95 ${
              job!.skip_review_request
                ? 'bg-red-50 dark:bg-red-900/30 border-red-200 dark:border-red-700 text-red-700 dark:text-red-300'
                : 'bg-green-50 dark:bg-green-900/30 border-green-200 dark:border-green-700 text-green-700 dark:text-green-300'
            }`}
            title="Tap for review platforms · Long-press for customer settings. Turning reviews off keeps aftercare guidance on."
          >
            <Star className="h-5 w-5" />
            <span className="text-[10px]">Reviews</span>
          </button>
        </div>

        {/* Mini Action Buttons Row 3 - contextual (parts tracking, stock) */}
        {(isPostalRepair(job) || (job!.status === 'PARTS_ORDERED' || job!.status === 'PARTS_ARRIVED' || (job!.status !== 'COLLECTED' && job!.status !== 'CANCELLED'))) && (
        <div className="grid grid-cols-5 gap-2">
          {(job!.status === 'PARTS_ORDERED' || job!.status === 'PARTS_ARRIVED' || (job!.status !== 'COLLECTED' && job!.status !== 'CANCELLED')) && <button
            onClick={openStockPicker}
            className="aspect-square flex flex-col items-center justify-center gap-1 bg-white dark:bg-gray-800 border-2 border-gray-200 dark:border-gray-700 text-gray-900 dark:text-white font-bold rounded-xl hover:border-primary transition-colors active:scale-95"
            title="Take a part off stock for this job"
          >
            <Package className="h-5 w-5 text-primary" />
            <span className="text-[10px] text-gray-700 dark:text-gray-300">Part</span>
          </button>}
          {isPostalRepair(job) && <button type="button" onClick={() => setActivePanel('postal')} className="aspect-square flex flex-col items-center justify-center gap-1 bg-white dark:bg-gray-800 border-2 border-gray-200 dark:border-gray-700 rounded-xl hover:border-primary transition-colors active:scale-95">
            <Truck className="h-5 w-5 text-primary" />
            <span className="text-[10px] font-medium text-gray-700 dark:text-gray-300">Postal booking</span>
          </button>}
          {(job!.status === 'PARTS_ORDERED' || job!.status === 'PARTS_ARRIVED') && (
            <>
              <button
                onClick={() => setShowPartsTrackingForm(!showPartsTrackingForm)}
                className={`aspect-square flex flex-col items-center justify-center gap-1 border-2 font-bold rounded-xl transition-colors active:scale-95 ${
                  showPartsTrackingForm
                    ? 'bg-purple-600 text-white border-purple-700'
                    : job!.parts_tracking_number
                    ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-200 dark:border-blue-700 text-blue-700 dark:text-blue-300'
                    : 'bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300'
                }`}
                title={job!.parts_tracking_number ? `Tracking: ${job!.parts_tracking_number}` : 'Add parts tracking'}
              >
                <Truck className="h-5 w-5" />
                <span className="text-[10px]">{job!.parts_tracking_number ? 'Parcel' : 'Parts'}</span>
              </button>
              {job!.parts_tracking_number && (
                <a
                  href={getCarrierTrackingUrl(partsCarrier === 'auto' ? (getCarrierFromJob() || 'auto') : partsCarrier, job!.parts_tracking_number)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="aspect-square flex flex-col items-center justify-center gap-1 bg-blue-600 text-white font-bold rounded-xl hover:bg-blue-700 transition-colors active:scale-95"
                  title="Open carrier tracking page"
                >
                  <ExternalLink className="h-5 w-5" />
                  <span className="text-[10px]">Track</span>
                </a>
              )}
            </>
          )}
        </div>
        )}

        {/* Aftercare Button Row - shown for COLLECTED/COMPLETED jobs */}
        {(job!.status === 'COLLECTED' || job!.status === 'COMPLETED') && (
        <div className="grid grid-cols-5 gap-2">
          <button
            onClick={handleSendAftercare}
            disabled={aftercareSending || !!job.aftercare_sms_sent_at}
            className={`aspect-square flex flex-col items-center justify-center gap-1 border-2 font-bold rounded-xl transition-colors active:scale-95 ${
              job.aftercare_sms_sent_at
                ? 'bg-green-50 dark:bg-green-900/30 border-green-200 dark:border-green-700 text-green-700 dark:text-green-300'
                : 'bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 text-gray-900 dark:text-white hover:border-primary'
            } disabled:opacity-60`}
            title={job.aftercare_sms_sent_at ? `Aftercare sent ${new Date(job.aftercare_sms_sent_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : 'Send repair help and warranty guidance (no review request)'}
          >
            {aftercareSending ? (
              <RefreshCw className="h-5 w-5 animate-spin" />
            ) : (
              <MessageCircle className="h-5 w-5" />
            )}
            <span className="text-[10px]">{job.aftercare_sms_sent_at ? 'Sent' : 'Aftercare'}</span>
          </button>
        </div>
        )}

        {/* Parts Tracking Slide-up Panel */}
        {showPartsTrackingForm && (job!.status === 'PARTS_ORDERED' || job!.status === 'PARTS_ARRIVED') && (
          <div className="bg-purple-50 dark:bg-purple-900/20 border-2 border-purple-200 dark:border-purple-800 rounded-xl p-4 space-y-3">
            <div className="space-y-2">
              <select
                value={partsCarrier}
                onChange={(e) => setPartsCarrier(e.target.value as 'auto' | 'royalmail' | 'dpd' | 'evri')}
                className="w-full px-3 py-2 text-sm border-2 border-purple-200 dark:border-purple-700 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
              >
                <option value="auto">Auto-detect carrier</option>
                <option value="royalmail">Royal Mail</option>
                <option value="dpd">DPD</option>
                <option value="evri">Evri</option>
              </select>
              <input
                type="text"
                placeholder="Tracking number"
                value={partsTrackingNumber}
                onChange={(e) => setPartsTrackingNumber(e.target.value)}
                className="w-full px-3 py-2 text-sm border-2 border-purple-200 dark:border-purple-700 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
              />
              <button
                onClick={handleSavePartsInfo}
                disabled={savingPartsInfo}
                className="w-full bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white font-bold py-2 px-4 rounded-lg text-sm transition-all flex items-center justify-center gap-2"
              >
                {savingPartsInfo ? (
                  <><RefreshCw className="h-4 w-4 animate-spin" /> Saving...</>
                ) : (
                  <><Package className="h-4 w-4" /> Save</>
                )}
              </button>
            </div>
          </div>
        )}

        {/* Onboarding Gate - shows if customer hasn't completed onboarding */}
        {!isPostalRepair(job) && jobNeedsIntake(job) && (
          <div className="card bg-yellow-50 border-2 border-yellow-300">
            <OnboardingGate 
              termsAccepted={job.terms_accepted}
              deviceMake={job!.device_make}
              deviceModel={job!.device_model}
              issue={job!.issue}
              hasPasscode={Boolean(job.device_password)}
              passwordNotApplicable={job.password_not_applicable}
            />
            <Link
              href={`/walk-in/complete/${job!.tracking_token}`}
              className="block w-full mt-4 bg-primary hover:bg-primary-dark text-white font-bold py-3 px-6 rounded-xl transition-all text-center"
            >
              Open Completion Form In-Shop
            </Link>
          </div>
        )}

        {/* Delay/Cancellation Reasons */}
        {(job.delay_reason || job.cancellation_reason) && (
          <div className="card bg-red-50 dark:bg-red-900/20 border-2 border-red-200 dark:border-red-800">
            <h2 className="text-lg font-bold text-red-900 dark:text-red-300 mb-4 flex items-center gap-2">
              <AlertCircle className="h-5 w-5" />
              {job.delay_reason ? 'Delay Information' : 'Cancellation Information'}
            </h2>
            {job.delay_reason && (
              <div className="space-y-2">
                <div>
                  <p className="text-xs text-red-700 dark:text-red-400 mb-1 font-semibold">Delay Reason</p>
                  <p className="text-sm text-red-900 dark:text-red-200 font-bold">{job.delay_reason.replace(/_/g, ' ')}</p>
                </div>
                {job.delay_notes && (
                  <div>
                    <p className="text-xs text-red-700 dark:text-red-400 mb-1 font-semibold">Additional Notes</p>
                    <p className="text-sm text-red-900 dark:text-red-200 bg-red-100 dark:bg-red-900/30 p-3 rounded-lg">{job.delay_notes}</p>
                  </div>
                )}
              </div>
            )}
            {job.cancellation_reason && (
              <div className="space-y-2">
                <div>
                  <p className="text-xs text-red-700 dark:text-red-400 mb-1 font-semibold">Cancellation Reason</p>
                  <p className="text-sm text-red-900 dark:text-red-200 font-bold">{job.cancellation_reason.replace(/_/g, ' ')}</p>
                </div>
                {job.cancellation_notes && (
                  <div>
                    <p className="text-xs text-red-700 dark:text-red-400 mb-1 font-semibold">Additional Notes</p>
                    <p className="text-sm text-red-900 dark:text-red-200 bg-red-100 dark:bg-red-900/30 p-3 rounded-lg">{job.cancellation_notes}</p>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {!isPostalRepair(job) && !job.payment_received && job!.deposit_required && !job!.deposit_received && !job.is_warranty && (
          <div className="card bg-yellow-50 border-2 border-yellow-300">
            <div className="flex items-start space-x-3 mb-4">
              <AlertCircle className="h-6 w-6 text-yellow-600 flex-shrink-0 mt-1" />
              <div className="flex-1">
                <p className="font-bold text-yellow-900 text-lg mb-1">
                  £20 Deposit Required
                </p>
                <p className="text-yellow-800 text-sm mb-3">
                  Special-order parts need a £20 deposit. The deposit request SMS was sent automatically when the job was created.
                </p>
                {job!.price_total > 0 && (
                  <p className="text-xs text-yellow-700 mt-1">
                    Repair total: £{job!.price_total.toFixed(2)} · Balance after deposit: £{(job!.price_total - 20).toFixed(2)}
                  </p>
                )}
              </div>
            </div>
            <div className="space-y-3">
              <button
                onClick={markDepositReceived}
                disabled={actionLoading || depositSending}
                className="w-full bg-yellow-600 hover:bg-yellow-700 text-white font-black py-6 px-6 rounded-2xl text-xl disabled:opacity-50 transition-all shadow-lg active:scale-95 flex items-center justify-center space-x-3"
              >
                {actionLoading ? (
                  <span>Processing...</span>
                ) : (
                  <>
                    <CheckCircle className="h-8 w-8" />
                    <span>Mark £20 Deposit Received</span>
                  </>
                )}
              </button>
              <button
                onClick={sendDepositRequest}
                disabled={depositSending || actionLoading}
                className="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-3 px-6 rounded-2xl text-sm disabled:opacity-50 transition-all shadow-lg active:scale-95 flex items-center justify-center space-x-2"
              >
                {depositSending ? (
                  <><RefreshCw className="h-5 w-5 animate-spin" /><span>Sending...</span></>
                ) : (
                  <><Send className="h-5 w-5" /><span>Resend Deposit Request SMS</span></>
                )}
              </button>
            </div>
          </div>
        )}

        {(displayPaidInFull || paidSoFar > 0) && !job.is_warranty && (
          <div className="card bg-green-50 border-2 border-green-300">
            <div className="flex items-start space-x-3">
              <CheckCircle className="h-6 w-6 text-green-600 flex-shrink-0 mt-1" />
              <div className="flex-1">
                <p className="font-bold text-green-900 text-lg mb-1">
                  {displayPaidInFull ? 'Paid in full' : 'Part paid'}
                </p>
                <p className="text-green-800 text-sm">
                  {displayPaidInFull
                    ? `Repair total paid: £${displayPaymentTotal.toFixed(2)}`
                    : `£${paidSoFar.toFixed(2)} paid so far`}
                </p>
                {job!.price_total > 0 && (
                  <p className="text-green-700 text-sm font-semibold mt-1">
                    Balance remaining: £{balanceDue.toFixed(2)}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Payment Status Toggle — moved to header under price button */}

        {!isPostalRepair(job) && !job.payment_received && (
          <div className="card bg-purple-50 border-2 border-purple-200">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="font-bold text-purple-900">Repair fund</p>
                <p className="text-sm text-purple-700">
                  If the customer has saved a repair fund, apply it toward this job.
                </p>
                {fundApplyMsg && (
                  <p className="text-sm font-semibold text-purple-900 mt-1">{fundApplyMsg}</p>
                )}
              </div>
              <button
                onClick={applyRepairFund}
                disabled={fundApplying || actionLoading}
                className="bg-purple-600 hover:bg-purple-700 text-white font-bold py-3 px-5 rounded-xl text-sm disabled:opacity-50 transition-all active:scale-95 flex-shrink-0"
              >
                {fundApplying ? 'Applying…' : 'Apply fund'}
              </button>
            </div>
          </div>
        )}

        <div className={isPostalRepair(job) ? "rounded-xl border border-gray-200 dark:border-gray-700 p-3" : "card"}>
          {!isPostalRepair(job) && <h2 className="text-xl font-black text-gray-900 mb-5">Update Status</h2>}
          {!isPostalRepair(job) && jobNeedsIntake(job) && (
            <div className="bg-yellow-50 border border-yellow-200 rounded-xl p-3 mb-4">
              <p className="text-sm text-yellow-800 font-semibold">
                ⚠️ Customer details or agreement are still outstanding. You can continue the job, but complete them as soon as practical.
              </p>
            </div>
          )}
          <div className="space-y-4">
            {!isPostalRepair(job) && <>
            {job!.status === 'QUOTE_REQUESTED' && (
              <div className="bg-blue-50 border-2 border-blue-200 rounded-xl p-4">
                {job.quoted_at && (
                  <div className="mb-4 bg-amber-50 border-2 border-amber-200 rounded-lg p-3 flex items-center gap-2">
                    <Clock className="h-5 w-5 text-amber-600 flex-shrink-0" />
                    <div>
                      <p className="font-bold text-amber-900 text-sm">Quote Sent — Waiting for Customer</p>
                      <p className="text-xs text-amber-700">
                        Sent {new Date(job.quoted_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                        {job!.quoted_price && ` · £${job!.quoted_price.toFixed(2)}`}
                      </p>
                    </div>
                  </div>
                )}
                <h3 className="font-bold text-blue-900 mb-3 flex items-center gap-2">
                  <DollarSign className="h-5 w-5" />
                  {job.quoted_at ? 'Update & Re-send Quote' : 'Add Quote Price'}
                </h3>
                <div className="space-y-3">
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 mb-1">
                      Quote Price (£)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      id="quotePrice"
                      defaultValue={job!.quoted_price || ''}
                      className="w-full px-4 py-2 border-2 border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                      placeholder="Enter price"
                    />
                  </div>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      id="requiresParts"
                      defaultChecked={job.requires_parts_order}
                      className="w-5 h-5 text-blue-600 rounded"
                    />
                    <span className="text-sm font-semibold text-gray-700">
                      Parts Required
                    </span>
                  </label>
                  <button
                    onClick={async () => {
                      const priceInput = document.getElementById('quotePrice') as HTMLInputElement
                      const partsCheckbox = document.getElementById('requiresParts') as HTMLInputElement
                      const price = parseFloat(priceInput.value)
                      
                      if (!price || price <= 0) {
                        alert('Please enter a valid quote price')
                        return
                      }
                      
                      setActionLoading(true)
                      try {
                        const response = await fetch(`/api/jobs/${params.id}/send-quote`, {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            quoted_price: price,
                            requires_parts_order: partsCheckbox.checked,
                          }),
                        })
                        
                        if (!response.ok) {
                          const data = await response.json()
                          throw new Error(data.error || 'Failed to send quote')
                        }
                        
                        loadJobData()
                      } catch (err: any) {
                        alert(err.message || 'Failed to send quote')
                      } finally {
                        setActionLoading(false)
                      }
                    }}
                    disabled={actionLoading}
                    className="w-full bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold py-3 px-4 rounded-lg transition-all flex items-center justify-center gap-2"
                  >
                    {actionLoading ? (
                      <RefreshCw className="h-5 w-5 animate-spin" />
                    ) : (
                      <MessageSquare className="h-5 w-5" />
                    )}
                    <span>Send Quote to Customer</span>
                  </button>
                  <button
                    onClick={() => {
                      const priceInput = document.getElementById('quotePrice') as HTMLInputElement
                      const price = parseFloat(priceInput?.value || '') || job!.quoted_price || null
                      void triggerAiOutboundCall('personalised_quote', price)
                    }}
                    disabled={actionLoading || aiCalling || landline}
                    className="w-full bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white font-bold py-3 px-4 rounded-lg transition-all flex items-center justify-center gap-2"
                  >
                    <Phone className="h-5 w-5" />
                    <span>{aiCalling ? 'Starting AI Call...' : 'Have Alex Call with Quote'}</span>
                  </button>
                  {aiCallFeedback && (
                    <p className="text-xs font-semibold text-center text-purple-700 dark:text-purple-300">{aiCallFeedback}</p>
                  )}
                </div>
              </div>
            )}

            {job!.status === 'QUOTE_APPROVED' && (
              <>
                {/* Highlighted banner - customer approved the quote */}
                <div className="bg-green-50 dark:bg-green-900/20 border-2 border-green-300 dark:border-green-700 rounded-xl p-4">
                  <div className="flex items-center gap-2 mb-2">
                    <CheckCircle className="h-6 w-6 text-green-600" />
                    <span className="font-black text-green-900 dark:text-green-200 text-lg">Quote Approved by Customer</span>
                  </div>
                  <p className="text-sm text-green-800 dark:text-green-300">
                    {job.quote_approved_at
                      ? `Approved ${new Date(job.quote_approved_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
                      : 'Customer has approved this quote.'}
                    {job!.quoted_price && ` — £${job!.quoted_price.toFixed(2)}`}
                  </p>
                </div>

                {/* Action buttons: decide what to tell the customer */}
                <p className="text-sm font-bold text-gray-700 dark:text-gray-300 text-center">Choose next step:</p>
                <button
                  onClick={async () => {
                    setActionLoading(true)
                    try {
                      const deviceName = `${job!.device_make || ''} ${job!.device_model || ''}`.trim() || 'your device'
                      const firstName = job!.customer_name?.split(' ')[0] || 'there'
                      const smsMessage = `Hi ${firstName}, we've got the parts for your ${deviceName} in stock! Pop it in any time at your convenience and we'll get it sorted.\n\nPlease check our live hours before setting off: ${shortHoursLink()}`
                      await fetch('/api/sms/send-custom', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ jobId: job!.id, message: smsMessage, sendEmail: true }),
                      })
                      await handleWorkflowStatusChange('RECEIVED')
                    } catch (err) {
                      console.error('Failed to send parts in stock message:', err)
                    }
                    setActionLoading(false)
                  }}
                  disabled={actionLoading}
                  className="w-full bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white font-bold py-4 px-6 rounded-xl transition-all flex items-center justify-center gap-2"
                >
                  <Package className="h-5 w-5" />
                  <span>Parts In Stock — Bring It In</span>
                </button>
                <button
                  onClick={async () => {
                    setActionLoading(true)
                    try {
                      const deviceName = `${job!.device_make || ''} ${job!.device_model || ''}`.trim() || 'your device'
                      const firstName = job!.customer_name?.split(' ')[0] || 'there'
                      const depositUrl = repairPaymentLink(job!)
                      const smsMessage = `Hi ${firstName}, thanks for approving the quote for your ${deviceName}! To get your parts order started, could you please arrange a £20 deposit? It comes off your total. You can also pay in full by card or Klarna where eligible.\n\nYou can choose here: ${depositUrl}\n\nOr pop in to the shop to pay. Please check our live hours before setting off: ${shortHoursLink()}`
                      await fetch('/api/sms/send-custom', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ jobId: job!.id, message: smsMessage, sendEmail: true }),
                      })
                      // Set deposit required and move to AWAITING_DEPOSIT
                      await supabase.from('jobs').update({
                        deposit_required: true,
                        deposit_amount: 20.00,
                        requires_parts_order: true,
                      }).eq('id', job!.id)
                      await handleWorkflowStatusChange('AWAITING_DEPOSIT')
                    } catch (err) {
                      console.error('Failed to send special order message:', err)
                    }
                    setActionLoading(false)
                  }}
                  disabled={actionLoading}
                  className="w-full bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white font-bold py-4 px-6 rounded-xl transition-all flex items-center justify-center gap-2"
                >
                  <Coins className="h-5 w-5" />
                  <span>Special Order Parts — £20 Deposit</span>
                </button>

                <button
                  onClick={() => handleWorkflowStatusChange('RECEIVED')}
                  disabled={actionLoading}
                  className="w-full bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 disabled:opacity-50 text-gray-900 dark:text-white font-bold py-3 px-4 rounded-xl transition-all flex items-center justify-center gap-2"
                >
                  <CheckCircle className="h-5 w-5" />
                  <span>Just Mark as Received</span>
                </button>
              </>
            )}
            
            {job!.status === 'RECEIVED' && (!job!.parts_required || isPostalRepair(job)) && (
              <>
                <button
                  onClick={() => handleWorkflowStatusChange('DIAGNOSTIC')}
                  disabled={actionLoading}
                  className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-black py-6 px-6 rounded-2xl text-xl disabled:opacity-50 transition-all shadow-lg active:scale-95 flex items-center justify-center space-x-3"
                >
                  <Stethoscope className="h-7 w-7" />
                  <span>Start Diagnostic</span>
                </button>
                <button
                  onClick={() => handleWorkflowStatusChange('IN_REPAIR')}
                  disabled={actionLoading}
                  className="w-full bg-primary hover:bg-primary-dark text-white font-black py-4 px-6 rounded-2xl text-lg disabled:opacity-50 transition-all shadow-lg active:scale-95 flex items-center justify-center space-x-3"
                >
                  <Wrench className="h-6 w-6" />
                  <span>Skip to Repair</span>
                </button>
              </>
            )}
            
            {job!.status === 'RECEIVED' && job!.parts_required && !isPostalRepair(job) && (
              <button
                onClick={() => handleWorkflowStatusChange('AWAITING_DEPOSIT')}
                disabled={actionLoading}
                className="w-full bg-primary hover:bg-primary-dark text-white font-black py-6 px-6 rounded-2xl text-xl disabled:opacity-50 transition-all shadow-lg active:scale-95 flex items-center justify-center space-x-3"
              >
                <Coins className="h-7 w-7" />
                <span>Request Deposit</span>
              </button>
            )}
            
            {job!.status === 'AWAITING_DEPOSIT' && job!.deposit_received && (
              <button
                onClick={() => handleWorkflowStatusChange('PARTS_ORDERED')}
                disabled={actionLoading}
                className="w-full bg-primary hover:bg-primary-dark text-white font-black py-6 px-6 rounded-2xl text-xl disabled:opacity-50 transition-all shadow-lg active:scale-95 flex items-center justify-center space-x-3"
              >
                <Package className="h-8 w-8" />
                <span>Mark Parts Ordered</span>
              </button>
            )}

            {job!.status === 'PARTS_ORDERED' && (
              <button
                onClick={() => handleWorkflowStatusChange('PARTS_ARRIVED')}
                disabled={actionLoading}
                className="w-full bg-primary hover:bg-primary-dark text-white font-black py-6 px-6 rounded-2xl text-xl disabled:opacity-50 transition-all shadow-lg active:scale-95 flex items-center justify-center space-x-3"
              >
                <Package className="h-8 w-8" />
                <span>Parts Arrived</span>
              </button>
            )}

            {job!.status === 'PARTS_ARRIVED' && (
              <button
                onClick={() => handleWorkflowStatusChange('IN_REPAIR')}
                disabled={actionLoading}
                className="w-full bg-primary hover:bg-primary-dark text-white font-black py-6 px-6 rounded-2xl text-xl disabled:opacity-50 transition-all shadow-lg active:scale-95 flex items-center justify-center space-x-3"
              >
                <Wrench className="h-8 w-8" />
                <span>Start Repair</span>
              </button>
            )}

            {job!.status === 'DIAGNOSTIC' && (
              <>
                {/* Diagnostic section — boxed off separately */}
                <div className="w-full bg-gray-50 dark:bg-gray-800/50 rounded-2xl p-4 border-2 border-gray-200 dark:border-gray-700 space-y-3">
                  <h3 className="text-sm font-black text-gray-700 dark:text-gray-300 uppercase tracking-wide text-center">
                    Diagnostic
                  </h3>

                  {/* Status banner */}
                  {(() => {
                    const hasDiagnosis = !!(job!.diagnosis_notes || job.diagnostic_report)
                    const agreed = !!job!.repair_agreed_at
                    const declined = !!job.repair_declined_at

                    if (declined) {
                      return (
                        <div className="w-full bg-gray-100 dark:bg-gray-700 rounded-xl p-3 text-center border border-gray-300 dark:border-gray-600">
                          <p className="text-sm font-bold text-gray-700 dark:text-gray-300">Repair declined by customer</p>
                          {job.repair_declined_reason && (
                            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{job.repair_declined_reason}</p>
                          )}
                        </div>
                      )
                    }

                    if (agreed) {
                      return (
                        <div className="w-full bg-green-50 dark:bg-green-900/20 rounded-xl p-3 text-center border border-green-300 dark:border-green-700">
                          <p className="text-sm font-bold text-green-800 dark:text-green-200">✓ Repair agreed — ready to start</p>
                        </div>
                      )
                    }

                    if (!hasDiagnosis) {
                      return (
                        <div className="w-full bg-amber-50 dark:bg-amber-900/20 rounded-xl p-3 text-center border border-amber-300 dark:border-amber-700">
                          <p className="text-sm font-bold text-amber-800 dark:text-amber-200">Diagnosis in progress</p>
                        </div>
                      )
                    }

                    return (
                      <div className="w-full bg-blue-50 dark:bg-blue-900/20 rounded-xl p-3 text-center border border-blue-300 dark:border-blue-700">
                        <p className="text-sm font-bold text-blue-800 dark:text-blue-200">Diagnosis sent — awaiting response</p>
                      </div>
                    )
                  })()}

                  {/* Action buttons — only show relevant ones */}
                  {!job!.repair_agreed_at && !job.repair_declined_at && (
                    <>
                      <button
                        onClick={() => setShowDiagnosticFollowUp(true)}
                        className="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-4 px-6 rounded-xl text-base transition-all shadow-md active:scale-95 flex items-center justify-center gap-2"
                      >
                        <MessageCircle className="h-5 w-5" />
                        <span>Follow Up Customer</span>
                      </button>
                      <button
                        onClick={() => setShowDiagnosticResponse(true)}
                        className="w-full bg-green-600 hover:bg-green-700 text-white font-bold py-4 px-6 rounded-xl text-base transition-all shadow-md active:scale-95 flex items-center justify-center gap-2"
                      >
                        <CheckCircle className="h-5 w-5" />
                        <span>Customer Responded</span>
                      </button>
                      {!isPostalRepair(job) && (job!.diagnosis_notes || job.diagnostic_report) && (
                        <button
                          onClick={() => void triggerAiOutboundCall('diagnostic_results')}
                          disabled={aiCalling || actionLoading || (landline && !landlineConsentRecorded)}
                          className="w-full bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white font-bold py-4 px-6 rounded-xl text-base transition-all shadow-md active:scale-95 flex items-center justify-center gap-2"
                        >
                          <Phone className="h-5 w-5" />
                          <span>{aiCalling ? 'Starting AI Call...' : 'Have Alex Call & Explain Diagnostics'}</span>
                        </button>
                      )}
                      {aiCallFeedback && (
                        <p className="text-xs font-semibold text-center text-purple-700 dark:text-purple-300">{aiCallFeedback}</p>
                      )}
                    </>
                  )}

                  {/* Write / Edit diagnostic report — only if no report yet */}
                  {!(job!.diagnosis_notes || job.diagnostic_report) && (
                    <button
                      onClick={() => setActivePanel('diagnostic')}
                      disabled={actionLoading}
                      className="w-full bg-indigo-500 hover:bg-indigo-600 text-white font-bold py-3 px-6 rounded-xl text-sm transition-all flex items-center justify-center gap-2"
                    >
                      <FileText className="h-4 w-4" />
                      <span>Write Diagnostic Report</span>
                    </button>
                  )}

                  {/* Edit existing report — smaller link */}
                  {(job!.diagnosis_notes || job.diagnostic_report) && (
                    <button
                      onClick={() => setActivePanel('diagnostic')}
                      disabled={actionLoading}
                      className="w-full text-indigo-600 dark:text-indigo-400 font-medium py-2 text-sm transition-all flex items-center justify-center gap-1"
                    >
                      <FileText className="h-4 w-4" />
                      <span>Edit diagnostic report</span>
                    </button>
                  )}
                </div>

                {/* Start repair — separate from diagnostic section */}
                <button
                  onClick={() => handleWorkflowStatusChange('IN_REPAIR')}
                  disabled={actionLoading}
                  className="w-full bg-primary hover:bg-primary-dark text-white font-black py-6 px-6 rounded-2xl text-xl disabled:opacity-50 transition-all shadow-lg active:scale-95 flex items-center justify-center space-x-3"
                >
                  <Wrench className="h-7 w-7" />
                  <span>Start Repair</span>
                </button>
              </>
            )}

            {job!.status === 'IN_REPAIR' && (
              <button
                onClick={() => handleWorkflowStatusChange('READY_TO_COLLECT')}
                disabled={actionLoading}
                className="w-full bg-green-600 hover:bg-green-700 text-white font-black py-6 px-6 rounded-2xl text-xl disabled:opacity-50 transition-all shadow-lg active:scale-95 flex items-center justify-center space-x-3"
              >
                <CheckCircle className="h-8 w-8" />
                <span>{isPostalRepair(job) ? 'Testing complete — ready for return' : 'Ready to Collect'}</span>
              </button>
            )}

            {job!.status === 'READY_TO_COLLECT' && isPostalRepair(job) && (
              <p className="text-sm font-semibold text-gray-600 dark:text-gray-300">Use the postal booking panel to arrange the return once the balance has been paid.</p>
            )}
            {job!.status === 'READY_TO_COLLECT' && !isPostalRepair(job) && (
              <>
                <button
                  onClick={() => handleWorkflowStatusChange('COLLECTED')}
                  disabled={actionLoading}
                  className="w-full bg-green-600 hover:bg-green-700 text-white font-black py-6 px-6 rounded-2xl text-xl disabled:opacity-50 transition-all shadow-lg active:scale-95 flex items-center justify-center space-x-3"
                >
                  <CheckCircle className="h-8 w-8" />
                  <span>Customer Collected Device</span>
                </button>
                <button
                  onClick={() => void triggerAiOutboundCall('collection_chase')}
                  disabled={aiCalling || actionLoading || (landline && !landlineConsentRecorded)}
                  className="w-full bg-purple-600 hover:bg-purple-700 text-white font-bold py-4 px-6 rounded-2xl text-base disabled:opacity-50 transition-all shadow-md active:scale-95 flex items-center justify-center space-x-2"
                >
                  <Phone className="h-5 w-5" />
                  <span>{aiCalling ? 'Starting AI Call...' : landline ? 'Have Alex Call for Collection' : 'Have Alex Call to Chase Collection'}</span>
                </button>
                {scheduledCalls.filter((c) => c.body?.purpose === 'collection_chase').length === 0 ? (
                  <div className="flex items-center space-x-2">
                    <select
                      value={aiCallWhen}
                      onChange={(e) => setAiCallWhen(e.target.value)}
                      className="flex-1 text-sm border-2 border-purple-200 dark:border-purple-800 rounded-xl px-3 py-2 bg-white dark:bg-gray-800 dark:text-white"
                    >
                      <option value="in_1h">In 1 hour</option>
                      <option value="in_2h">In 2 hours</option>
                      <option value="tomorrow_9">Tomorrow 9:30am</option>
                      <option value="tomorrow_14">Tomorrow 2pm</option>
                    </select>
                    <button
                      onClick={() => void scheduleAiCall('collection_chase')}
                      disabled={aiCalling || actionLoading || (landline && !landlineConsentRecorded)}
                      className="bg-purple-100 hover:bg-purple-200 dark:bg-purple-900 dark:hover:bg-purple-800 text-purple-800 dark:text-purple-200 font-bold py-2 px-4 rounded-xl text-sm disabled:opacity-50 transition-colors"
                    >
                      Schedule call
                    </button>
                  </div>
                ) : (
                  scheduledCalls
                    .filter((c) => c.body?.purpose === 'collection_chase')
                    .map((c) => (
                      <div
                        key={c.id}
                        className="flex items-center justify-between bg-purple-50 dark:bg-purple-900/30 border border-purple-200 dark:border-purple-800 rounded-xl px-3 py-2"
                      >
                        <span className="text-sm font-semibold text-purple-800 dark:text-purple-200">
                          Alex calls{' '}
                          {new Date(c.call_at).toLocaleString('en-GB', {
                            weekday: 'short',
                            day: 'numeric',
                            month: 'short',
                            hour: 'numeric',
                            minute: '2-digit',
                          })}
                        </span>
                        <button
                          onClick={() => void cancelScheduledCall(c.id)}
                          className="text-xs font-bold text-red-600 hover:text-red-800 dark:text-red-400"
                        >
                          Cancel
                        </button>
                    </div>
                  ))
                )}
                {aiCallFeedback && (
                  <p className="text-xs font-semibold text-center text-purple-700 dark:text-purple-300">{aiCallFeedback}</p>
                )}
              </>
            )}
            
            {job!.status === 'COLLECTED' && !isPostalRepair(job) && (
              <button
                onClick={() => handleWorkflowStatusChange('COMPLETED')}
                disabled={actionLoading}
                className="w-full bg-gray-600 hover:bg-gray-700 text-white font-black py-6 px-6 rounded-2xl text-xl disabled:opacity-50 transition-all shadow-lg active:scale-95 flex items-center justify-center space-x-3"
              >
                <CheckCircle className="h-8 w-8" />
                <span>Close Job</span>
              </button>
            )}

            </>}

            {/* Manual Status Change Buttons */}
            <div className={isPostalRepair(job) ? "" : "pt-4 border-t-2 border-gray-300 dark:border-gray-600"}>
              {!isPostalRepair(job) && <p className="text-sm text-gray-600 dark:text-gray-400 mb-3 font-bold">Need to change status manually?</p>}
              <div className="grid grid-cols-2 gap-4">
                <button
                  onClick={() => setShowQuickActions(true)}
                  disabled={actionLoading}
                  className={isPostalRepair(job) ? "border border-gray-300 dark:border-gray-600 rounded-xl py-3 px-2 text-sm font-semibold disabled:opacity-50" : "bg-primary hover:bg-primary-dark text-white font-black py-6 px-6 rounded-2xl text-lg disabled:opacity-50 transition-all shadow-lg active:scale-95"}
                >
                  Change Status
                </button>
                <button
                  onClick={() => router.push('/app/jobs')}
                  className={isPostalRepair(job) ? "border border-gray-300 dark:border-gray-600 rounded-xl py-3 px-2 text-sm font-semibold" : "bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-900 dark:text-white font-black py-6 px-6 rounded-2xl text-lg transition-all shadow-lg active:scale-95"}
                >
                  {isPostalRepair(job) ? 'Back to jobs' : 'Cancel'}
                </button>
              </div>
            </div>

          </div>
        </div>

        {/* Status Selector Modal */}
        {showStatusSelector && (
          <StatusSelectorModal
            source={job?.source}
            currentStatus={job!.status}
            onSelect={handleManualStatusChange}
            onClose={() => setShowStatusSelector(false)}
          />
        )}

        {showSimpleConfirm && pendingWorkflowStatus && (
          <div className="fixed inset-0 bg-black bg-opacity-50 z-50 flex items-center justify-center p-4 overflow-y-auto">
            <div className="bg-white dark:bg-gray-800 rounded-2xl max-w-md w-full max-h-[90vh] overflow-y-auto p-6 shadow-2xl">
              <h2 className="text-2xl font-black text-gray-900 dark:text-white mb-4">Confirm Status Change</h2>
              <p className="text-gray-700 dark:text-gray-300 mb-4">
                Change status to <span className="font-bold text-primary">{jobStatusLabel(pendingWorkflowStatus, job.source)}</span>?
              </p>
              
              <JobCompletionChecks status={pendingWorkflowStatus} value={completionDraft} onChange={value => { setCompletionDraft(value); setCompletionError('') }} alreadyPaid={job.payment_received} priceSet={Number(job.price_total) > 0 || Number(job.quoted_price) > 0} paidSoFar={paidSoFar} balanceDue={balanceDue} error={completionError} />

              {/* Notification Warning */}
              {(willSendSMS || willSendEmail) && (
                <div className="bg-blue-50 dark:bg-blue-900/20 border-2 border-blue-200 dark:border-blue-800 rounded-xl p-4 mb-4">
                  <div className="flex items-start space-x-3">
                    <MessageSquare className="h-5 w-5 text-blue-600 dark:text-blue-400 flex-shrink-0 mt-0.5" />
                    <div className="flex-1">
                      <p className="text-sm font-bold text-blue-900 dark:text-blue-200 mb-2">Notifications Will Be Sent</p>
                      <div className="space-y-2">
                        {willSendSMS && (
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={!overrideSMS}
                              onChange={(e) => setOverrideSMS(!e.target.checked)}
                              className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                            />
                            <span className="text-xs text-blue-900 dark:text-blue-200">
                              <span className="font-semibold">SMS</span> - Customer will receive a text message
                            </span>
                          </label>
                        )}
                        {willSendEmail && (
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={!overrideEmail}
                              onChange={(e) => setOverrideEmail(!e.target.checked)}
                              className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                            />
                            <span className="text-xs text-blue-900 dark:text-blue-200">
                              <span className="font-semibold">Email</span> - Customer will receive an email
                            </span>
                          </label>
                        )}
                      </div>
                      <p className="text-xs text-blue-600 dark:text-blue-400 mt-2">Uncheck to skip sending that notification</p>

                      {willSendSMS && !overrideSMS && (pendingWorkflowStatus === 'READY_TO_COLLECT' || (pendingWorkflowStatus as string) === 'QUOTE_REMINDER') && job!.price_total > 0 && (
                        <label className="flex items-center gap-2 cursor-pointer mt-3 pt-3 border-t border-blue-200 dark:border-blue-800">
                          <input
                            type="checkbox"
                            checked={sendPriceInSms}
                            onChange={(e) => setSendPriceInSms(e.target.checked)}
                            className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                          />
                          <span className="text-xs text-blue-900 dark:text-blue-200">
                            <span className="font-semibold">Include price (£{job!.price_total.toFixed(2)})</span> in SMS
                          </span>
                        </label>
                      )}
                      {willSendSMS && !overrideSMS && pendingWorkflowStatus === 'READY_TO_COLLECT' && balanceDue > 0 && (
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={sendPaymentLinkInSms}
                            onChange={(e) => setSendPaymentLinkInSms(e.target.checked)}
                            className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                          />
                          <span className="text-xs text-blue-900 dark:text-blue-200">
                            <span className="font-semibold">Include payment link</span> in SMS (£{balanceDue.toFixed(2)} due)
                          </span>
                        </label>
                      )}
                    </div>
                  </div>
                </div>
              )}



              <div className="flex gap-3">
                <button
                  onClick={() => {
                    setShowSimpleConfirm(false)
                    setPendingWorkflowStatus(null)
                  }}
                  className="flex-1 bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-900 dark:text-white font-bold py-4 px-6 rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={confirmWorkflowStatusChange}
                  className="flex-1 bg-primary hover:bg-primary-dark text-white font-bold py-4 px-6 rounded-xl transition-colors"
                >
                  Confirm
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Stock picker — take a part off the shelf for this job */}
        {showStockPicker && (
          <div className="fixed inset-0 bg-black bg-opacity-50 z-50 flex items-end sm:items-center justify-center p-4">
            <div className="bg-white dark:bg-gray-800 rounded-2xl w-full max-w-md p-5 shadow-2xl">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-lg font-black text-gray-900 dark:text-white">Take part from stock</h2>
                <button onClick={() => setShowStockPicker(false)} className="p-2 text-gray-400 hover:text-gray-600" aria-label="Close">
                  <XCircle className="h-5 w-5" />
                </button>
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">
                Pick the part fitted on this job — it comes off the shelf count and is logged on the timeline.
              </p>
              <input
                autoFocus
                type="text"
                placeholder="Search items…"
                value={stockPickerSearch}
                onChange={(e) => setStockPickerSearch(e.target.value)}
                className="w-full h-11 px-3 mb-2 border border-gray-300 dark:border-gray-600 rounded-xl bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary"
              />
              {stockPickerMsg && (
                <p className="mb-2 text-sm font-semibold text-red-600 dark:text-red-400">{stockPickerMsg}</p>
              )}
              <div className="max-h-72 overflow-y-auto space-y-1">
                {stockPickerItems
                  .filter(i => {
                    const tokens = stockPickerSearch.toLowerCase().split(/\s+/).filter(Boolean)
                    return tokens.every(t => `${i.name} ${i.category}`.toLowerCase().includes(t))
                  })
                  .map(i => (
                    <button
                      key={i.id}
                      onClick={() => takeStockItem(i.id, i.name)}
                      disabled={stockPickerBusy || i.quantity <= 0}
                      className="w-full text-left flex items-center justify-between bg-gray-50 dark:bg-gray-700 rounded-xl px-3 py-2.5 disabled:opacity-40"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-gray-900 dark:text-white text-sm truncate">{i.name}</p>
                        <p className="text-xs text-gray-500 dark:text-gray-400">{i.quantity} in stock</p>
                      </div>
                      <Package className="h-4 w-4 text-primary flex-shrink-0 ml-2" />
                    </button>
                  ))}
                {stockPickerItems.length === 0 && !stockPickerMsg && (
                  <p className="text-sm text-gray-500 dark:text-gray-400 py-4 text-center">Loading stock…</p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Delay Reason Modal */}
        {showDelayModal && job && (
          <DelayReasonModal
            deviceInfo={`${job!.device_make} ${job!.device_model}`}
            onConfirm={handleDelayReasonSubmit}
            onCancel={() => setShowDelayModal(false)}
          />
        )}

        {/* Delay Confirmation Modal (shows SMS/Email notification info) */}
        {showDelayConfirm && job && (
          <div className="fixed inset-0 bg-black bg-opacity-50 z-50 flex items-center justify-center p-4 overflow-y-auto">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl">
              <h2 className="text-2xl font-black text-gray-900 mb-4">Confirm Delay Status</h2>
              <p className="text-gray-700 mb-2">
                Mark <span className="font-bold">{job!.device_make} {job!.device_model}</span> as <span className="font-bold text-red-600">Delayed</span>?
              </p>
              <p className="text-sm text-gray-600 mb-4">
                Reason: <span className="font-semibold">{pendingDelayReason.replace(/_/g, ' ')}</span>
              </p>
              
              {/* Notification Warning */}
              {(willSendSMS || willSendEmail) && (
                <div className="bg-blue-50 border-2 border-blue-200 rounded-xl p-4 mb-4">
                  <div className="flex items-start space-x-3">
                    <MessageSquare className="h-5 w-5 text-blue-600 flex-shrink-0 mt-0.5" />
                    <div className="flex-1">
                      <p className="text-sm font-bold text-blue-900 mb-2">Notifications Will Be Sent</p>
                      <div className="space-y-2">
                        {willSendSMS && (
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={!overrideSMS}
                              onChange={(e) => setOverrideSMS(!e.target.checked)}
                              className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                            />
                            <span className="text-xs text-blue-900">
                              <span className="font-semibold">SMS</span> - Customer will receive delay reason and notes
                            </span>
                          </label>
                        )}
                        {willSendEmail && (
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={!overrideEmail}
                              onChange={(e) => setOverrideEmail(!e.target.checked)}
                              className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                            />
                            <span className="text-xs text-blue-900">
                              <span className="font-semibold">Email</span> - Customer will receive an email
                            </span>
                          </label>
                        )}
                      </div>
                      <p className="text-xs text-blue-600 mt-2">To: {job!.customer_phone}{job!.customer_email ? ` / ${job!.customer_email}` : ''}</p>
                      <p className="text-xs text-blue-600 mt-1">Uncheck to skip sending that notification</p>
                    </div>
                  </div>
                </div>
              )}
              
              <div className="flex gap-3">
                <button
                  onClick={() => {
                    setShowDelayConfirm(false)
                    setPendingDelayReason('')
                    setPendingDelayNotes('')
                  }}
                  className="flex-1 bg-gray-200 hover:bg-gray-300 text-gray-900 font-bold py-4 px-6 rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={confirmDelayStatusChange}
                  className="flex-1 bg-red-600 hover:bg-red-700 text-white font-bold py-4 px-6 rounded-xl transition-colors"
                >
                  Confirm Delay
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Cancellation Reason Modal */}
        {showCancellationModal && job && (
          <CancellationReasonModal
            deviceInfo={`${job!.device_make} ${job!.device_model}`}
            onConfirm={handleCancellationReasonSubmit}
            onCancel={() => setShowCancellationModal(false)}
          />
        )}

        {/* Cancellation Confirmation Modal (shows SMS/Email notification info) */}
        {showCancellationConfirm && job && (
          <div className="fixed inset-0 bg-black bg-opacity-50 z-50 flex items-center justify-center p-4 overflow-y-auto">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl">
              <h2 className="text-2xl font-black text-gray-900 mb-4">Confirm Cancellation</h2>
              <p className="text-gray-700 mb-2">
                Cancel job for <span className="font-bold">{job!.device_make} {job!.device_model}</span>?
              </p>
              <p className="text-sm text-gray-600 mb-4">
                Reason: <span className="font-semibold">{pendingCancellationReason.replace(/_/g, ' ')}</span>
              </p>
              
              {/* Notification Warning */}
              {(willSendSMS || willSendEmail) && (
                <div className="bg-blue-50 border-2 border-blue-200 rounded-xl p-4 mb-4">
                  <div className="flex items-start space-x-3">
                    <MessageSquare className="h-5 w-5 text-blue-600 flex-shrink-0 mt-0.5" />
                    <div className="flex-1">
                      <p className="text-sm font-bold text-blue-900 mb-2">Notifications Will Be Sent</p>
                      <div className="space-y-2">
                        {willSendSMS && (
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={!overrideSMS}
                              onChange={(e) => setOverrideSMS(!e.target.checked)}
                              className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                            />
                            <span className="text-xs text-blue-900">
                              <span className="font-semibold">SMS</span> - Customer will receive cancellation reason and notes
                            </span>
                          </label>
                        )}
                        {willSendEmail && (
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={!overrideEmail}
                              onChange={(e) => setOverrideEmail(!e.target.checked)}
                              className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                            />
                            <span className="text-xs text-blue-900">
                              <span className="font-semibold">Email</span> - Customer will receive an email
                            </span>
                          </label>
                        )}
                      </div>
                      <p className="text-xs text-blue-600 mt-2">To: {job!.customer_phone}{job!.customer_email ? ` / ${job!.customer_email}` : ''}</p>
                      <p className="text-xs text-blue-600 mt-1">Uncheck to skip sending that notification</p>
                    </div>
                  </div>
                </div>
              )}
              
              <div className="flex gap-3">
                <button
                  onClick={() => {
                    setShowCancellationConfirm(false)
                    setPendingCancellationReason('')
                    setPendingCancellationNotes('')
                  }}
                  className="flex-1 bg-gray-200 hover:bg-gray-300 text-gray-900 font-bold py-4 px-6 rounded-xl transition-colors"
                >
                  Go Back
                </button>
                <button
                  onClick={confirmCancellationStatusChange}
                  className="flex-1 bg-gray-800 hover:bg-gray-900 text-white font-bold py-4 px-6 rounded-xl transition-colors"
                >
                  Confirm Cancellation
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Triple Confirmation Modal (for manual status changes) */}
        {showStatusModal && newStatus && (
          <StatusChangeModal
            source={job?.source}
            currentStatus={job!.status}
            newStatus={newStatus}
            deviceInfo={`${job!.device_make} ${job!.device_model}`}
            onConfirm={confirmStatusChange}
            onCancel={() => {
              setShowStatusModal(false)
              setNewStatus(null)
            }}
            willSendSMS={willSendSMS}
            willSendEmail={willSendEmail}
            showPriceOption={newStatus === 'READY_TO_COLLECT' || (newStatus as string) === 'QUOTE_REMINDER'}
            priceValue={job!.price_total}
            sendPriceInSms={sendPriceInSms}
            onSendPriceInSmsChange={setSendPriceInSms}
          />
        )}

        {/* Big Password Overlay (long press) */}
        {showBigPassword && job.device_password && (
          <div
            className="fixed inset-0 bg-black/80 z-[60] flex items-center justify-center p-4"
            onClick={() => setShowBigPassword(false)}
          >
            <div className="bg-white dark:bg-gray-800 rounded-2xl p-8 max-w-lg w-full shadow-2xl text-center">
              <div className="flex items-center justify-center gap-2 mb-4">
                <Lock className="h-6 w-6 text-blue-600 dark:text-blue-400" />
                <span className="text-xs font-bold text-blue-600 dark:text-blue-400 uppercase">Device Password</span>
              </div>
              <p className="text-4xl font-mono font-black text-gray-900 dark:text-white break-all tracking-wider">
                {decryptedPassword || (job.device_password?.startsWith('ENCRYPTED:') ? 'Loading...' : job.device_password)}
              </p>
              <p className="text-sm text-gray-400 mt-6">Tap anywhere to close</p>
            </div>
          </div>
        )}

        {/* Tracking Link Modal */}
        {showTrackingLinkModal && isPostalRepair(job) && (
          <PostalTrackingModal jobId={job.id} onClose={() => setShowTrackingLinkModal(false)} onEmail={() => { setShowTrackingLinkModal(false); setShowSmsComposer(true) }} />
        )}
        {showTrackingLinkModal && !isPostalRepair(job) && (
          <div className="fixed inset-0 bg-black bg-opacity-50 z-50 flex items-center justify-center p-4">
            <div role="dialog" aria-modal="true" aria-label="Customer tracking" className="bg-white dark:bg-gray-800 rounded-lg max-w-lg w-full p-6 shadow-xl max-h-[90dvh] overflow-y-auto">
              <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">Customer Tracking Link</h3>
              
              <div className="bg-gray-50 dark:bg-gray-700 p-3 rounded text-xs break-all text-gray-900 dark:text-white mb-4 border border-gray-200 dark:border-gray-600">
                {shortTrackingLink(job!.tracking_token)}
              </div>

              <div className="space-y-2 mb-4">
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(shortTrackingLink(job!.tracking_token))
                    setLinkCopied(true)
                    setTimeout(() => setLinkCopied(false), 2000)
                  }}
                  className="w-full bg-primary hover:bg-primary-dark text-white font-semibold py-3 px-4 rounded transition-colors"
                >
                  {linkCopied ? 'Copied!' : 'Copy to Clipboard'}
                </button>
                
                <button
                  onClick={() => {
                    window.open(shortTrackingLink(job!.tracking_token), '_blank')
                    setShowTrackingLinkModal(false)
                  }}
                  className="w-full bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-900 dark:text-white font-semibold py-3 px-4 rounded transition-colors"
                >
                  Open in New Tab
                </button>

                <button
                  onClick={() => {
                    setStatusUpdateSmsMessage(buildStatusUpdateMessage(job!))
                    setShowTrackingLinkModal(false)
                  }}
                  className="w-full bg-green-600 hover:bg-green-700 text-white font-semibold py-3 px-4 rounded transition-colors"
                >
                  Send Status Update to Customer
                </button>
              </div>

              <TrackingActivity jobId={params.id} />

              {['COLLECTED', 'COMPLETED'].includes(job!.status) && <div className="border-t border-gray-200 dark:border-gray-700 pt-4 mb-3">
                <button type="button" onClick={() => { setShowTrackingLinkModal(false); void handleManualStatusChange('RECEIVED') }} className="w-full rounded-lg bg-primary px-4 py-3 font-semibold text-white hover:bg-primary-dark">Device back? Reopen repair & tracking</button>
                <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">Use once the customer has left the device with you again. This marks it as Received and reactivates the same link. It does not mark the repair ready or approve warranty cover.</p>
              </div>}

              <button
                onClick={() => {
                  setShowTrackingLinkModal(false)
                  setLinkCopied(false)
                }}
                className="w-full text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white text-sm py-2"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </main>

      {/* Postal booking, postage, packing sheet and refunds — tucked away like other job details. */}
      {isPostalRepair(job) && <SlideUpPanel
        isOpen={activePanel === 'postal'}
        onClose={() => setActivePanel(null)}
        title="Postal booking"
        icon={<Truck className="h-5 w-5 text-primary" />}
        minHeight="60vh"
      >
        <HdmiPostalPanel jobStatus={job.status} onChanged={loadJobData} jobId={job.id} repairType={job.repair_type} repairOutcome={job.repair_outcome} />
      </SlideUpPanel>}

      {/* Slide-Up Panel: Device Details */}
      <SlideUpPanel
        isOpen={activePanel === 'device'}
        onClose={() => setActivePanel(null)}
        title="Device Details"
        icon={<Smartphone className="h-5 w-5 text-primary" />}
        minHeight="60vh"
      >
        <div className="space-y-4">
          <div>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-1 font-semibold">Device</p>
            <p className="text-base text-gray-900 dark:text-white break-words">{job!.device_make} {job!.device_model}</p>
          </div>
          <div>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-1 font-semibold">Issue</p>
            <p className="text-base text-gray-900 dark:text-white break-words">{job!.issue}</p>
          </div>

          {/* Device Password */}
          <div>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-2 font-semibold">Device Password/Passcode</p>
            {job.password_not_applicable ? (
              <div className="flex items-center gap-2 bg-gray-50 dark:bg-gray-700 p-3 rounded-lg">
                <ShieldCheck className="h-5 w-5 text-gray-500" />
                <span className="text-sm text-gray-600 dark:text-gray-300 font-medium">No password set on device</span>
              </div>
            ) : job.device_password ? (
              <div className="bg-blue-50 dark:bg-blue-900/20 border-2 border-blue-200 dark:border-blue-800 p-4 rounded-xl">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <Lock className="h-4 w-4 text-blue-600 dark:text-blue-400 flex-shrink-0" />
                      <span className="text-xs font-bold text-blue-900 dark:text-blue-300">CONFIDENTIAL</span>
                    </div>
                    <p className="text-lg font-mono font-bold text-gray-900 dark:text-white break-all">
                      {showPassword ? (decryptedPassword || (job.device_password?.startsWith('ENCRYPTED:') ? 'Loading...' : job.device_password)) : '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022'}
                    </p>
                  </div>
                  <button
                    onClick={async () => {
                      if (job.device_password?.startsWith('ENCRYPTED:') && !decryptedPassword) {
                        try {
                          const res = await fetch('/api/password/decrypt', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ jobId: job!.id }),
                          })
                          const data = await res.json()
                          if (data.password) setDecryptedPassword(data.password)
                          else if (data.notApplicable) setDecryptedPassword('N/A')
                        } catch (e) { console.error('Decrypt failed:', e) }
                      }
                      setShowPassword(!showPassword)
                    }}
                    className="flex-shrink-0 p-3 bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors active:scale-95"
                    title={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                  </button>
                </div>
                {job.passcode_deletion_scheduled_at && (
                  <p className="text-xs text-blue-700 dark:text-blue-300 mt-2 flex items-center gap-1">
                    <Clock className="h-3 w-3" />
                    Auto-delete scheduled: {new Date(job.passcode_deletion_scheduled_at).toLocaleString('en-GB')}
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center gap-2 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 p-3 rounded-lg">
                  <AlertCircle className="h-5 w-5 text-yellow-600 dark:text-yellow-400" />
                  <span className="text-sm text-yellow-800 dark:text-yellow-300 font-medium">Password not provided yet</span>
                </div>
                {!['COLLECTED', 'COMPLETED', 'CANCELLED'].includes(job.status) && (
                  <button type="button" disabled={requestingPasscode} onClick={requestPasscode} className="w-full flex items-center justify-center gap-2 bg-primary text-white font-semibold py-3 px-4 rounded-lg disabled:opacity-50">
                    <Send className="h-4 w-4" /> {requestingPasscode ? 'Sending…' : 'Request passcode'}
                  </button>
                )}
                {passcodeRequestResult && (
                  <p role="status" className={`text-sm ${passcodeRequestResult.success ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>{passcodeRequestResult.message}</p>
                )}
              </div>
            )}
          </div>

          {/* Description */}
          {job.description && (
            <div>
              <p className="text-xs text-gray-500 dark:text-gray-400 mb-1 font-semibold">Additional Description</p>
              <p className="text-sm text-gray-900 dark:text-white bg-gray-50 dark:bg-gray-700 p-3 rounded-lg break-words">{job.description}</p>
            </div>
          )}

          {/* Additional Issues */}
          {job.additional_issues && job.additional_issues.length > 0 && (
            <div>
              <p className="text-xs text-gray-500 dark:text-gray-400 mb-2 font-semibold">Additional Repairs</p>
              <div className="space-y-2">
                {job.additional_issues.map((additionalIssue, index) => (
                  <div key={index} className="bg-gray-50 dark:bg-gray-700 p-3 rounded-lg">
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-bold text-gray-900 dark:text-white">
                        {additionalIssue.display_name || additionalIssue.repair || additionalIssue.issue || 'Unknown repair'}
                      </p>
                      {additionalIssue.price != null && (
                        <p className="text-sm font-semibold text-green-600 dark:text-green-400">£{additionalIssue.price}</p>
                      )}
                    </div>
                    {additionalIssue.description && (
                      <p className="text-xs text-gray-600 dark:text-gray-300 mt-1">{additionalIssue.description}</p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Device Location */}
          <div>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-1 font-semibold">Device Location</p>
            <div className={`flex items-center gap-2 p-3 rounded-lg ${
              job.device_in_shop
                ? 'bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800'
                : 'bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600'
            }`}>
              {job.device_in_shop ? (
                <>
                  <CheckCircle className="h-5 w-5 text-green-600 dark:text-green-400" />
                  <span className="text-sm font-bold text-green-900 dark:text-green-300">Device is in shop</span>
                </>
              ) : (
                <>
                  <AlertCircle className="h-5 w-5 text-gray-500" />
                  <span className="text-sm text-gray-600 dark:text-gray-300">Device not yet received</span>
                </>
              )}
            </div>
          </div>

          {(job!.source || job.page) && (
            <div>
              <p className="text-xs text-gray-500 dark:text-gray-400 mb-1 font-semibold">Job Source</p>
              <div className="bg-gray-50 dark:bg-gray-700 p-3 rounded-lg">
                {job!.source && <p className="text-sm text-gray-900 dark:text-white"><span className="font-semibold">Source:</span> {job!.source}</p>}
                {job.page && <p className="text-sm text-gray-900 dark:text-white"><span className="font-semibold">Page:</span> {job.page}</p>}
              </div>
            </div>
          )}

          {/* Edit button */}
          <Link
            href={`/app/jobs/${job!.id}/edit`}
            className="flex items-center justify-center gap-2 w-full px-4 py-2.5 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-900 dark:text-white rounded-xl transition-colors font-medium"
          >
            <Edit className="h-4 w-4" />
            <span>Edit Job Details</span>
          </Link>
        </div>
      </SlideUpPanel>

      {/* Slide-Up Panel: Customer */}
      <SlideUpPanel
        isOpen={activePanel === 'customer'}
        onClose={() => setActivePanel(null)}
        title="Customer"
        icon={<User className="h-5 w-5 text-primary" />}
        minHeight="60vh"
      >
        <div className="space-y-4">
          {/* Inline editable name */}
          <div>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-1 font-semibold">Name</p>
            {editingName ? (
              <div className="flex gap-2">
                <input
                  type="text"
                  value={nameValue}
                  onChange={(e) => setNameValue(e.target.value)}
                  className="flex-1 px-3 py-2 border-2 border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                  autoFocus
                  onKeyDown={(e) => { if (e.key === 'Enter') handleSaveName(); if (e.key === 'Escape') setEditingName(false) }}
                />
                <button
                  onClick={handleSaveName}
                  disabled={actionLoading}
                  className="px-4 py-2 bg-primary text-white font-bold rounded-lg hover:bg-primary-dark disabled:opacity-50"
                >
                  Save
                </button>
                <button
                  onClick={() => setEditingName(false)}
                  className="px-4 py-2 bg-gray-200 dark:bg-gray-700 text-gray-900 dark:text-white font-bold rounded-lg"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                onClick={() => { setNameValue(job!.customer_name); setEditingName(true) }}
                className="text-base text-gray-900 dark:text-white font-medium hover:text-primary transition-colors text-left"
              >
                {job!.customer_name}
                <Edit className="h-3 w-3 inline ml-2 text-gray-400" />
              </button>
            )}
          </div>
          {/* Phone - clickable to open SMS app, with inline edit */}
          <div>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-1 font-semibold">Phone</p>
            {editingPhone ? (
              <div className="flex gap-2">
                <input
                  type="tel"
                  value={phoneValue}
                  onChange={(e) => setPhoneValue(e.target.value)}
                  className="flex-1 px-3 py-2 border-2 border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                  autoFocus
                  onKeyDown={(e) => { if (e.key === 'Enter') handleSavePhone(); if (e.key === 'Escape') setEditingPhone(false) }}
                />
                <button
                  onClick={handleSavePhone}
                  disabled={actionLoading}
                  className="px-4 py-2 bg-primary text-white font-bold rounded-lg hover:bg-primary-dark disabled:opacity-50"
                >
                  Save
                </button>
                <button
                  onClick={() => setEditingPhone(false)}
                  className="px-4 py-2 bg-gray-200 dark:bg-gray-700 text-gray-900 dark:text-white font-bold rounded-lg"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                {job!.customer_phone ? (
                  isPostalRepair(job) ? <span className="text-base font-medium">{job!.customer_phone} (courier)</span> : <a
                    href={`${landline ? 'tel' : 'sms'}:${job!.customer_phone}`}
                    className="text-base text-gray-900 dark:text-white font-medium hover:text-primary transition-colors"
                  >
                    {job!.customer_phone}
                  </a>
                ) : (
                  <span className="text-sm text-gray-400">No phone provided</span>
                )}
                <button
                  onClick={() => { setPhoneValue(job!.customer_phone || ''); setEditingPhone(true) }}
                  className="p-1 text-gray-400 hover:text-primary transition-colors"
                  title="Edit phone number"
                >
                  <Edit className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
          {landline && <p className="text-xs font-medium text-blue-700 dark:text-blue-300">{landlineConsentRecorded ? 'Landline — Alex calls for diagnostics or collection only. Consent recorded.' : 'Landline — AI call consent not recorded. Complete booking confirmation before calling.'}</p>}
          {/* Email - with inline edit */}
          <div>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-1 font-semibold">Email</p>
            {editingEmail ? (
              <div className="flex gap-2">
                <input
                  type="email"
                  value={emailValue}
                  onChange={(e) => setEmailValue(e.target.value)}
                  className="flex-1 px-3 py-2 border-2 border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                  autoFocus
                  placeholder="(optional)"
                  onKeyDown={(e) => { if (e.key === 'Enter') handleSaveEmail(); if (e.key === 'Escape') setEditingEmail(false) }}
                />
                <button
                  onClick={handleSaveEmail}
                  disabled={actionLoading}
                  className="px-4 py-2 bg-primary text-white font-bold rounded-lg hover:bg-primary-dark disabled:opacity-50"
                >
                  Save
                </button>
                <button
                  onClick={() => setEditingEmail(false)}
                  className="px-4 py-2 bg-gray-200 dark:bg-gray-700 text-gray-900 dark:text-white font-bold rounded-lg"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                {job!.customer_email ? (
                  <>
                    <a
                      href={isPostalRepair(job) ? undefined : `mailto:${job!.customer_email}`}
                      onClick={isPostalRepair(job) ? () => { setActivePanel(null); setShowSmsComposer(true) } : undefined}
                      className="text-base text-gray-900 dark:text-white font-medium hover:text-primary transition-colors break-all"
                    >
                      {job!.customer_email}
                    </a>
                    <button
                      onClick={() => { setEmailValue(job!.customer_email || ''); setEditingEmail(true) }}
                      className="p-1 text-gray-400 hover:text-primary transition-colors flex-shrink-0"
                      title="Edit email"
                    >
                      <Edit className="h-3.5 w-3.5" />
                    </button>
                  </>
                ) : (
                  <button
                    onClick={() => { setEmailValue(''); setEditingEmail(true) }}
                    className="text-sm text-gray-400 hover:text-primary transition-colors flex items-center gap-1"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add email
                  </button>
                )}
              </div>
            )}
          </div>

          <p className="text-sm text-gray-600 dark:text-gray-400">{isPostalRepair(job) ? 'Postal repair — dedicated email only' : 'Tap to call, text, or message'}</p>
          <ContactActions
            phone={job!.customer_phone}
            email={job!.customer_email || undefined}
            name={job!.customer_name}
            job={job}
            onMessageSent={loadJobData}
          />
          {activePanel === 'customer' && !isPostalRepair(job) && <AuthorisedRepairContacts jobId={params.id} />}
        </div>
      </SlideUpPanel>

      {/* Slide-Up Panel: Customer Notes */}
      <SlideUpPanel
        isOpen={activePanel === 'notes'}
        onClose={() => setActivePanel(null)}
        title="Technician workspace"
        icon={<StickyNote className="h-5 w-5 text-primary" />}
        minHeight="60vh"
      >
        <TechnicianWorkspace job={job} onUpdate={loadJobData} onSendReport={report => { setDiagnosticSmsMessage(report); setActivePanel(null) }} />
      </SlideUpPanel>

      {/* Slide-Up Panel: Diagnostic Report */}
      <SlideUpPanel
        isOpen={activePanel === 'diagnostic'}
        onClose={() => setActivePanel(null)}
        title={isPostalRepair(job) ? "Postal inspection report" : "Diagnostic Report"}
        icon={<FileText className="h-5 w-5 text-primary" />}
        minHeight="60vh"
      >
        <DiagnosticReportEditor 
          job={job} 
          onUpdate={loadJobData} 
          onSendMessage={(report) => {
            setDiagnosticSmsMessage(report)
            setActivePanel(null)
          }}
        />
      </SlideUpPanel>

      {/* Slide-Up Panel: History */}
      <SlideUpPanel
        isOpen={activePanel === 'history'}
        onClose={() => { setActivePanel(null); setHistoryTab('all') }}
        title="Job History"
        icon={<Clock className="h-5 w-5 text-primary" />}
        minHeight="60vh"
      >
        <HistoryTabs
          events={events}
          smsLogs={smsLogs}
          emailLogs={emailLogs}
          actionLoading={actionLoading}
          activeTab={isPostalRepair(job) && historyTab === 'conversation' ? 'emails' : historyTab}
          onTabChange={setHistoryTab}
          jobId={job?.id}
          customerPhone={isPostalRepair(job) ? undefined : job?.customer_phone || undefined}
          postal={isPostalRepair(job)}
          onRetrySms={async () => {
            setActionLoading(true)
            try {
              const response = await fetch('/api/sms/send', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
              })
              if (response.ok) {
                await loadJobData()
              }
            } catch (error) {
              console.error('Failed to retry SMS:', error)
            }
            setActionLoading(false)
          }}
        />
      </SlideUpPanel>

      {/* Slide-Up Panel: Payment Details */}
      <SlideUpPanel
        isOpen={!!paymentDetail}
        onClose={() => setPaymentDetail(null)}
        title="Payment Details"
        icon={<PoundSterling className="h-5 w-5 text-primary" />}
        minHeight="40vh"
      >
        {paymentDetail && (() => {
          const d = paymentDisplay(paymentDetail)
          const fmtWhen = (iso?: string | null) => iso
            ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
            : null
          return (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <p className="text-2xl font-black text-gray-900 dark:text-white">
                  £{(paymentDetail.amount_pence / 100).toFixed(2)}
                </p>
                <span className={`text-[10px] font-black uppercase px-2 py-1 rounded-lg ${d.badgeStyle}`}>{d.badgeLabel}</span>
              </div>

              {d.effectiveStatus === 'open' && (
                <p className="text-sm text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-3">
                  The customer pressed Pay but hasn't completed checkout — nothing has been taken.
                </p>
              )}
              {d.effectiveStatus === 'expired' && (
                <p className="text-sm text-gray-600 dark:text-gray-300 bg-gray-50 dark:bg-gray-700/50 border border-gray-200 dark:border-gray-700 rounded-lg p-3">
                  The checkout was opened but never completed — the link has since expired.
                </p>
              )}
              {d.effectiveStatus === 'failed' && (
                <p className="text-sm text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-3">
                  The payment attempt failed — no money was taken. The customer can try the link again.
                </p>
              )}

              <div>
                <p className="text-xs text-gray-500 dark:text-gray-400 mb-1 font-semibold">For</p>
                <p className="text-sm text-gray-900 dark:text-white">{d.kindLabel}</p>
                {paymentDetail.description && (
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{paymentDetail.description}</p>
                )}
              </div>

              {paymentDetail.customer_email && (
                <div>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mb-1 font-semibold">Paid by</p>
                  <p className="text-sm text-gray-900 dark:text-white break-all">{paymentDetail.customer_email}</p>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mb-1 font-semibold">Opened</p>
                  <p className="text-sm text-gray-900 dark:text-white">{fmtWhen(paymentDetail.created_at) || '—'}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mb-1 font-semibold">Paid</p>
                  <p className="text-sm text-gray-900 dark:text-white">{fmtWhen(paymentDetail.paid_at) || '—'}</p>
                </div>
              </div>
            </div>
          )
        })()}
      </SlideUpPanel>

      {/* Direct SMS Composer (from Message Customer button) */}
      {showSmsComposer && (
        <CustomSmsComposer
          job={job}
          onClose={() => setShowSmsComposer(false)}
          onSent={loadJobData}
        />
      )}

      {/* Slide-Up Panel: Follow Up Customer */}
      <SlideUpPanel
        isOpen={showDiagnosticFollowUp}
        onClose={() => setShowDiagnosticFollowUp(false)}
        title="Follow Up Customer"
        icon={<MessageCircle className="h-5 w-5 text-primary" />}
        minHeight="50vh"
      >
        <div className="space-y-3">
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Send a follow-up message to {job!.customer_name} about their diagnosis.
          </p>
          <button
            onClick={() => {
              const msg = `Hi ${getFirstName(job!.customer_name)}, we diagnosed your ${job!.device_make || 'device'} ${job!.device_model || ''} and sent a quote. Just checking you received it? Reply here if you'd like to go ahead or if you have any questions.`
              setDiagnosticSmsMessage(msg)
              setShowDiagnosticFollowUp(false)
            }}
            className="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-4 px-6 rounded-xl text-lg transition-all shadow-md active:scale-95 flex items-center justify-center gap-3"
          >
            <MessageCircle className="h-5 w-5" />
            <span>Send Reminder Text</span>
          </button>
          <button
            onClick={() => {
              setShowSmsComposer(true)
              setShowDiagnosticFollowUp(false)
            }}
            className="w-full bg-gray-600 hover:bg-gray-700 text-white font-bold py-4 px-6 rounded-xl text-lg transition-all shadow-md active:scale-95 flex items-center justify-center gap-3"
          >
            <MessageSquare className="h-5 w-5" />
            <span>Write Custom Message</span>
          </button>
          {!isPostalRepair(job) && <a
            href={`sms:${job!.customer_phone}`}
            className="w-full bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-900 dark:text-white font-bold py-4 px-6 rounded-xl text-lg transition-all shadow-md active:scale-95 flex items-center justify-center gap-3"
          >
            <Smartphone className="h-5 w-5" />
            <span>Open in Messages App</span>
          </a>}
        </div>
      </SlideUpPanel>

      {/* Slide-Up Panel: Customer Responded */}
      <SlideUpPanel
        isOpen={showDiagnosticResponse}
        onClose={() => setShowDiagnosticResponse(false)}
        title="Customer Responded"
        icon={<CheckCircle className="h-5 w-5 text-primary" />}
        minHeight="50vh"
      >
        <div className="space-y-3">
          <p className="text-sm text-gray-600 dark:text-gray-400">
            What did {job!.customer_name} say?
          </p>
          <button
            onClick={async () => {
              await fetch('/api/jobs/diagnostic-action', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ jobId: job!.id, action: 'agree' }),
              })
              setShowDiagnosticResponse(false)
              loadJobData()
            }}
            className="w-full bg-green-600 hover:bg-green-700 text-white font-bold py-5 px-6 rounded-xl text-lg transition-all shadow-md active:scale-95 flex items-center justify-center gap-3"
          >
            <CheckCircle className="h-6 w-6" />
            <span>Yes — They Want to Proceed</span>
          </button>
          <button
            onClick={async () => {
              const reason = prompt('Why did they decline? (optional)')
              await fetch('/api/jobs/diagnostic-action', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ jobId: job!.id, action: 'decline', declinedReason: reason || '' }),
              })
              setShowDiagnosticResponse(false)
              loadJobData()
            }}
            className="w-full bg-red-600 hover:bg-red-700 text-white font-bold py-5 px-6 rounded-xl text-lg transition-all shadow-md active:scale-95 flex items-center justify-center gap-3"
          >
            <XCircle className="h-6 w-6" />
            <span>No — They Declined</span>
          </button>
          <button
            onClick={() => {
              setShowSmsComposer(true)
              setShowDiagnosticResponse(false)
            }}
            className="w-full bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-900 dark:text-white font-bold py-4 px-6 rounded-xl text-lg transition-all shadow-md active:scale-95 flex items-center justify-center gap-3"
          >
            <MessageSquare className="h-5 w-5" />
            <span>They Had Questions — Reply</span>
          </button>
        </div>
      </SlideUpPanel>

      {/* Diagnostic Report SMS Composer */}
      {diagnosticSmsMessage && (
        <CustomSmsComposer
          job={job}
          initialMessage={diagnosticSmsMessage}
          onClose={() => setDiagnosticSmsMessage(null)}
          onSent={loadJobData}
        />
      )}

      {/* Status Update SMS Composer */}
      {statusUpdateSmsMessage && (
        <CustomSmsComposer
          job={job}
          initialMessage={statusUpdateSmsMessage}
          onClose={() => setStatusUpdateSmsMessage(null)}
          onSent={loadJobData}
        />
      )}

      {/* Price Setter Modal */}
      {showPriceModal && (
        <PriceSetterModal
          jobId={job!.id}
          currentPrice={job!.price_total}
          paymentReceived={job.payment_received}
          depositRequired={job!.deposit_required}
          depositReceived={job!.deposit_received}
          depositAmount={job!.deposit_amount}
          paidSoFar={paidSoFar}
          balanceDue={balanceDue}
          onClose={() => setShowPriceModal(false)}
          onSaved={loadJobData}
        />
      )}

      {/* Quick Actions Modal (status changes) */}
      {showQuickActions && (
        <QuickActionsModal
            source={job?.source}
          jobRef={job!.job_ref}
          deviceInfo={`${job!.device_make} ${job!.device_model}`}
          currentStatus={job!.status}
          onSelectStatus={(status) => {
            setShowQuickActions(false)
            if (isPostalRepair(job) && status === 'DELAYED') void handleManualStatusChange(status)
            else void handleWorkflowStatusChange(status)
          }}
          onDelete={async () => {
            setShowQuickActions(false)
            setActionLoading(true)
            // Release any enquiry converted into this job — otherwise it
            // stays marked "booked in" pointing at a job that no longer
            // exists and can't be booked again.
            await supabase.from('enquiries')
              .update({
                status: 'approved',
                converted_job_id: null,
                converted_to_job: false,
                converted_at: null,
                updated_at: new Date().toISOString(),
              })
              .eq('converted_job_id', job!.id)
            await supabase.from('job_events').delete().eq('job_id', job!.id)
            await supabase.from('sms_logs').delete().eq('job_id', job!.id)
            await supabase.from('email_logs').delete().eq('job_id', job!.id)
            await supabase.from('notifications').delete().eq('job_id', job!.id)
            await supabase.from('jobs').delete().eq('id', job!.id)
            router.push('/app/jobs')
          }}
          onClose={() => setShowQuickActions(false)}
        />
      )}

      {/* Customer Management Slide-Up (long-press on review button) */}
      {showReviewReason && (
        <SlideUpPanel
          isOpen={showReviewReason}
          onClose={() => setShowReviewReason(false)}
          title="Customer Management"
          icon={<Star className="h-5 w-5 text-primary" />}
        >
          <CustomerFlagControls job={job} onUpdate={() => { loadJobData(); setShowReviewReason(false) }} />
        </SlideUpPanel>
      )}

      {/* Review Platforms Slide-Up */}
      <ReviewPlatformControls
        job={job}
        isOpen={showReviewPlatforms}
        onClose={() => setShowReviewPlatforms(false)}
        onUpdate={loadJobData}
      />
    </div>
  )
}
