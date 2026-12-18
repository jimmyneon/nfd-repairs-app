'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase-browser'
import { Search, Home, Plus, Wrench, Briefcase, Code, MessageSquare, Mail, CheckCircle, Clock, ChevronDown, Send, ArrowRight, Phone, X, Stethoscope, Eye, PoundSterling, Store, Monitor, Pencil, Trash2, CalendarCheck, Ban } from 'lucide-react'
import Link from 'next/link'
import { renderSmsTemplate, getFirstName, safeDeviceLabel } from '@/lib/sms-template'
import { pollAiCallStatus, describeAiCallStatus } from '@/lib/ai-call-status'
import { ENQUIRY_SEARCH_MAX_LENGTH, matchesEnquirySearch } from '@/lib/enquiry-search'
import { EnquiryView, compareEnquiries, enquiryNextStep, enquiryActionLabel, enquiryCategory, enquiryChannel, getEnquiryQueue, isEnquiryAccepted, isEnquiryConverted, isEnquiryFollowUp, isEnquiryQuoteNeeded, hasEnquiryQuoteBeenSent } from '@/lib/enquiry-inbox'
import EnquiryInboxList from '@/components/EnquiryInboxList'
import { enquiryTypeColour } from '@/components/enquiry-colours'
import SlideUpPanel from '@/components/SlideUpPanel'
import ConversationThread from '@/components/ConversationThread'

export const dynamic = 'force-dynamic'

interface Enquiry {
  id: string
  enquiry_ref: string
  enquiry_type: 'web_services' | 'home_services' | 'business' | 'repair_quote' | 'remote_support'
  customer_name: string
  customer_email: string | null
  customer_phone: string | null
  status: 'pending' | 'approved' | 'rejected' | 'more_info_requested' | 'converted'
  created_at: string
  project_type?: string
  sector?: string
  number_pages?: string
  goals?: string
  project_description?: string
  existing_website?: string
  existing_url?: string
  budget?: string
  timeline?: string
  service_type?: string
  address?: string
  address_type?: string
  preferred_date?: string
  preferred_time?: string
  description?: string
  help_type?: string
  other_detail?: string
  device_count?: string
  urgency?: string
  support_type?: string
  company?: string
  additional_info?: string | null
  device_category?: string
  device_make?: string
  device_model?: string
  device_colour?: string
  repair_type?: string
  screen_option?: string
  part_option?: string | null
  quoted_price?: number | null
  display_price?: string | null
  quote_type?: string
  issue_description?: string
  terms_accepted?: boolean
  proceed_with_repair?: boolean
  marketing_consent?: boolean
  intake_channel?: string | null
  quote_source?: string
  hesitation_reason?: string | null
  customer_budget?: number | null
  quote_sent_method?: string | null
  repair_reserved?: boolean
  part_reserved?: boolean
  part_status?: string | null
  converted_to_job?: boolean
  converted_job_id?: string | null
  preferred_contact_method?: string | null
  customer_notes?: string | null
  quote_valid_until?: string | null
  staff_notes?: string | null
  staff_response?: string | null
  dropoff_preference?: string | null
  dropoff_date?: string | null
  dropoff_note?: string | null
  dropoff_status?: string | null
  additional_repairs?: Array<{ repair: string; display_name: string; price: number }> | null
  staff_review_requested_at?: string | null
  staff_handled_at?: string | null
  customer_activity_at?: string | null
  quote_sent_at?: string | null
  responded_at?: string | null
  updated_at?: string | null
  commitment_type?: string | null
  planned_repair_date?: string | null
  reminder_at?: string | null
  reminder_sent_at?: string | null
  reminder_requested?: boolean
}

const STATUS_CONFIG: Record<string, { label: string; color: string; bg: string; text: string }> = {
  pending: { label: 'Quote Viewed', color: 'border-yellow-500', bg: 'bg-yellow-100 dark:bg-yellow-900/30', text: 'text-yellow-700 dark:text-yellow-400' },
  approved: { label: 'Approved', color: 'border-green-600', bg: 'bg-green-100 dark:bg-green-900/30', text: 'text-green-700 dark:text-green-400' },
  rejected: { label: 'Dismissed', color: 'border-gray-500', bg: 'bg-gray-100 dark:bg-gray-700', text: 'text-gray-700 dark:text-gray-300' },
  more_info_requested: { label: 'Info Sent', color: 'border-blue-600', bg: 'bg-blue-100 dark:bg-blue-900/30', text: 'text-blue-700 dark:text-blue-400' },
  converted: { label: 'Booked In', color: 'border-green-600', bg: 'bg-green-100 dark:bg-green-900/30', text: 'text-green-700 dark:text-green-400' },
  quote_viewed: { label: 'Viewed · No Action', color: 'border-yellow-500', bg: 'bg-yellow-100 dark:bg-yellow-900/30', text: 'text-yellow-700 dark:text-yellow-400' },
  quote_sent: { label: 'Quote Sent', color: 'border-blue-600', bg: 'bg-blue-100 dark:bg-blue-900/30', text: 'text-blue-700 dark:text-blue-400' },
  personalised_quote: { label: 'Quote Needed', color: 'border-purple-600', bg: 'bg-purple-100 dark:bg-purple-900/30', text: 'text-purple-700 dark:text-purple-400' },
  follow_up: { label: 'Follow-up', color: 'border-orange-500', bg: 'bg-orange-100 dark:bg-orange-900/30', text: 'text-orange-700 dark:text-orange-400' },
  accepted: { label: 'Accepted', color: 'border-green-600', bg: 'bg-green-100 dark:bg-green-900/30', text: 'text-green-700 dark:text-green-400' },
  booked: { label: 'Booked In', color: 'border-green-600', bg: 'bg-green-100 dark:bg-green-900/30', text: 'text-green-700 dark:text-green-400' },
}

const TYPE_CONFIG: Record<string, { label: string; icon: typeof Wrench; color: string; bg: string }> = {
  repair_quote: { label: 'Repair', icon: Wrench, color: 'text-green-600 dark:text-green-400', bg: 'bg-green-50 dark:bg-green-900/20' },
  business: { label: 'Business', icon: Briefcase, color: 'text-blue-600 dark:text-blue-400', bg: 'bg-blue-50 dark:bg-blue-900/20' },
  web_services: { label: 'Web', icon: Code, color: 'text-purple-600 dark:text-purple-400', bg: 'bg-purple-50 dark:bg-purple-900/20' },
  home_services: { label: 'Home', icon: Home, color: 'text-orange-600 dark:text-orange-400', bg: 'bg-orange-50 dark:bg-orange-900/20' },
  remote_support: { label: 'Remote', icon: Monitor, color: 'text-cyan-600 dark:text-cyan-400', bg: 'bg-cyan-50 dark:bg-cyan-900/20' },
}

function EnquiriesContent() {
  const [enquiries, setEnquiries] = useState<Enquiry[]>([])
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
  const [inboxView, setInboxView] = useState<EnquiryView>('inbox')
  const [reviewMessage, setReviewMessage] = useState('')
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [selectedEnquiry, setSelectedEnquiry] = useState<Enquiry | null>(null)
  const [showDetail, setShowDetail] = useState(false)
  // The job a converted enquiry points at — null while loading, 'missing'
  // when the linked job was deleted and the link is dangling.
  const [linkedJob, setLinkedJob] = useState<{ id: string; job_ref: string } | 'missing' | null>(null)
  const [releasingEnquiry, setReleasingEnquiry] = useState(false)
  const [responseText, setResponseText] = useState('')
  const [responding, setResponding] = useState(false)
  const [smsTemplates, setSmsTemplates] = useState<{key: string, body: string}[]>([])
  const [showTemplatePicker, setShowTemplatePicker] = useState(false)
  const [smsMessage, setSmsMessage] = useState('')
  const [sendingSms, setSendingSms] = useState(false)
  const [converting, setConverting] = useState(false)
  const [convertResult, setConvertResult] = useState<{
    job_id: string
    job_ref: string
    tracking_url: string
    fast_dropoff_url?: string | null
    status: string
    kind?: string
    stock_warnings?: string[]
    sms_sent: boolean
    sms_error?: string | null
    email_sent: boolean
    email_error?: string | null
    customer_notified: boolean
  } | null>(null)
  const [showMessageComposer, setShowMessageComposer] = useState(false)
  const [messageMethod, setMessageMethod] = useState<'sms' | 'email' | 'both'>('both')
  // Convert-to-job form state (In Stock / Need Parts / No Parts / Device Dropped Off)
  const [convertFormOpen, setConvertFormOpen] = useState<'in_stock' | 'parts_needed' | 'device_in_shop' | 'no_parts' | null>(null)
  const [convertEarliestDate, setConvertEarliestDate] = useState('')
  const [convertNotes, setConvertNotes] = useState('')
  const [convertPayLink, setConvertPayLink] = useState(true)
  // Personalised quote response panel state
  const [showQuoteForm, setShowQuoteForm] = useState(false)
  const [quotePrice, setQuotePrice] = useState('')
  const [quotePriceHigh, setQuotePriceHigh] = useState('')
  const [quotePersonalisedMsg, setQuotePersonalisedMsg] = useState('')
  const [quoteMethod, setQuoteMethod] = useState<'sms' | 'email' | 'both' | 'call' | 'sms_and_call'>('sms')
  const [quotePartStatus, setQuotePartStatus] = useState<'in_stock' | 'parts_needed' | 'no_parts'>('in_stock')
  const [sendingQuote, setSendingQuote] = useState(false)
  const [callingAiFollowup, setCallingAiFollowup] = useState(false)
  const [aiFollowupMsg, setAiFollowupMsg] = useState<string | null>(null)
  const [showAlexMessage, setShowAlexMessage] = useState(false)
  const [alexMessage, setAlexMessage] = useState('')
  const [alexPrice, setAlexPrice] = useState('')
  const [sendingAlexMessage, setSendingAlexMessage] = useState(false)
  const [sendingInspection, setSendingInspection] = useState(false)
  const [showDeclineForm, setShowDeclineForm] = useState(false)
  const [declineReason, setDeclineReason] = useState('')
  const [sendingDecline, setSendingDecline] = useState(false)
  const [sendingDropoff, setSendingDropoff] = useState(false)
  const [quoteResult, setQuoteResult] = useState<{ success: boolean; message: string } | null>(null)
  const [remoteSessionTime, setRemoteSessionTime] = useState('')
  const [schedulingRemote, setSchedulingRemote] = useState(false)
  const [remoteResult, setRemoteResult] = useState<{ success: boolean; message: string } | null>(null)
  // Long-press multi-select mode + edit/delete state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [bulkUpdating, setBulkUpdating] = useState(false)
  const [editingEnquiry, setEditingEnquiry] = useState<Enquiry | null>(null)
  const [editName, setEditName] = useState('')
  const [editPhone, setEditPhone] = useState('')
  const [editEmail, setEditEmail] = useState('')
  const [editStatus, setEditStatus] = useState('')
  const [editChannel, setEditChannel] = useState('unknown')
  const [editNotes, setEditNotes] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)
  const openedEnquiryRef = useRef<string | null>(null)
  const enquiryLoad = useRef({ sequence: 0 })
  const supabase = createClient() as any

  useEffect(() => {
    const loadState = enquiryLoad.current
    loadEnquiries()
    const subscription = supabase
      .channel('enquiries-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'enquiries' }, () => loadEnquiries())
      .subscribe()
    return () => {
      loadState.sequence++
      subscription.unsubscribe()
    }
  }, [])

  // Deep link: auto-open enquiry if ?ref= is in URL
  useEffect(() => {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const ref = params.get('ref')
    if (ref && openedEnquiryRef.current !== ref && enquiries.length > 0) {
      const found = enquiries.find(e => e.enquiry_ref === ref)
      if (found) {
        openedEnquiryRef.current = ref
        setSelectedEnquiry(found)
        setResponseText(found.staff_notes || '')
        setShowDetail(true)
      }
    }
  }, [enquiries])

  useEffect(() => {
    supabase
      .from('sms_templates')
      .select('key, body')
      .eq('is_active', true)
      .then(({ data }: any) => {
        if (data) setSmsTemplates(data)
      })
  }, [])

  useEffect(() => {
    setSelectedIds(new Set())
    setConfirmingDelete(false)
  }, [searchTerm, statusFilter, inboxView])

  useEffect(() => {
    if (!reviewMessage || /could not|failed/i.test(reviewMessage)) return
    const timer = setTimeout(() => setReviewMessage(''), 4000)
    return () => clearTimeout(timer)
  }, [reviewMessage])

  const loadEnquiries = async () => {
    const loadState = enquiryLoad.current
    const load = ++loadState.sequence
    const pageSize = 500
    const rows: Enquiry[] = []

    // The Data API caps rows per request. Include older enquiries in searches.
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await supabase
        .from('enquiries')
        .select('*')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(offset, offset + pageSize - 1)
      if (load !== loadState.sequence) return
      if (error || !data) {
        setLoadFailed(true)
        setLoading(false)
        return
      }
      rows.push(...data)
      if (data.length < pageSize) break
    }

    setEnquiries(rows)
    setSelectedEnquiry(current => current ? rows.find(e => e.id === current.id) || current : null)
    setLoadFailed(false)
    setLoading(false)
  }

  const handleDismissToggle = async (enquiry: Enquiry) => {
    if (isAccepted(enquiry) || isConverted(enquiry)) {
      alert('Accepted or booked enquiries cannot be dismissed.')
      return
    }
    if (bulkUpdating) return
    setBulkUpdating(true)
    const nextStatus = enquiry.status === 'rejected' ? 'pending' : 'rejected'
    let query = supabase.from('enquiries')
      .update({ status: nextStatus, staff_handled_at: null, ...(nextStatus === 'pending' ? { staff_review_requested_at: new Date().toISOString() } : {}), updated_at: new Date().toISOString() })
      .eq('id', enquiry.id)
    query = enquiry.updated_at ? query.eq('updated_at', enquiry.updated_at) : query.is('updated_at', null)
    const { data, error } = await query.select('*').maybeSingle()
    setBulkUpdating(false)
    if (error || !data) {
      setReviewMessage(error ? 'Could not update this enquiry. Please try again.' : 'This enquiry changed while you were viewing it. Please review the latest update.')
      loadEnquiries()
      return
    }
    setEnquiries(current => current.map(e => e.id === data.id ? data : e))
    setShowDetail(false)
    setSelectedEnquiry(null)
    setReviewMessage(nextStatus === 'rejected' ? 'Dismissed — moved to history.' : 'Restored — ready to review.')
    loadEnquiries()
  }

  const handleRespond = async () => {
    if (!selectedEnquiry || !responseText.trim()) return
    setResponding(true)
    const { error } = await supabase
      .from('enquiries')
      .update({ staff_notes: responseText, updated_at: new Date().toISOString() })
      .eq('id', selectedEnquiry.id)
    if (!error) {
      setShowDetail(false)
      setResponseText('')
      setSelectedEnquiry(null)
      loadEnquiries()
    } else {
      setReviewMessage('Could not save notes. Your changes are still here; please try again.')
    }
    setResponding(false)
  }

  const isConverted = isEnquiryConverted
  const isAccepted = isEnquiryAccepted
  const isFollowUp = isEnquiryFollowUp
  const hasQuoteBeenSent = hasEnquiryQuoteBeenSent

  // Day the customer hopes to bring the device in — structured columns when
  // present (add-enquiry-dropoff.sql), else parsed from the note the site
  // appends to issue_description ("Preferred drop-off: X.").
  const getDropoffLabel = (e: Enquiry): string | null => {
    const fmt = (d: Date) => d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
    if (e.dropoff_date) {
      const d = new Date(`${e.dropoff_date}T12:00:00`)
      if (!isNaN(d.getTime())) return fmt(d)
    }
    if (e.dropoff_preference === 'today' || e.dropoff_preference === 'tomorrow') {
      const base = e.created_at ? new Date(e.created_at) : new Date()
      if (e.dropoff_preference === 'tomorrow') base.setDate(base.getDate() + 1)
      return fmt(base)
    }
    if (e.dropoff_preference === 'alternative_time') return 'An alternative / out-of-hours time'
    const m = (e.issue_description || '').match(/Preferred drop-off:\s*(.+?)\./)
    return m ? m[1].trim() : null
  }

  // Contact channels this enquiry can actually be reached on — used to stop
  // offering "Text" to a customer who only gave an email (and vice versa).
  const getContactMethods = (e: Enquiry): Array<'sms' | 'email' | 'both'> => {
    const hasPhone = !!e.customer_phone?.trim()
    const hasEmail = !!e.customer_email?.trim()
    if (hasPhone && hasEmail) return ['sms', 'email', 'both']
    if (hasPhone) return ['sms']
    if (hasEmail) return ['email']
    return []
  }

  // The channel picker's selection may not exist on this enquiry (e.g. 'both'
  // carried over from another customer) — fall back to a real channel.
  const effectiveMessageMethod = (e: Enquiry): 'sms' | 'email' | 'both' | null => {
    const methods = getContactMethods(e)
    return methods.includes(messageMethod) ? messageMethod : (methods[0] ?? null)
  }
  // Whether staff can still send a personalised quote for this enquiry —
  // a repair_quote with no price set yet, not yet accepted/converted, and not
  // dismissed. The quote_sent_method being set just means the customer asked
  // to receive a quote — it does NOT mean staff have sent one. Includes
  // more_info_requested so a price can still be sent after an inspection or
  // info request has gone out.
  // Genuine/OEM parts are never shelf stock — they must be ordered in, so
  // "In Stock" is the wrong conversion even when an aftermarket twin exists.
  const needsSourcedPart = (e: Enquiry) =>
    /\b(genuine|original|oem)\b/i.test(`${e.part_option || ''} ${e.screen_option || ''}`)

  // The convert panel is a staff decision — allow it for any quoted repair
  // enquiry, not just ones the customer explicitly approved (e.g. a
  // "remind me later" customer can still be sent the deposit request).
  const canConvertToJob = (e: Enquiry) =>
    e.enquiry_type === 'repair_quote'
    && !isConverted(e)
    && e.status !== 'rejected'
    && (isAccepted(e) || Number(e.quoted_price) > 0)

  const canSendQuote = (e: Enquiry) =>
    e.enquiry_type === 'repair_quote'
    && !isConverted(e)
    && !isAccepted(e)
    && e.status !== 'rejected'
    && !e.quoted_price
  // A personalised quote that still needs staff action. Once staff respond
  // (status leaves 'pending' — e.g. inspection request sent, info requested)
  // it stops counting as "Quote Needed" even though no price was sent.
  const isPersonalisedQuoteNeeded = isEnquiryQuoteNeeded

  const getJourneyStage = (e: Enquiry): { key: string; label: string; detail: string } => {
    const key = isConverted(e) ? 'booked' : e.status === 'rejected' ? 'dismissed'
      : getEnquiryQueue(e) === 'history' ? 'handled' : isAccepted(e) ? 'accepted'
      : isFollowUp(e) ? 'follow_up' : isPersonalisedQuoteNeeded(e) ? 'personalised_quote'
      : e.status === 'more_info_requested' ? 'more_info_requested'
      : hasQuoteBeenSent(e) ? 'quote_sent'
      : e.enquiry_type !== 'repair_quote' ? enquiryCategory(e).key
      : e.quote_sent_method && e.quote_sent_method !== 'none' ? 'quote_check' : 'quote_viewed'
    return { key, label: enquiryActionLabel(e), detail: enquiryNextStep(e) }
  }
  const queueCounts = enquiries.reduce((counts, enquiry) => {
    counts[getEnquiryQueue(enquiry)]++
    return counts
  }, { inbox: 0, waiting: 0, history: 0 })
  const viewEnquiries = enquiries.filter(e => inboxView === 'all' || getEnquiryQueue(e) === inboxView)
  const categoryFilters = [
    ['phone_message', 'Phone messages'], ['phone_quote', 'Phone quotes'],
    ['personalised_quote', 'Personalised quotes'], ['quote', 'Repair quotes'],
    ['call_request', 'Call requests'], ['business', 'Messages'], ['web_services', 'Website projects'],
    ['home_services', 'Home services'], ['remote_support', 'Remote support'],
  ].map(([key, label]) => ({ key, label, count: viewEnquiries.filter(e => enquiryCategory(e).key === key).length })).filter(option => option.count || statusFilter === `category:${option.key}`)
  const channelFilters = [
    ['phone', 'Phone calls'], ['website', 'Website'], ['sms', 'Text messages'],
    ['email', 'Email'], ['unknown', 'Source not recorded'],
  ].map(([key, label]) => ({ key, label, count: viewEnquiries.filter(e => enquiryChannel(e).key === key).length })).filter(option => option.count || statusFilter === `channel:${option.key}`)

  const filteredEnquiries = useMemo(() => enquiries.filter(enquiry => {
    if (inboxView !== 'all' && getEnquiryQueue(enquiry) !== inboxView) return false
    if (searchTerm.trim() && !matchesEnquirySearch(enquiry, searchTerm)) return false
    if (statusFilter.startsWith('channel:')) return enquiryChannel(enquiry).key === statusFilter.slice(8)
    if (statusFilter.startsWith('category:')) return enquiryCategory(enquiry).key === statusFilter.slice(9)
    if (statusFilter === 'handled') return Boolean(enquiry.staff_handled_at)
    if (statusFilter !== 'all' && getJourneyStage(enquiry).key !== statusFilter) return false
    return true
  }).sort(compareEnquiries), [enquiries, inboxView, searchTerm, statusFilter])
  const visibleEnquiries = filteredEnquiries
  const changeView = (view: EnquiryView) => { setInboxView(view); setStatusFilter('all') }

  const getTileSummary = (e: Enquiry): string => {
    if (e.enquiry_type === 'repair_quote') return `${e.device_make || ''} ${e.device_model || ''}`.trim() || 'Repair quote'
    if (e.enquiry_type === 'remote_support') return e.device_make || 'Remote support'
    if (e.enquiry_type === 'business') return e.help_type || e.company || 'Business enquiry'
    if (e.enquiry_type === 'web_services') return e.project_type || 'Web project'
    return e.service_type || 'Home service'
  }

  const getStatusLabel = (e: Enquiry): string => {
    return getJourneyStage(e).label
  }

  const applySmsTemplate = (body: string) => {
    if (!selectedEnquiry) return
    const rendered = renderSmsTemplate(body, {
      first_name: getFirstName(selectedEnquiry.customer_name),
      customer_name: selectedEnquiry.customer_name,
      device_make: selectedEnquiry.device_make || '',
      device_model: safeDeviceLabel(selectedEnquiry.device_make, selectedEnquiry.device_model),
      device_summary: safeDeviceLabel(selectedEnquiry.device_make, selectedEnquiry.device_model),
      job_ref: selectedEnquiry.enquiry_ref,
    })
    setSmsMessage(rendered)
    setShowTemplatePicker(false)
  }

  const handleConvertToJob = async (stockStatus: 'in_stock' | 'parts_needed' | 'device_in_shop' | 'no_parts') => {
    if (!selectedEnquiry) return
    setConverting(true)
    try {
      const res = await fetch('/api/enquiries/convert-to-job', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enquiry_id: selectedEnquiry.id,
          stock_status: stockStatus,
          earliest_date: convertEarliestDate || null,
          staff_notes: convertNotes.trim() || null,
          send_pay_link: convertPayLink,
        }),
      })
      const data = await res.json()
      if (data.success) {
        setConvertResult({
          job_id: data.job_id,
          job_ref: data.job_ref,
          tracking_url: data.tracking_url,
          fast_dropoff_url: data.fast_dropoff_url || null,
          status: data.status,
          kind: stockStatus,
          stock_warnings: Array.isArray(data.stock_warnings) ? data.stock_warnings : [],
          sms_sent: data.sms_sent === true,
          sms_error: data.sms_error || null,
          email_sent: data.email_sent === true,
          email_error: data.email_error || null,
          customer_notified: data.customer_notified === true,
        })
        setConvertFormOpen(null)
        setConvertEarliestDate('')
        setConvertNotes('')
        loadEnquiries()
      } else {
        alert(data.error || 'Failed to convert enquiry')
      }
    } catch (e) {
      console.error('Conversion failed:', e)
      alert('Failed to convert enquiry to job')
    }
    setConverting(false)
  }

  const handleSendMessage = async () => {
    if (!selectedEnquiry || !smsMessage.trim()) return
    setSendingSms(true)
    try {
      const method = effectiveMessageMethod(selectedEnquiry)
      if (!method) return
      if ((method === 'sms' || method === 'both') && selectedEnquiry.customer_phone) {
        await fetch('/api/enquiries/send-sms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            enquiryId: selectedEnquiry.id,
            message: smsMessage.trim(),
            templateKey: 'ENQUIRY_CUSTOM',
          }),
        })
      }
      if (method === 'email' || method === 'both') {
        if (selectedEnquiry.customer_email) {
          await fetch('/api/email/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              to: selectedEnquiry.customer_email,
              subject: `New Forest Device Repairs - ${selectedEnquiry.device_make || ''} ${selectedEnquiry.device_model || ''}`,
              message: smsMessage.trim(),
              type: 'CUSTOM',
            }),
          })
        }
      }
      // Mark the enquiry as responded so it leaves the "needs action" lists.
      // Don't downgrade approved/converted enquiries that staff just messaged.
      if (selectedEnquiry.status === 'pending') {
        const now = new Date().toISOString()
        await supabase
          .from('enquiries')
          .update({ status: 'more_info_requested', responded_at: now, updated_at: now })
          .eq('id', selectedEnquiry.id)
        setSelectedEnquiry({ ...selectedEnquiry, status: 'more_info_requested', responded_at: now })
      }
      setSmsMessage('')
      setShowMessageComposer(false)
      loadEnquiries()
    } catch (e) {
      console.error('Failed to send message:', e)
    }
    setSendingSms(false)
  }

  const handleSendPersonalisedQuote = async () => {
    if (!selectedEnquiry) return
    const price = parseFloat(quotePrice)
    if (!price || price <= 0) {
      setQuoteResult({ success: false, message: 'Please enter a valid price.' })
      return
    }
    const priceHigh = quotePriceHigh ? parseFloat(quotePriceHigh) : null
    if (priceHigh !== null && priceHigh <= price) {
      setQuoteResult({ success: false, message: 'The high end of the range must be greater than the price.' })
      return
    }
    setSendingQuote(true)
    setQuoteResult(null)
    try {
      const res = await fetch('/api/enquiries/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enquiry_ref: selectedEnquiry.enquiry_ref,
          action: 'send_personalised_quote',
          data: {
            quoted_price: price,
            quoted_price_high: priceHigh,
            personalised_message: quotePersonalisedMsg.trim(),
            method: quoteMethod,
            part_status: quotePartStatus,
          },
        }),
      })
      const data = await res.json()
      if (data.success) {
        const priceDisplay = priceHigh !== null ? `£${price}-£${priceHigh}` : `£${price}`
        const callOnly = quoteMethod === 'call'
        const callFailed = Boolean(data.aiCallError) && !data.aiCallSid
        if (callOnly && callFailed) {
          // Call was blocked (out of hours / attempt cap) — nothing was sent.
          setQuoteResult({ success: false, message: data.aiCallError })
        } else {
          const viaLabel =
            quoteMethod === 'call' ? 'AI call'
            : quoteMethod === 'sms_and_call' ? 'text + AI call'
            : quoteMethod === 'both' ? 'text + email'
            : quoteMethod
          const warn = data.aiCallError && quoteMethod === 'sms_and_call'
            ? ` (AI call: ${data.aiCallError})`
            : ''
          setQuoteResult({
            success: true,
            message: `Quote of ${priceDisplay} sent to ${selectedEnquiry.customer_name} via ${viaLabel}.${warn}`,
          })
        }
        if (data.aiCallSid) {
          pollAiCallStatus(data.aiCallSid, (d) => {
            const label = describeAiCallStatus(d, selectedEnquiry.customer_name || 'the customer')
            if (label) setQuoteResult({ success: true, message: label })
          })
        }
        setQuotePrice('')
        setQuotePriceHigh('')
        setQuotePersonalisedMsg('')
        setShowQuoteForm(false)
        setSelectedEnquiry({ ...selectedEnquiry, quoted_price: price, display_price: priceDisplay, quote_type: 'personalised', quote_sent_method: quoteMethod })
        loadEnquiries()
      } else {
        setQuoteResult({ success: false, message: data.error || 'Failed to send quote.' })
      }
    } catch (e) {
      console.error('Failed to send personalised quote:', e)
      setQuoteResult({ success: false, message: 'Failed to send quote. Please try again.' })
    }
    setSendingQuote(false)
  }

  const handleSendInspection = async (variant: 'diagnostics' | 'quick_look' | 'unable_to_quote') => {
    if (!selectedEnquiry) return
    setSendingInspection(true)
    setQuoteResult(null)
    try {
      const res = await fetch('/api/enquiries/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enquiry_ref: selectedEnquiry.enquiry_ref,
          action: 'send_needs_inspection',
          data: { variant, method: quoteMethod },
        }),
      })
      const data = await res.json()
      if (data.success) {
        const labels: Record<string, string> = {
          diagnostics: 'diagnostic request',
          quick_look: 'quick look request',
          unable_to_quote: 'inspection request',
        }
        setQuoteResult({ success: true, message: `${labels[variant] || 'Request'} sent to ${selectedEnquiry.customer_name}.` })
        setShowQuoteForm(false)
        setSelectedEnquiry({ ...selectedEnquiry, quote_sent_method: quoteMethod, status: 'more_info_requested' })
        loadEnquiries()
      } else {
        setQuoteResult({ success: false, message: data.error || 'Failed to send.' })
      }
    } catch (e) {
      console.error('Failed to send inspection request:', e)
      setQuoteResult({ success: false, message: 'Failed to send. Please try again.' })
    }
    setSendingInspection(false)
  }

  const handleDeclineEnquiry = async () => {
    if (!selectedEnquiry || !declineReason.trim()) return
    setSendingDecline(true)
    setQuoteResult(null)
    try {
      const res = await fetch('/api/enquiries/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enquiry_ref: selectedEnquiry.enquiry_ref,
          action: 'decline_enquiry',
          // Always text + email so the decline definitely reaches them.
          data: { reason: declineReason.trim(), method: 'both' },
        }),
      })
      const data = await res.json()
      if (data.success) {
        setQuoteResult({ success: true, message: `Decline message sent to ${selectedEnquiry.customer_name} — enquiry dismissed.` })
        setShowDeclineForm(false)
        setDeclineReason('')
        setSelectedEnquiry({ ...selectedEnquiry, status: 'rejected' })
        loadEnquiries()
      } else {
        setQuoteResult({ success: false, message: data.error || 'Failed to send.' })
      }
    } catch (e) {
      console.error('Failed to send decline:', e)
      setQuoteResult({ success: false, message: 'Failed to send. Please try again.' })
    }
    setSendingDecline(false)
  }

  const handleDropoffResponse = async (confirmed: boolean) => {
    if (!selectedEnquiry) return
    setSendingDropoff(true)
    try {
      const res = await fetch('/api/enquiries/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enquiry_ref: selectedEnquiry.enquiry_ref,
          action: confirmed ? 'confirm_dropoff' : 'decline_dropoff',
          data: { day_label: getDropoffLabel(selectedEnquiry) },
        }),
      })
      const data = await res.json()
      if (data.success) {
        setSelectedEnquiry({ ...selectedEnquiry, dropoff_status: confirmed ? 'confirmed' : 'alternative_suggested' })
        loadEnquiries()
      } else {
        alert(data.error || 'Failed to send. Please try again.')
      }
    } catch (e) {
      console.error('Failed to send drop-off response:', e)
      alert('Failed to send. Please try again.')
    }
    setSendingDropoff(false)
  }

  const handleScheduleRemoteSession = async () => {
    if (!selectedEnquiry) return
    if (!remoteSessionTime.trim()) {
      setRemoteResult({ success: false, message: 'Please enter a time for the session.' })
      return
    }
    setSchedulingRemote(true)
    setRemoteResult(null)
    try {
      const res = await fetch('/api/enquiries/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enquiry_ref: selectedEnquiry.enquiry_ref,
          action: 'schedule_remote_session',
          data: { session_time: remoteSessionTime.trim() },
        }),
      })
      const data = await res.json()
      if (data.success) {
        setRemoteResult({ success: true, message: `Session scheduled for ${remoteSessionTime.trim()}. SMS and email sent to ${selectedEnquiry.customer_name}.` })
        setRemoteSessionTime('')
        setSelectedEnquiry({ ...selectedEnquiry, status: 'more_info_requested', staff_notes: `Remote session scheduled: ${remoteSessionTime.trim()}` })
        loadEnquiries()
      } else {
        setRemoteResult({ success: false, message: data.error || 'Failed to schedule session.' })
      }
    } catch (e) {
      console.error('Failed to schedule remote session:', e)
      setRemoteResult({ success: false, message: 'Failed to schedule. Please try again.' })
    }
    setSchedulingRemote(false)
  }

  const toggleSelected = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      if (next.size === 0) setConfirmingDelete(false)
      return next
    })
  }

  const handleMarkDealtWith = async (enquiriesToMark: Enquiry[], handled = true) => {
    if (bulkUpdating) return
    const eligible = enquiriesToMark.filter(e => !isConverted(e) && e.status !== 'rejected')
    if (!eligible.length) return
    // Accepted-but-unconverted enquiries are customers waiting to be booked
    // in — filing them to history leaves nobody looking at them.
    const awaiting = handled ? eligible.filter(e => isAccepted(e)) : []
    if (awaiting.length) {
      const names = awaiting.map(e => e.customer_name || 'a customer').join(', ')
      if (!window.confirm(
        `${names} ${awaiting.length === 1 ? 'has' : 'have'} accepted a quote and ${awaiting.length === 1 ? 'is' : 'are'} waiting to be booked in. ` +
        `Marking dealt with files the enquiry to history with no job and no message to them. Continue anyway?`
      )) return
    }
    setBulkUpdating(true)
    const now = new Date().toISOString()
    const results = await Promise.allSettled(eligible.map(async enquiry => {
      let query = supabase.from('enquiries')
        .update({ staff_handled_at: handled ? now : null, ...(!handled ? { staff_review_requested_at: now } : {}), updated_at: now })
        .eq('id', enquiry.id)
      // A new customer response must never be hidden by a stale staff click.
      query = enquiry.updated_at ? query.eq('updated_at', enquiry.updated_at) : query.is('updated_at', null)
      const { data, error } = await query.select('*').maybeSingle()
      if (error || !data) throw new Error(error?.message || 'Enquiry changed')
      return data as Enquiry
    }))
    const updated = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    const saved = new Map(updated.map(e => [e.id, e]))
    setEnquiries(current => current.map(e => saved.get(e.id) || e))
    setSelectedIds(current => current.size ? new Set(eligible.filter(e => !saved.has(e.id)).map(e => e.id)) : current)
    if (selectedEnquiry && saved.has(selectedEnquiry.id)) {
      setShowDetail(false)
      setSelectedEnquiry(null)
    }
    const failed = eligible.length - updated.length
    setReviewMessage(failed
      ? `${updated.length} updated; ${failed} could not be updated or have new activity. Review them and try again.`
      : handled ? 'Marked dealt with — moved to history.' : 'Returned for review.')
    setBulkUpdating(false)
    loadEnquiries()
  }

  const openEdit = (enquiry: Enquiry) => {
    setEditName(enquiry.customer_name || '')
    setEditPhone(enquiry.customer_phone || '')
    setEditEmail(enquiry.customer_email || '')
    setEditStatus(enquiry.status)
    setEditChannel(enquiryChannel(enquiry).key)
    setEditNotes(enquiry.staff_notes || '')
    setEditingEnquiry(enquiry)
  }

  const handleSaveEdit = async () => {
    if (!editingEnquiry) return
    setSavingEdit(true)
    const updatedFields = {
      customer_name: editName.trim() || editingEnquiry.customer_name,
      customer_phone: editPhone.trim() || null,
      customer_email: editEmail.trim() || null,
      status: editStatus || editingEnquiry.status,
      intake_channel: editChannel,
      staff_notes: editNotes.trim() || null,
      updated_at: new Date().toISOString(),
    }
    let query = supabase.from('enquiries').update(updatedFields).eq('id', editingEnquiry.id)
    query = editingEnquiry.updated_at ? query.eq('updated_at', editingEnquiry.updated_at) : query.is('updated_at', null)
    const { data, error } = await query.select('*').maybeSingle()
    setSavingEdit(false)
    if (error || !data) {
      alert('Could not save changes, or this enquiry has new activity. Reload it and try again.')
      loadEnquiries()
      return
    }
    setSelectedEnquiry(current => current?.id === editingEnquiry.id ? data as Enquiry : current)
    setEditingEnquiry(null)
    loadEnquiries()
  }

  const handleDeleteEnquiries = async () => {
    if (selectedIds.size === 0) return
    setDeleting(true)
    try {
      const res = await fetch('/api/enquiries/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enquiry_ids: Array.from(selectedIds) }),
      })
      const data = await res.json()
      if (data.success) {
        setSelectedIds(new Set())
        setConfirmingDelete(false)
        loadEnquiries()
      } else {
        alert(data.error || 'Failed to delete enquiries')
      }
    } catch (e) {
      console.error('Failed to delete enquiries:', e)
      alert('Failed to delete enquiries')
    }
    setDeleting(false)
  }

  const openDetail = (enquiry: Enquiry) => {
    setSelectedEnquiry(enquiry)
    setLinkedJob(null)
    if (enquiry.converted_job_id) {
      // Check the converted job still exists — a deleted job leaves the
      // enquiry stranded in history with nothing to show for it.
      supabase.from('jobs')
        .select('id, job_ref')
        .eq('id', enquiry.converted_job_id)
        .maybeSingle()
        .then(({ data }: any) => setLinkedJob(data || 'missing'))
    }
    setResponseText(enquiry.staff_notes || '')
    setConvertResult(null)
    setShowMessageComposer(false)
    setShowQuoteForm(false)
    setQuoteResult(null)
    setQuotePrice('')
    setQuotePriceHigh('')
    setQuotePersonalisedMsg('')
    setRemoteResult(null)
    setRemoteSessionTime('')
    setShowDetail(true)
  }

  // A converted enquiry whose job was deleted is stranded in history —
  // release it so it lands back in the inbox to be booked again.
  const releaseEnquiry = async () => {
    if (!selectedEnquiry) return
    setReleasingEnquiry(true)
    const { error } = await supabase
      .from('enquiries')
      .update({
        status: 'approved',
        converted_job_id: null,
        converted_to_job: false,
        converted_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', selectedEnquiry.id)
    setReleasingEnquiry(false)
    if (error) {
      alert('Could not release the enquiry — try again')
      return
    }
    setLinkedJob(null)
    setSelectedEnquiry({
      ...selectedEnquiry,
      status: 'approved',
      converted_job_id: null,
      converted_to_job: false,
    })
    loadEnquiries()
  }

  // Parse customer_notes which may be a plain string or a JSON array of
  // { type, message, timestamp, classification } objects (from SMS replies).
  const renderCustomerNotes = (notes: string | null): { type: string; message: string; timestamp?: string; classification?: string }[] | null => {
    if (!notes) return null
    try {
      const parsed = typeof notes === 'string' ? JSON.parse(notes) : notes
      if (Array.isArray(parsed)) return parsed
      // It's a JSON object but not an array — treat as a single plain-text note
      if (parsed && typeof parsed === 'object') return null
      return null
    } catch {
      // Not JSON — it's a plain string note
      return null
    }
  }

  const isJsonNotes = (notes: string | null): boolean => {
    if (!notes) return false
    try {
      const parsed = JSON.parse(notes)
      return Array.isArray(parsed)
    } catch {
      return false
    }
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      {/* Header */}
      <header className="bg-white dark:bg-gray-800 shadow-sm sticky top-0 z-10">
        <div className="px-4 py-3">
          <div className="flex items-center justify-between mb-3">
            <h1 className="text-xl font-bold text-gray-900 dark:text-white">Enquiries</h1>
            <div className="flex items-center gap-2">
              <Link href="/app/jobs" className="w-10 h-10 flex items-center justify-center rounded-xl hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors">
                <Home className="h-5 w-5 text-primary" />
              </Link>
              <Link href="/app/jobs/create" className="w-10 h-10 flex items-center justify-center rounded-xl hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors">
                <Plus className="h-5 w-5 text-primary" />
              </Link>
            </div>
          </div>

          {/* Search */}
          <div className="relative mb-3">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-5 w-5 text-gray-400" />
            <input
              type="text"
              aria-label="Search enquiries by name, phone, device, repair or reference"
              placeholder="Name, phone, device, repair or ref"
              maxLength={ENQUIRY_SEARCH_MAX_LENGTH}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full h-14 pl-10 pr-4 border border-gray-300 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
            />
          </div>

          <div className="flex gap-2" aria-label="Enquiry queues">
            {([
              ['inbox', 'To do', queueCounts.inbox],
              ['waiting', 'Waiting', queueCounts.waiting],
              ['history', 'History', queueCounts.history],
            ] as const).map(([view, label, count]) => (
              <button key={view} type="button" onClick={() => changeView(view)} aria-pressed={inboxView === view}
                className={`flex flex-1 min-w-0 items-center justify-center gap-1 rounded-lg px-2 py-2 text-xs sm:text-sm font-bold transition-colors ${inboxView === view ? 'bg-primary text-white' : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200'}`}>
                <span className="truncate">{label}</span><span className="shrink-0 opacity-75">{count}</span>
              </button>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs text-gray-600 dark:text-gray-300">Show{' '}
              <select aria-label="Filter enquiry stage" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}
                className="max-w-[140px] sm:max-w-none rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-700 p-2 text-sm">
                <option value="all">All in this view</option>
                <optgroup label="Incoming type">
                  {categoryFilters.map(option => <option key={option.key} value={`category:${option.key}`}>{option.label} ({option.count})</option>)}
                </optgroup>
                <optgroup label="Channel">
                  {channelFilters.map(option => <option key={option.key} value={`channel:${option.key}`}>{option.label} ({option.count})</option>)}
                </optgroup>
                {(inboxView === 'inbox' || inboxView === 'all') && <>
                <option value="accepted">Accepted — check stock</option>
                <option value="personalised_quote">Price needed</option>
                <option value="follow_up">Customer updates</option>
                <option value="quote_viewed">Repair quote requests</option>
                <option value="quote_check">Check quote delivery</option>
                </>}
                {(inboxView === 'waiting' || inboxView === 'all') && <>
                <option value="quote_sent">Quote sent</option>
                <option value="more_info_requested">Info sent</option>
                </>}
                {(inboxView === 'history' || inboxView === 'all') && <>
                <option value="handled">Dealt with</option>
                <option value="dismissed">Dismissed</option>
                <option value="booked">Booked in</option>
                </>}
              </select>
            </label>
            <button type="button" onClick={() => changeView(inboxView === 'all' ? 'inbox' : 'all')}
              aria-label={inboxView === 'all' ? 'Return to outstanding enquiries' : 'Search all enquiries, including history'}
              aria-pressed={inboxView === 'all'}
              className="text-xs font-bold text-primary underline">
              {inboxView === 'all' ? 'Outstanding only' : 'Include history'}
            </button>
          </div>
        </div>
      </header>

      <main className={`mx-auto max-w-4xl p-4 ${selectedIds.size ? 'pb-40' : ''}`}>
        <div className="mb-3 flex items-center justify-between gap-2 text-xs text-gray-500 dark:text-gray-400">
          <span>{filteredEnquiries.length} {searchTerm ? 'matches' : 'enquiries'}</span>
          {reviewMessage ? <span role="status" className="flex min-w-0 items-center gap-1 text-primary">
            <span className="truncate">{reviewMessage}</span>
            <button type="button" aria-label="Dismiss enquiry status" onClick={() => setReviewMessage('')} className="p-1"><X className="h-3 w-3" /></button>
          </span> : <span>{selectedIds.size ? `${selectedIds.size} selected` : 'Hold a tile to select'}</span>}
        </div>
        {loadFailed && <div role="alert" className="mb-4 text-sm text-red-700 dark:text-red-400">
          Could not load all enquiries. <button type="button" onClick={loadEnquiries} className="font-bold underline">Try again</button>
        </div>}
        {loading ? <div className="py-12 text-center"><div className="inline-block h-8 w-8 animate-spin rounded-full border-b-2 border-primary" /></div>
          : filteredEnquiries.length === 0 ? <div className="rounded-xl border border-dashed border-gray-300 dark:border-gray-700 py-12 text-center">
            <Mail className="mx-auto h-10 w-10 text-gray-300" />
            {!loadFailed && <p className="mt-3 text-gray-600 dark:text-gray-300">{searchTerm || statusFilter !== 'all' ? 'No matching enquiries in this view.' : inboxView === 'inbox' ? 'You’re up to date — nothing to deal with.' : 'No enquiries in this view.'}</p>}
          </div> : <>
            <EnquiryInboxList enquiries={visibleEnquiries} selectedIds={selectedIds} busy={bulkUpdating}
              onOpen={openDetail} onSelect={toggleSelected}
              summary={getTileSummary} stage={getStatusLabel} />
          </>}
      </main>

      {/* Multi-select action bar */}
      {selectedIds.size > 0 && (
        <div className="fixed bottom-0 inset-x-0 z-40 bg-white dark:bg-gray-800 border-t border-gray-200 dark:border-gray-700 shadow-lg">
          <div className="max-w-lg mx-auto p-3 space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-sm font-bold text-gray-900 dark:text-white">{selectedIds.size} selected</p>
              <div className="flex gap-3">
                <button
                  onClick={() => setSelectedIds(new Set(visibleEnquiries.map(e => e.id)))}
                  className="text-sm font-bold text-primary"
                >
                  Select all shown
                </button>
                <button
                  onClick={() => { setSelectedIds(new Set()); setConfirmingDelete(false) }}
                  className="text-sm font-bold text-gray-500 dark:text-gray-400"
                >
                  Cancel
                </button>
              </div>
            </div>
            <div className={`grid gap-2 ${selectedIds.size === 1 ? 'grid-cols-3' : 'grid-cols-2'}`}>
              <button
                onClick={() => handleMarkDealtWith(enquiries.filter(e => selectedIds.has(e.id)))}
                disabled={bulkUpdating}
                className="flex items-center justify-center gap-2 py-3 bg-green-600 text-white font-bold rounded-xl hover:bg-green-700 transition-colors active:scale-95 disabled:opacity-50 text-sm"
              >
                <CheckCircle className="h-4 w-4" /> {bulkUpdating ? 'Updating...' : 'Dealt With'}
              </button>
              {selectedIds.size === 1 && (
                <button
                  onClick={() => { const e = enquiries.find(x => selectedIds.has(x.id)); if (e) openEdit(e) }}
                  className="flex items-center justify-center gap-2 py-3 bg-blue-600 text-white font-bold rounded-xl hover:bg-blue-700 transition-colors active:scale-95 text-sm"
                >
                  <Pencil className="h-4 w-4" /> Edit
                </button>
              )}
              {!confirmingDelete ? (
                <button
                  onClick={() => setConfirmingDelete(true)}
                  className="flex items-center justify-center gap-2 py-3 bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-400 font-bold rounded-xl hover:bg-red-200 dark:hover:bg-red-900/50 transition-colors active:scale-95 text-sm"
                >
                  <Trash2 className="h-4 w-4" /> Delete
                </button>
              ) : (
                <button
                  onClick={handleDeleteEnquiries}
                  disabled={deleting}
                  className="flex items-center justify-center gap-2 py-3 bg-red-600 text-white font-bold rounded-xl hover:bg-red-700 transition-colors active:scale-95 disabled:opacity-50 text-sm"
                >
                  <Trash2 className="h-4 w-4" /> {deleting ? 'Deleting...' : `Confirm delete ${selectedIds.size}`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Edit enquiry modal */}
      {editingEnquiry && (
        <div
          className="fixed inset-0 z-40 flex items-end sm:items-center justify-center bg-black/50 p-4"
          onClick={() => setEditingEnquiry(null)}
        >
          <div
            className="w-full max-w-sm bg-white dark:bg-gray-800 rounded-2xl shadow-xl p-5 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-lg text-gray-900 dark:text-white">Edit Enquiry</h3>
              <button
                onClick={() => setEditingEnquiry(null)}
                className="p-1.5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-lg"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400 font-mono">{editingEnquiry.enquiry_ref}</p>

            <div>
              <label className="block text-xs font-bold text-gray-600 dark:text-gray-400 mb-1">Customer name</label>
              <input
                type="text"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-600 dark:text-gray-400 mb-1">Phone</label>
              <input
                type="tel"
                value={editPhone}
                onChange={(e) => setEditPhone(e.target.value)}
                className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-600 dark:text-gray-400 mb-1">Email</label>
              <input
                type="email"
                value={editEmail}
                onChange={(e) => setEditEmail(e.target.value)}
                className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-600 dark:text-gray-400 mb-1" htmlFor="enquiry-channel">Came in through</label>
              <select id="enquiry-channel" aria-label="Enquiry channel" value={editChannel} onChange={e => setEditChannel(e.target.value)}
                className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-primary">
                <option value="unknown">Source not recorded</option><option value="phone">Phone call</option><option value="website">Website</option><option value="sms">Text message</option><option value="email">Email</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-600 dark:text-gray-400 mb-1">Status</label>
              <select
                value={editStatus}
                onChange={(e) => setEditStatus(e.target.value)}
                className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="pending">Pending</option>
                <option value="approved">Approved</option>
                <option value="more_info_requested">Info Sent</option>
                <option value="converted">Booked In</option>
                <option value="rejected">Dismissed</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-600 dark:text-gray-400 mb-1">Staff notes</label>
              <textarea
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                rows={3}
                className="w-full px-3 py-2.5 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-primary resize-none"
              />
            </div>
            <button
              onClick={handleSaveEdit}
              disabled={savingEdit || !editName.trim()}
              className="w-full py-3 bg-primary text-white font-bold rounded-xl hover:bg-primary-dark transition-colors active:scale-95 disabled:opacity-50"
            >
              {savingEdit ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </div>
      )}

      {/* Detail Slide-Up Panel */}
      <SlideUpPanel
        isOpen={showDetail}
        onClose={() => { setShowDetail(false); setConvertResult(null); setShowMessageComposer(false) }}
        title={selectedEnquiry?.customer_name || 'Enquiry'}
        icon={<Mail className="h-5 w-5 text-primary" />}
      >
        {selectedEnquiry && (
          <div className="space-y-4">
            {/* Ref + date */}
            <div className="flex items-center justify-between">
              <span className="font-mono text-sm text-gray-500">{selectedEnquiry.enquiry_ref}</span>
              <span className="text-sm text-gray-500">{new Date(selectedEnquiry.created_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
            </div>

            <div className="rounded-xl bg-gray-50 dark:bg-gray-700/50 p-3">
              <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">{enquiryChannel(selectedEnquiry).label}{enquiryChannel(selectedEnquiry).inferred ? ' (from saved message)' : ''} · {enquiryCategory(selectedEnquiry).label}</p>
              <p className="text-sm font-bold text-gray-800 dark:text-gray-100">{enquiryNextStep(selectedEnquiry)}</p>
              {!isConverted(selectedEnquiry) && selectedEnquiry.status !== 'rejected' && <button type="button"
                disabled={bulkUpdating} onClick={() => handleMarkDealtWith([selectedEnquiry], !selectedEnquiry.staff_handled_at)}
                className="mt-2 rounded-lg bg-primary px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
                {selectedEnquiry.staff_handled_at ? 'Return to inbox' : 'Mark dealt with'}
              </button>}
            </div>

            {/* Status badge + price */}
            <div className="flex items-center gap-2 flex-wrap">
              {(() => {
                const stage = getJourneyStage(selectedEnquiry)
                return <span className={`px-3 py-1.5 rounded-lg text-sm font-bold text-white ${enquiryTypeColour(selectedEnquiry).background}`}>{stage.label}</span>
              })()}
              {selectedEnquiry.enquiry_type === 'repair_quote' && selectedEnquiry.quoted_price != null && (
                <span className="px-3 py-1.5 rounded-lg text-sm font-bold bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400">{selectedEnquiry.display_price || `£${selectedEnquiry.quoted_price}`}</span>
              )}
              {selectedEnquiry.repair_reserved && (
                <span className="px-3 py-1.5 rounded-lg text-sm font-bold bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400">Reserved</span>
              )}
            </div>

            {selectedEnquiry.enquiry_type === 'repair_quote' && (
              <div className="rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-900/20 p-4">
                <p className="text-xs font-bold uppercase tracking-wide text-blue-700 dark:text-blue-300 mb-1">Customer journey</p>
                <p className="font-bold text-blue-950 dark:text-blue-100">{getJourneyStage(selectedEnquiry).label}</p>
                <p className="text-sm text-blue-800 dark:text-blue-300 mt-1">{getJourneyStage(selectedEnquiry).detail}</p>
                <p className="text-xs text-blue-700/80 dark:text-blue-400 mt-2">
                  {enquiryChannel(selectedEnquiry).key === 'phone' ? 'Saved from a phone call. A price request does not mean the caller accepted the repair.' : 'A submitted quote request does not mean the customer accepted the repair.'}
                </p>
              </div>
            )}

            {/* Linked job — where the conversion landed (or a dangling link) */}
            {isConverted(selectedEnquiry) && !convertResult && (
              linkedJob === 'missing' || (!selectedEnquiry.converted_job_id && linkedJob === null) ? (
                <div className="rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 p-4">
                  <p className="font-bold text-red-800 dark:text-red-300 text-sm">
                    This enquiry says it's booked in, but the job it points to is gone — it was probably deleted.
                  </p>
                  <p className="text-xs text-red-700 dark:text-red-400 mt-1">
                    Release it to put it back in the inbox, then book it in again.
                  </p>
                  <button
                    onClick={releaseEnquiry}
                    disabled={releasingEnquiry}
                    className="mt-3 w-full py-2.5 rounded-xl bg-red-600 text-white font-bold text-sm disabled:opacity-50"
                  >
                    {releasingEnquiry ? 'Releasing…' : 'Release enquiry back to inbox'}
                  </button>
                </div>
              ) : linkedJob ? (
                <a
                  href={`/app/jobs/${linkedJob.id}`}
                  className="block rounded-xl border border-green-200 dark:border-green-800 bg-green-50 dark:bg-green-900/20 p-4"
                >
                  <p className="text-xs font-bold uppercase tracking-wide text-green-700 dark:text-green-300 mb-1">Booked in</p>
                  <p className="font-bold text-green-950 dark:text-green-100">
                    Job {linkedJob.job_ref} →
                  </p>
                </a>
              ) : null
            )}

            {/* Conversion success screen */}
            {convertResult ? (
              <div className="text-center py-6 space-y-4">
                <div className="w-16 h-16 bg-green-100 dark:bg-green-900/30 rounded-full flex items-center justify-center mx-auto">
                  <CheckCircle className="h-8 w-8 text-green-600 dark:text-green-400" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-gray-900 dark:text-white">Job Created!</h3>
                  <p className="text-sm text-gray-500 mt-1">Job ref: <span className="font-mono font-bold">{convertResult.job_ref}</span></p>
                  <p className="text-sm text-gray-500 mt-1">
                    {convertResult.status === 'AWAITING_DEPOSIT'
                      ? 'Parts required · awaiting £20 deposit'
                      : convertResult.kind === 'no_parts'
                        ? 'No parts needed · ready to book in'
                        : 'In stock · ready to book in'}
                  </p>
                  {(convertResult.stock_warnings?.length ?? 0) > 0 && (
                    <div className="mt-3 rounded-xl bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-700 px-4 py-3 text-left">
                      <p className="text-xs font-bold text-amber-700 dark:text-amber-300 mb-1">Stock heads-up</p>
                      {convertResult.stock_warnings!.map((w, i) => (
                        <p key={i} className="text-sm font-semibold text-amber-800 dark:text-amber-200">• {w}</p>
                      ))}
                    </div>
                  )}
                  <div className="mt-3 space-y-1">
                    {selectedEnquiry?.customer_email && (
                      convertResult.email_sent ? (
                        <p className="text-sm text-green-600 dark:text-green-400">Email confirmation sent successfully.</p>
                      ) : (
                        <p className="text-sm text-red-600 dark:text-red-400">
                          Email was not sent{convertResult.email_error ? `: ${convertResult.email_error}` : '.'}
                        </p>
                      )
                    )}
                    {selectedEnquiry?.customer_phone && (
                      convertResult.sms_sent ? (
                        <p className="text-sm text-green-600 dark:text-green-400">Text message sent successfully.</p>
                      ) : (
                        <p className="text-sm text-amber-600 dark:text-amber-400">
                          Text message was not sent{convertResult.sms_error ? `: ${convertResult.sms_error}` : '.'}
                        </p>
                      )
                    )}
                    {!convertResult.customer_notified && (
                      <p className="text-sm text-red-600 dark:text-red-400 font-semibold">
                        Job saved, but no customer notification was delivered.
                      </p>
                    )}
                  </div>
                </div>
                {convertResult.fast_dropoff_url && (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-900/20 p-4 text-left">
                    <p className="font-bold text-emerald-900 dark:text-emerald-200">⚡ Fast Drop-Off available</p>
                    <p className="text-sm text-emerald-800 dark:text-emerald-300 mt-1">The customer can complete the repair agreement before arriving, then simply hand over the device and go. If they do not, complete it with them in the shop as normal.</p>
                    <button
                      type="button"
                      onClick={() => navigator.clipboard.writeText(convertResult.fast_dropoff_url || '')}
                      className="mt-3 text-sm font-bold text-emerald-700 dark:text-emerald-300 underline"
                    >
                      Copy Fast Drop-Off link
                    </button>
                  </div>
                )}
                <div className="flex gap-3">
                  <Link
                    href={`/app/jobs/${convertResult.job_id}`}
                    className="flex-1 flex items-center justify-center gap-2 py-3 bg-green-600 text-white font-bold rounded-xl hover:bg-green-700 transition-colors active:scale-95"
                  >
                    <ArrowRight className="h-4 w-4" /> View Job
                  </Link>
                  <button
                    onClick={() => { setShowDetail(false); setConvertResult(null) }}
                    className="flex-1 py-3 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 font-bold rounded-xl hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors active:scale-95"
                  >
                    Close
                  </button>
                </div>
              </div>
            ) : showMessageComposer ? (
              /* Message composer */
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-bold text-gray-900 dark:text-white">Send Message</h3>
                  <button
                    onClick={() => setShowMessageComposer(false)}
                    className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>

                {/* Method selector — only channels the customer actually has */}
                {getContactMethods(selectedEnquiry).length > 0 && (
                <div className="flex gap-2">
                  {getContactMethods(selectedEnquiry).map((method) => (
                    <button
                      key={method}
                      onClick={() => setMessageMethod(method)}
                      className={`flex-1 py-2.5 rounded-lg text-sm font-bold transition-colors ${
                        effectiveMessageMethod(selectedEnquiry) === method
                          ? 'bg-primary text-white'
                          : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'
                      }`}
                    >
                      {method === 'sms' ? 'Text' : method === 'email' ? 'Email' : 'Both'}
                    </button>
                  ))}
                </div>
                )}

                {/* Template picker */}
                <div className="flex items-center justify-between">
                  <p className="text-sm font-bold text-gray-900 dark:text-white">Message</p>
                  <button
                    onClick={() => setShowTemplatePicker(!showTemplatePicker)}
                    className="text-xs font-bold text-primary hover:text-primary-dark"
                  >
                    {showTemplatePicker ? 'Hide' : 'Use Template'}
                  </button>
                </div>

                {showTemplatePicker && (
                  <div className="max-h-40 overflow-y-auto space-y-1">
                    {smsTemplates.map((tpl) => (
                      <button
                        key={tpl.key}
                        onClick={() => applySmsTemplate(tpl.body)}
                        className="w-full text-left p-2.5 bg-gray-50 dark:bg-gray-700/50 rounded-lg text-sm hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                      >
                        <span className="font-bold text-xs text-primary">{tpl.key}</span>
                        <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 truncate">{tpl.body}</p>
                      </button>
                    ))}
                  </div>
                )}

                <textarea
                  value={smsMessage}
                  onChange={(e) => setSmsMessage(e.target.value)}
                  placeholder="Type your message..."
                  className="w-full p-3 border border-gray-300 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                  rows={5}
                />

                <button
                  onClick={handleSendMessage}
                  disabled={sendingSms || !smsMessage.trim() || !effectiveMessageMethod(selectedEnquiry)}
                  className="w-full flex items-center justify-center gap-2 py-3 bg-primary text-white font-bold rounded-xl hover:bg-primary-dark transition-colors active:scale-95 disabled:opacity-50"
                >
                  <Send className="h-4 w-4" />
                  {sendingSms ? 'Sending...' : !effectiveMessageMethod(selectedEnquiry)
                    ? 'No Contact Method on File'
                    : `Send ${effectiveMessageMethod(selectedEnquiry) === 'both' ? 'Text + Email' : effectiveMessageMethod(selectedEnquiry) === 'sms' ? 'Text' : 'Email'}`}
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                {/* === PERSONALISED QUOTE RESPONSE PANEL === */}
                {/* Shown at the top so Send Quote is immediately visible without scrolling past the conversation */}
                {canSendQuote(selectedEnquiry) && !showQuoteForm && !quoteResult && (
                  <div className="space-y-3 pt-2">
                    <div className="p-3 rounded-xl bg-purple-100 dark:bg-purple-900/30 border-2 border-purple-500">
                      <p className="text-center text-sm font-bold text-purple-700 dark:text-purple-400">This needs a personalised quote</p>
                      <p className="text-center text-xs text-purple-600 dark:text-purple-500 mt-0.5">
                        {selectedEnquiry.preferred_contact_method === 'call'
                          ? '📞 Customer asked for a phone callback with their quote'
                          : 'Enter a price and send by text, email, or AI phone call'}
                      </p>
                    </div>
                    <button
                      onClick={() => {
                        if (selectedEnquiry.preferred_contact_method === 'call') {
                          setQuoteMethod('call')
                        }
                        setShowQuoteForm(true)
                      }}
                      className="w-full flex items-center justify-center gap-2 py-4 bg-purple-600 text-white font-bold rounded-xl hover:bg-purple-700 transition-colors active:scale-95"
                    >
                      <PoundSterling className="h-5 w-5" />
                      Send Quote
                    </button>
                    <div className="grid grid-cols-1 gap-2">
                      <button
                        onClick={() => handleSendInspection('diagnostics')}
                        disabled={sendingInspection}
                        className="flex items-center justify-center gap-2 py-3 bg-blue-600 text-white font-bold rounded-xl hover:bg-blue-700 transition-colors active:scale-95 disabled:opacity-50 text-sm"
                      >
                        <Stethoscope className="h-4 w-4" />
                        {sendingInspection ? 'Sending...' : 'Needs Diagnostics'}
                      </button>
                      <button
                        onClick={() => handleSendInspection('quick_look')}
                        disabled={sendingInspection}
                        className="flex items-center justify-center gap-2 py-3 bg-indigo-600 text-white font-bold rounded-xl hover:bg-indigo-700 transition-colors active:scale-95 disabled:opacity-50 text-sm"
                      >
                        <Eye className="h-4 w-4" />
                        {sendingInspection ? 'Sending...' : 'I\'ll Need a Quick Look'}
                      </button>
                      <button
                        onClick={() => handleSendInspection('unable_to_quote')}
                        disabled={sendingInspection}
                        className="flex items-center justify-center gap-2 py-3 bg-orange-600 text-white font-bold rounded-xl hover:bg-orange-700 transition-colors active:scale-95 disabled:opacity-50 text-sm"
                      >
                        <Wrench className="h-4 w-4" />
                        {sendingInspection ? 'Sending...' : 'Unable to Quote — Bring It In'}
                      </button>
                    </div>
                    <button
                      onClick={() => setShowDeclineForm(value => !value)}
                      className="w-full flex items-center justify-center gap-2 py-3 bg-white dark:bg-gray-800 border-2 border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 font-bold rounded-xl hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors active:scale-95 text-sm"
                    >
                      <Ban className="h-4 w-4" />
                      Can't Do This Repair
                    </button>
                    {showDeclineForm && (
                      <div className="space-y-2 p-3 rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800">
                        <p className="text-xs font-bold text-red-700 dark:text-red-400">Why can't we do it? — this reason is sent to the customer</p>
                        <textarea
                          value={declineReason}
                          onChange={e => setDeclineReason(e.target.value)}
                          placeholder="e.g. we can't get hold of a genuine Apple battery for this model"
                          rows={3}
                          className="w-full p-3 border border-red-200 dark:border-red-800 rounded-xl text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-500"
                        />
                        <p className="text-[11px] text-red-600 dark:text-red-400">Sends a polite decline by text + email and moves the enquiry to history.</p>
                        <button
                          onClick={handleDeclineEnquiry}
                          disabled={sendingDecline || !declineReason.trim()}
                          className="w-full py-3 bg-red-600 text-white font-bold rounded-xl hover:bg-red-700 transition-colors active:scale-95 disabled:opacity-50 text-sm"
                        >
                          {sendingDecline ? 'Sending...' : 'Send Decline Message'}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Personalised quote form */}
                {canSendQuote(selectedEnquiry) && showQuoteForm && !quoteResult && (
                  <div className="space-y-4 pt-2">
                    <div className="flex items-center justify-between">
                      <h3 className="text-lg font-bold text-gray-900 dark:text-white">Send Personalised Quote</h3>
                      <button
                        onClick={() => setShowQuoteForm(false)}
                        className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
                      >
                        <X className="h-5 w-5" />
                      </button>
                    </div>

                    {/* Price input — single price or range */}
                    <div>
                      <p className="text-sm font-bold text-gray-900 dark:text-white mb-1">Quote Price (£)</p>
                      <div className="flex items-center gap-2">
                        <div className="relative flex-1">
                          <span className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-500 font-bold">£</span>
                          <input
                            type="number"
                            inputMode="decimal"
                            step="0.01"
                            min="0"
                            value={quotePrice}
                            onChange={(e) => setQuotePrice(e.target.value)}
                            placeholder="0.00"
                            className="w-full h-14 pl-8 pr-4 border border-gray-300 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-purple-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-lg font-bold"
                          />
                        </div>
                        <span className="text-gray-400 font-bold text-lg">–</span>
                        <div className="relative flex-1">
                          <span className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-500 font-bold">£</span>
                          <input
                            type="number"
                            inputMode="decimal"
                            step="0.01"
                            min="0"
                            value={quotePriceHigh}
                            onChange={(e) => setQuotePriceHigh(e.target.value)}
                            placeholder="max (optional)"
                            className="w-full h-14 pl-8 pr-4 border border-gray-300 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-purple-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-lg font-bold"
                          />
                        </div>
                      </div>
                      <p className="text-xs text-gray-500 mt-1">Enter a single price, or a range (e.g. £39 – £75).</p>
                    </div>

                    {/* Personalised message */}
                    <div>
                      <p className="text-sm font-bold text-gray-900 dark:text-white mb-1">Personalised Message</p>
                      <p className="text-xs text-gray-500 mb-2">Included with the quote — explain repairability, conditions, what's needed, etc.</p>
                      <textarea
                        value={quotePersonalisedMsg}
                        onChange={(e) => setQuotePersonalisedMsg(e.target.value)}
                        placeholder="e.g. How repairable this is depends on the damage to the board. We'd also need a donor memory card to transfer the data onto..."
                        className="w-full p-3 border border-gray-300 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-purple-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                        rows={5}
                      />
                    </div>

                    {/* Parts stock — drives what Alex says after approval and whether a deposit text goes out */}
                    <div>
                      <p className="text-sm font-bold text-gray-900 dark:text-white mb-2">Parts</p>
                      <div className="grid grid-cols-3 gap-2">
                        <button
                          onClick={() => setQuotePartStatus('in_stock')}
                          className={`py-2.5 px-2 rounded-lg text-xs font-bold transition-colors ${
                            quotePartStatus === 'in_stock'
                              ? 'bg-green-600 text-white'
                              : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'
                          }`}
                        >
                          ✓ In stock — pop in anytime
                        </button>
                        <button
                          onClick={() => setQuotePartStatus('no_parts')}
                          className={`py-2.5 px-2 rounded-lg text-xs font-bold transition-colors ${
                            quotePartStatus === 'no_parts'
                              ? 'bg-teal-600 text-white'
                              : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'
                          }`}
                        >
                          🔧 No parts — service job
                        </button>
                        <button
                          onClick={() => setQuotePartStatus('parts_needed')}
                          className={`py-2.5 px-2 rounded-lg text-xs font-bold transition-colors ${
                            quotePartStatus === 'parts_needed'
                              ? 'bg-orange-600 text-white'
                              : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'
                          }`}
                        >
                          📦 Order in — £20 deposit
                        </button>
                      </div>
                      <p className="text-xs text-gray-500 mt-1">
                        {quotePartStatus === 'parts_needed'
                          ? 'If they approve on the call, Alex texts a £20 deposit link and the job is created awaiting deposit.'
                          : quotePartStatus === 'no_parts'
                            ? 'If they approve on the call, Alex tells them to pop in — convert it with No Parts so no deposit is asked for.'
                            : 'If they approve on the call, Alex tells them to pop in during opening hours.'}
                      </p>
                    </div>

                    {/* Send method */}
                    <div>
                      <p className="text-sm font-bold text-gray-900 dark:text-white mb-2">Send via</p>
                      <div className="grid grid-cols-3 gap-2">
                        {([
                          { key: 'sms', label: 'Text' },
                          { key: 'call', label: '📞 AI Call' },
                          { key: 'sms_and_call', label: 'Text + AI Call' },
                          { key: 'email', label: 'Email' },
                          { key: 'both', label: 'Text + Email' },
                        ] as const).map((m) => (
                          <button
                            key={m.key}
                            onClick={() => setQuoteMethod(m.key)}
                            className={`py-2.5 px-2 rounded-lg text-xs font-bold transition-colors ${
                              quoteMethod === m.key
                                ? 'bg-purple-600 text-white'
                                : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'
                            }`}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <button
                      onClick={handleSendPersonalisedQuote}
                      disabled={sendingQuote || !quotePrice}
                      className="w-full flex items-center justify-center gap-2 py-3 bg-purple-600 text-white font-bold rounded-xl hover:bg-purple-700 transition-colors active:scale-95 disabled:opacity-50"
                    >
                      {quoteMethod === 'call' ? <Phone className="h-4 w-4" /> : <Send className="h-4 w-4" />}
                      {sendingQuote
                        ? 'Sending Quote...'
                        : quoteMethod === 'call'
                          ? `AI Call with £${quotePrice || '0'}${quotePriceHigh ? '-£' + quotePriceHigh : ''} Quote`
                          : `Send £${quotePrice || '0'}${quotePriceHigh ? '-£' + quotePriceHigh : ''} Quote`}
                    </button>
                  </div>
                )}

                {/* Quote result */}
                {quoteResult && (
                  <div className={`rounded-xl p-4 text-center space-y-3 ${quoteResult.success ? 'bg-green-50 dark:bg-green-900/20 border-2 border-green-500' : 'bg-red-50 dark:bg-red-900/20 border-2 border-red-500'}`}>
                    <div className={`w-12 h-12 rounded-full flex items-center justify-center mx-auto ${quoteResult.success ? 'bg-green-100 dark:bg-green-900/40' : 'bg-red-100 dark:bg-red-900/40'}`}>
                      {quoteResult.success ? <CheckCircle className="h-6 w-6 text-green-600 dark:text-green-400" /> : <X className="h-6 w-6 text-red-600 dark:text-red-400" />}
                    </div>
                    <p className={`text-sm font-bold ${quoteResult.success ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400'}`}>{quoteResult.message}</p>
                    <button
                      onClick={() => { setQuoteResult(null); setShowQuoteForm(false) }}
                      className="w-full py-2.5 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 font-bold rounded-xl hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors text-sm"
                    >
                      Done
                    </button>
                  </div>
                )}

                {/* Repair details — compact */}
                {selectedEnquiry.enquiry_type === 'repair_quote' && (
                  <div className="bg-gray-50 dark:bg-gray-700/50 rounded-xl p-4 space-y-1.5">
                    <div className="text-sm text-gray-600 dark:text-gray-300 space-y-1">
                      <p className="text-base font-bold text-gray-900 dark:text-white">{selectedEnquiry.device_make} {selectedEnquiry.device_model}</p>
                      <p><span className="font-semibold">Repair:</span> {selectedEnquiry.repair_type}</p>
                      {selectedEnquiry.device_colour && <p><span className="font-semibold">Colour:</span> {selectedEnquiry.device_colour}</p>}
                      {selectedEnquiry.screen_option && <p><span className="font-semibold">Option:</span> {selectedEnquiry.screen_option}</p>}
                      {selectedEnquiry.part_option && selectedEnquiry.part_option !== selectedEnquiry.screen_option && <p><span className="font-semibold">Part:</span> {selectedEnquiry.part_option}</p>}
                      {needsSourcedPart(selectedEnquiry) && !isConverted(selectedEnquiry) && (
                        <p className="mt-1 rounded-lg bg-amber-50 px-2 py-1.5 text-xs font-semibold text-amber-800 dark:bg-amber-900/30 dark:text-amber-300">
                          ⚠️ Genuine/OEM part — not kept in stock. Source it, then use "Need Parts" below to request the deposit.
                        </p>
                      )}
                      {selectedEnquiry.quoted_price != null && <p><span className="font-semibold">Price:</span> {selectedEnquiry.display_price || `£${selectedEnquiry.quoted_price}`}</p>}
                      {selectedEnquiry.additional_repairs && selectedEnquiry.additional_repairs.length > 0 && (
                        <div className="mt-2 pt-2 border-t border-gray-200 dark:border-gray-600">
                          <p className="font-semibold">Also included:</p>
                          {selectedEnquiry.additional_repairs.map((r, i) => (
                            <p key={i} className="pl-2">{r.display_name || r.repair} — £{r.price}</p>
                          ))}
                          <p className="font-semibold mt-1">Total: £{(selectedEnquiry.quoted_price || 0) + selectedEnquiry.additional_repairs.reduce((s, r) => s + r.price, 0)}</p>
                        </div>
                      )}
                      {selectedEnquiry.quote_type && <p><span className="font-semibold">Type:</span> {selectedEnquiry.quote_type}</p>}
                      {selectedEnquiry.commitment_type === 'remind_later' && (
                        <div className="mt-2 pt-2 border-t border-indigo-200 dark:border-indigo-800 space-y-1">
                          <p className="font-semibold text-indigo-700 dark:text-indigo-400">Remind Me Later</p>
                          {selectedEnquiry.planned_repair_date && (
                            <p><span className="font-semibold">Target repair date:</span> {new Date(selectedEnquiry.planned_repair_date + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
                          )}
                          {selectedEnquiry.reminder_at && !selectedEnquiry.reminder_sent_at && (
                            <p><span className="font-semibold">Reminder due:</span> {new Date(selectedEnquiry.reminder_at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
                          )}
                          {selectedEnquiry.reminder_sent_at && (
                            <p className="text-green-600 dark:text-green-400"><span className="font-semibold">Reminder sent:</span> {new Date(selectedEnquiry.reminder_sent_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</p>
                          )}
                          <p className="text-xs text-gray-500 dark:text-gray-400">No booking, no deposit. Staff must check stock before booking in.</p>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Remote support details */}
                {selectedEnquiry.enquiry_type === 'remote_support' && (
                  <div className="bg-cyan-50 dark:bg-cyan-900/20 rounded-xl p-4 space-y-1.5">
                    <div className="text-sm text-gray-600 dark:text-gray-300 space-y-1">
                      <p className="text-base font-bold text-gray-900 dark:text-white"><i className="fas fa-desktop mr-1"></i> {selectedEnquiry.device_make || 'Remote support'}</p>
                      <p><span className="font-semibold">Problem:</span> {selectedEnquiry.issue_description || 'Not described'}</p>
                      {selectedEnquiry.additional_info && <p><span className="font-semibold">RustDesk ID:</span> <span className="font-mono">{selectedEnquiry.additional_info.replace('RustDesk ID: ', '')}</span></p>}
                      <p className="text-green-600 dark:text-green-400 font-semibold">£60 PAID</p>
                    </div>
                  </div>
                )}

                {/* Schedule remote session action */}
                {selectedEnquiry.enquiry_type === 'remote_support' && selectedEnquiry.status === 'pending' && (
                  <div className="bg-gray-50 dark:bg-gray-700/50 rounded-xl p-4 space-y-3">
                    <p className="font-semibold text-gray-900 dark:text-white text-sm">Schedule Remote Session</p>
                    <p className="text-xs text-gray-500 dark:text-gray-400">Enter a time for the session. The customer will receive an SMS and email with the time and instructions to keep their laptop on, awake, and unlocked.</p>
                    <input
                      type="text"
                      value={remoteSessionTime}
                      onChange={(e) => setRemoteSessionTime(e.target.value)}
                      placeholder="e.g. Today 2pm, Tomorrow 10am, Mon 15th at 11am"
                      className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
                    />
                    {remoteResult && (
                      <p className={`text-sm ${remoteResult.success ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                        {remoteResult.message}
                      </p>
                    )}
                    <button
                      onClick={handleScheduleRemoteSession}
                      disabled={schedulingRemote || !remoteSessionTime.trim()}
                      className="w-full flex items-center justify-center gap-2 py-3 bg-cyan-600 text-white font-bold rounded-xl hover:bg-cyan-700 transition-colors active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {schedulingRemote ? (
                        <><span className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full" /> Sending...</>
                      ) : (
                        <><Send className="h-4 w-4" /> Schedule & Notify Customer</>
                      )}
                    </button>
                  </div>
                )}

                {/* Customer info */}
                <div className="bg-gray-50 dark:bg-gray-700/50 rounded-xl p-4 space-y-1">
                  <div className="flex items-start justify-between gap-3">
                    <div className="text-sm text-gray-600 dark:text-gray-300 space-y-1">
                      <p><span className="font-semibold">Name:</span> {selectedEnquiry.customer_name}</p>
                      <p><span className="font-semibold">Phone:</span> {selectedEnquiry.customer_phone || '—'}</p>
                      {selectedEnquiry.customer_email && <p><span className="font-semibold">Email:</span> {selectedEnquiry.customer_email}</p>}
                    </div>
                    <button
                      onClick={() => openEdit(selectedEnquiry)}
                      className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-blue-700 dark:text-blue-300 bg-blue-100 dark:bg-blue-900/40 rounded-lg hover:bg-blue-200 dark:hover:bg-blue-900/60 transition-colors"
                    >
                      <Pencil className="h-3.5 w-3.5" /> Edit details
                    </button>
                  </div>
                </div>

                {/* Customer notes */}
                {selectedEnquiry.customer_notes && (
                  <div className="bg-blue-50 dark:bg-blue-900/20 rounded-xl p-3">
                    <p className="text-xs font-bold text-blue-900 dark:text-blue-300 mb-1">Customer Notes</p>
                    {isJsonNotes(selectedEnquiry.customer_notes) ? (
                      <div className="space-y-2">
                        {renderCustomerNotes(selectedEnquiry.customer_notes)!.map((note, i) => (
                          <div key={i} className="text-sm text-blue-800 dark:text-blue-400 border-l-2 border-blue-300 dark:border-blue-700 pl-2">
                            <p className="italic whitespace-pre-wrap">"{note.message}"</p>
                            <p className="text-[10px] text-blue-500 dark:text-blue-500 mt-0.5">
                              {note.timestamp ? new Date(note.timestamp).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''}
                              {note.classification ? ` · ${note.classification}` : ''}
                              {note.type === 'customer_sms' ? ' · SMS reply' : ''}
                            </p>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-sm text-blue-800 dark:text-blue-400 italic whitespace-pre-wrap">"{selectedEnquiry.customer_notes}"</p>
                    )}
                  </div>
                )}

                {/* Conversation thread — full SMS history with this customer */}
                {selectedEnquiry.customer_phone && (
                  <div>
                    <p className="text-xs font-bold text-gray-500 mb-2">Conversation</p>
                    <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-3 min-h-[200px]">
                      <ConversationThread
                        enquiryId={selectedEnquiry.id}
                        phone={selectedEnquiry.customer_phone || undefined}
                        refreshInterval={15000}
                      />
                    </div>
                  </div>
                )}

                {/* Issue description */}
                {selectedEnquiry.issue_description && (
                  <div>
                    <p className="text-xs font-bold text-gray-500 mb-1">Issue Description</p>
                    <p className="text-sm text-gray-600 dark:text-gray-300 bg-gray-50 dark:bg-gray-700/50 rounded-xl p-3 whitespace-pre-wrap">{selectedEnquiry.issue_description}</p>
                  </div>
                )}

                {/* Drop-off preference — confirm the customer's hoped-for day
                    or redirect them to opening hours */}
                {getDropoffLabel(selectedEnquiry) && (
                  <div className="rounded-xl border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-900/20 p-3">
                    <p className="text-sm text-sky-900 dark:text-sky-200">
                      <CalendarCheck className="inline h-4 w-4 mr-1 -mt-0.5" />
                      Customer hopes to bring it in: <span className="font-bold">{getDropoffLabel(selectedEnquiry)}</span>
                    </p>
                    {selectedEnquiry.dropoff_status === 'confirmed' ? (
                      <p className="text-xs font-bold text-green-700 dark:text-green-400 mt-2">✓ Confirmed — customer told that day works</p>
                    ) : selectedEnquiry.dropoff_status === 'alternative_suggested' ? (
                      <p className="text-xs font-bold text-amber-700 dark:text-amber-400 mt-2">Redirected — customer told to come during opening hours</p>
                    ) : (
                      <div className="grid grid-cols-2 gap-2 mt-2">
                        <button
                          onClick={() => handleDropoffResponse(true)}
                          disabled={sendingDropoff}
                          className="flex items-center justify-center gap-1.5 py-2.5 bg-green-600 text-white font-bold rounded-lg hover:bg-green-700 transition-colors active:scale-95 disabled:opacity-50 text-sm"
                        >
                          <CheckCircle className="h-4 w-4" />
                          {sendingDropoff ? 'Sending...' : 'Confirm Day'}
                        </button>
                        <button
                          onClick={() => handleDropoffResponse(false)}
                          disabled={sendingDropoff}
                          className="flex items-center justify-center gap-1.5 py-2.5 bg-amber-500 text-white font-bold rounded-lg hover:bg-amber-600 transition-colors active:scale-95 disabled:opacity-50 text-sm"
                        >
                          <Clock className="h-4 w-4" />
                          {sendingDropoff ? 'Sending...' : 'That Day Won\'t Work'}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* === MAIN ACTIONS === */}
                {selectedEnquiry.enquiry_type === 'repair_quote' && isAccepted(selectedEnquiry) && !isConverted(selectedEnquiry) && (
                  <div className="rounded-xl border border-green-200 bg-green-50 px-4 py-3 dark:border-green-800 dark:bg-green-900/20">
                    <p className="text-sm font-bold text-green-800 dark:text-green-300">
                      ✓ Customer confirmed they want this repair{selectedEnquiry.customer_activity_at
                        ? ` — ${new Date(selectedEnquiry.customer_activity_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
                        : ''}
                    </p>
                    <p className="text-xs text-green-700 dark:text-green-400 mt-0.5">They're waiting to be told when to come in — convert below to book the job and text them.</p>
                  </div>
                )}
                {canConvertToJob(selectedEnquiry) && (
                  <div className="space-y-3 pt-2">
                    <p className="text-center text-sm font-bold text-gray-700 dark:text-gray-300">Convert to job — what's the situation?</p>
                    {!isAccepted(selectedEnquiry) && (
                      <p className="text-center text-xs text-gray-500 dark:text-gray-400 -mt-1">
                        Customer hasn't confirmed yet — whichever option you pick will message them directly.
                      </p>
                    )}
                    {needsSourcedPart(selectedEnquiry) && (
                      <p className="text-center text-xs font-semibold text-amber-700 dark:text-amber-300 -mt-1">
                        ⚠️ Genuine/OEM part — not on the shelf. Use "Need Parts" to request the deposit.
                      </p>
                    )}

                    {/* When no form is open, show the three choice buttons */}
                    {!convertFormOpen && (
                      <>
                        <div className="grid grid-cols-1 gap-3">
                          <button
                            onClick={() => setConvertFormOpen('device_in_shop')}
                            disabled={converting}
                            className="flex items-center justify-center gap-3 py-4 bg-blue-600 text-white font-bold rounded-xl hover:bg-blue-700 transition-colors active:scale-95 disabled:opacity-50"
                          >
                            <Store className="h-5 w-5" />
                            <span className="text-sm">Device Dropped Off</span>
                            <span className="text-xs opacity-80">— Book in & send received message</span>
                          </button>
                        </div>
                        <div className="grid grid-cols-3 gap-3">
                          <button
                            onClick={() => setConvertFormOpen('in_stock')}
                            disabled={converting}
                            className="flex flex-col items-center justify-center gap-2 py-6 bg-green-600 text-white font-bold rounded-xl hover:bg-green-700 transition-colors active:scale-95 disabled:opacity-50"
                          >
                            <CheckCircle className="h-7 w-7" />
                            <span className="text-sm">In Stock</span>
                            <span className="text-xs opacity-80">Book in & message →</span>
                          </button>
                          <button
                            onClick={() => setConvertFormOpen('no_parts')}
                            disabled={converting}
                            className="flex flex-col items-center justify-center gap-2 py-6 bg-teal-600 text-white font-bold rounded-xl hover:bg-teal-700 transition-colors active:scale-95 disabled:opacity-50"
                          >
                            <Wrench className="h-7 w-7" />
                            <span className="text-sm">No Parts</span>
                            <span className="text-xs opacity-80">Service job — bring it in →</span>
                          </button>
                          <button
                            onClick={() => setConvertFormOpen('parts_needed')}
                            disabled={converting}
                            className="flex flex-col items-center justify-center gap-2 py-6 bg-yellow-500 text-white font-bold rounded-xl hover:bg-yellow-600 transition-colors active:scale-95 disabled:opacity-50"
                          >
                            <Clock className="h-7 w-7" />
                            <span className="text-sm">Need Parts</span>
                            <span className="text-xs opacity-80">Send deposit request →</span>
                          </button>
                        </div>
                      </>
                    )}

                    {/* Convert form — shown when a choice is made */}
                    {convertFormOpen && (
                      <div className="bg-gray-50 dark:bg-gray-700/50 rounded-xl p-4 space-y-4 border-2 border-gray-200 dark:border-gray-600">
                        <div className="flex items-center justify-between">
                          <p className="text-sm font-bold text-gray-700 dark:text-gray-300">
                            {convertFormOpen === 'in_stock' && '✅ In Stock — Book in & message'}
                            {convertFormOpen === 'no_parts' && '🔧 No Parts — service job, just bring it in'}
                            {convertFormOpen === 'parts_needed' && '⏳ Need Parts — Send deposit request'}
                            {convertFormOpen === 'device_in_shop' && '🏪 Device Dropped Off — Book in'}
                          </p>
                          <button
                            onClick={() => { setConvertFormOpen(null); setConvertEarliestDate(''); setConvertNotes('') }}
                            disabled={converting}
                            className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                          >
                            <X className="h-5 w-5" />
                          </button>
                        </div>

                        {/* Earliest date — most useful for Need Parts, but available for all */}
                        <div>
                          <label className="block text-xs font-bold text-gray-600 dark:text-gray-400 mb-1">
                            Expected availability <span className="font-normal opacity-60">(optional)</span>
                          </label>
                          <input
                            type="date"
                            value={convertEarliestDate}
                            onChange={(e) => setConvertEarliestDate(e.target.value)}
                            disabled={converting}
                            min={new Date().toISOString().split('T')[0]}
                            className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                          />
                          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                            {convertFormOpen === 'parts_needed'
                              ? 'Expected part arrival date — not a completion date.'
                              : 'Earliest repair start date — not a completion date.'}
                          </p>
                        </div>

                        {/* Additional notes */}
                        <div>
                          <label className="block text-xs font-bold text-gray-600 dark:text-gray-400 mb-1">
                            Additional info <span className="font-normal opacity-60">(optional — added to SMS)</span>
                          </label>
                          <textarea
                            value={convertNotes}
                            onChange={(e) => setConvertNotes(e.target.value)}
                            disabled={converting}
                            rows={3}
                            placeholder="e.g. We're waiting on a delivery, or pop in anytime between 10 and 4"
                            className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"
                          />
                        </div>

                        {(convertFormOpen === 'in_stock' || convertFormOpen === 'no_parts') && (
                          <label className="flex items-center gap-2.5 cursor-pointer text-sm">
                            <input
                              type="checkbox"
                              checked={convertPayLink}
                              onChange={(e) => setConvertPayLink(e.target.checked)}
                              disabled={converting}
                              className="w-4 h-4 rounded text-primary focus:ring-primary"
                            />
                            <span className="font-semibold text-gray-700 dark:text-gray-300">Include "pay online" card/Klarna link in the message</span>
                          </label>
                        )}

                        <div className="flex gap-2">
                          <button
                            onClick={() => handleConvertToJob(convertFormOpen)}
                            disabled={converting}
                            className="flex-1 flex items-center justify-center gap-2 py-3 bg-blue-600 text-white font-bold rounded-xl hover:bg-blue-700 transition-colors active:scale-95 disabled:opacity-50"
                          >
                            {converting ? (
                              <>
                                <div className="animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent" />
                                Converting...
                              </>
                            ) : (
                              <>
                                <Send className="h-4 w-4" />
                                Confirm & Send
                              </>
                            )}
                          </button>
                          <button
                            onClick={() => { setConvertFormOpen(null); setConvertEarliestDate(''); setConvertNotes('') }}
                            disabled={converting}
                            className="px-4 py-3 bg-gray-200 dark:bg-gray-600 text-gray-700 dark:text-gray-200 font-bold rounded-xl hover:bg-gray-300 dark:hover:bg-gray-500 transition-colors active:scale-95 disabled:opacity-50"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Message button — hidden when quote form/result is open */}
                {!showQuoteForm && !quoteResult && (
                <div className="space-y-2">
                  {selectedEnquiry.customer_phone && selectedEnquiry.enquiry_type === 'repair_quote' && !isAccepted(selectedEnquiry) && !isConverted(selectedEnquiry) && (
                    <button
                      onClick={async () => {
                        if (!selectedEnquiry.customer_phone) return
                        setCallingAiFollowup(true)
                        setAiFollowupMsg(null)
                        try {
                          const res = await fetch('/api/ai-desk/outbound-call', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                              to: selectedEnquiry.customer_phone,
                              purpose: 'quote_followup',
                              customerName: selectedEnquiry.customer_name,
                              device: `${selectedEnquiry.device_make || ''} ${selectedEnquiry.device_model || ''}`.trim() || 'your device',
                              repair: selectedEnquiry.repair_type || 'repair',
                              priceText: selectedEnquiry.display_price || (selectedEnquiry.quoted_price ? `£${selectedEnquiry.quoted_price}` : undefined),
                              notes: selectedEnquiry.staff_notes || undefined,
                              enquiryRef: selectedEnquiry.enquiry_ref,
                              partStatus: selectedEnquiry.part_status === 'parts_needed' ? 'parts_needed' : 'in_stock',
                            }),
                          })
                          const data = await res.json()
                          if (res.ok && data.ok) {
                            setAiFollowupMsg(`Alex is calling ${selectedEnquiry.customer_name} now...`)
                            if (data.callSid) {
                              pollAiCallStatus(data.callSid, (d) => {
                                const label = describeAiCallStatus(d, selectedEnquiry.customer_name || 'the customer')
                                if (label) setAiFollowupMsg(label)
                              })
                            }
                          } else {
                            setAiFollowupMsg(data.error || 'Could not start AI call.')
                          }
                        } catch {
                          setAiFollowupMsg('Could not reach AI Desk.')
                        }
                        setCallingAiFollowup(false)
                      }}
                      disabled={callingAiFollowup}
                      className="w-full flex items-center justify-center gap-2 py-3 bg-indigo-600 text-white font-bold rounded-xl hover:bg-indigo-700 transition-colors active:scale-95 disabled:opacity-50"
                    >
                      <Phone className="h-4 w-4" />
                      {callingAiFollowup ? 'Starting AI Call...' : 'Have Alex Call to Follow Up / Close Quote'}
                    </button>
                  )}
                  {aiFollowupMsg && (
                    <p className="text-xs font-semibold text-center text-indigo-700 dark:text-indigo-300">{aiFollowupMsg}</p>
                  )}
                  {selectedEnquiry.customer_phone && (
                  <button
                    onClick={() => setShowAlexMessage(!showAlexMessage)}
                    className="w-full flex items-center justify-center gap-2 py-3 bg-violet-100 dark:bg-violet-900/40 text-violet-700 dark:text-violet-300 font-bold rounded-xl hover:bg-violet-200 dark:hover:bg-violet-900/60 transition-colors active:scale-95"
                  >
                    <Phone className="h-4 w-4" /> Message from Alex (AI callback)
                  </button>
                  )}
                  {showAlexMessage && selectedEnquiry.customer_phone && (
                    <div className="space-y-2 p-3 bg-violet-50 dark:bg-violet-900/20 rounded-xl border border-violet-200 dark:border-violet-800">
                      <textarea
                        value={alexMessage}
                        onChange={(e) => setAlexMessage(e.target.value)}
                        placeholder="What should Alex tell them? e.g. 'Your part's arrived — you can pop in any time we're open.'"
                        rows={3}
                        className="w-full p-2.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 dark:text-gray-100"
                      />
                      <input
                        value={alexPrice}
                        onChange={(e) => setAlexPrice(e.target.value)}
                        placeholder="Price to mention (optional) e.g. £45"
                        inputMode="decimal"
                        className="w-full p-2.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 dark:text-gray-100"
                      />
                      <button
                        onClick={async () => {
                          if (!alexMessage.trim() || !selectedEnquiry.customer_phone) return
                          setSendingAlexMessage(true)
                          setAiFollowupMsg(null)
                          try {
                            const res = await fetch('/api/ai-desk/outbound-call', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({
                                to: selectedEnquiry.customer_phone,
                                purpose: 'callback_message',
                                customerName: selectedEnquiry.customer_name,
                                device: `${selectedEnquiry.device_make || ''} ${selectedEnquiry.device_model || ''}`.trim() || 'your device',
                                repair: selectedEnquiry.repair_type || 'repair',
                                message: alexMessage.trim(),
                                priceText: alexPrice.trim() || undefined,
                                enquiryRef: selectedEnquiry.enquiry_ref,
                              }),
                            })
                            const data = await res.json()
                            if (res.ok && data.ok) {
                              setAiFollowupMsg(`Alex is calling ${selectedEnquiry.customer_name} with your message...`)
                              setShowAlexMessage(false)
                              setAlexMessage('')
                              setAlexPrice('')
                              if (data.callSid) {
                                pollAiCallStatus(data.callSid, (d) => {
                                  const label = describeAiCallStatus(d, selectedEnquiry.customer_name || 'the customer')
                                  if (label) setAiFollowupMsg(label)
                                })
                              }
                            } else {
                              setAiFollowupMsg(data.error || 'Could not start AI call.')
                            }
                          } catch {
                            setAiFollowupMsg('Could not reach AI Desk.')
                          }
                          setSendingAlexMessage(false)
                        }}
                        disabled={sendingAlexMessage || !alexMessage.trim()}
                        className="w-full flex items-center justify-center gap-2 py-2.5 bg-violet-600 text-white font-bold rounded-lg hover:bg-violet-700 transition-colors active:scale-95 disabled:opacity-50"
                      >
                        {sendingAlexMessage ? 'Calling…' : 'Have Alex deliver it'}
                      </button>
                    </div>
                  )}
                  <button
                    onClick={() => setShowMessageComposer(true)}
                    className="w-full flex items-center justify-center gap-2 py-3 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 font-bold rounded-xl hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors active:scale-95"
                  >
                    <MessageSquare className="h-4 w-4" /> Message Customer
                  </button>
                </div>
                )}

                {!isAccepted(selectedEnquiry) && !isConverted(selectedEnquiry) && !showQuoteForm && !quoteResult && (
                  <button
                    onClick={() => handleDismissToggle(selectedEnquiry)}
                    className="w-full flex items-center justify-center gap-2 py-3 bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 font-bold rounded-xl hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors active:scale-95"
                  >
                    <X className="h-4 w-4" />
                    {selectedEnquiry.status === 'rejected' ? 'Restore Enquiry' : 'Dismiss Enquiry'}
                  </button>
                )}

                {/* Non-repair enquiry actions */}
                {selectedEnquiry.status === 'pending' && selectedEnquiry.enquiry_type !== 'repair_quote' && (
                  <div className="grid grid-cols-2 gap-3">
                    {selectedEnquiry.customer_phone && (
                      <a
                        href={`tel:${selectedEnquiry.customer_phone}`}
                        className="flex items-center justify-center gap-2 py-3 bg-blue-600 text-white font-bold rounded-xl hover:bg-blue-700 transition-colors active:scale-95"
                      >
                        <Phone className="h-4 w-4" /> Call
                      </a>
                    )}
                    <button
                      onClick={() => handleMarkDealtWith([selectedEnquiry])}
                      className="flex items-center justify-center gap-2 py-3 bg-green-600 text-white font-bold rounded-xl hover:bg-green-700 transition-colors active:scale-95"
                    >
                      <CheckCircle className="h-4 w-4" /> Mark Handled
                    </button>
                  </div>
                )}

                {/* Collapsible more details */}
                <details className="group">
                  <summary className="cursor-pointer text-sm font-bold text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 flex items-center gap-2 py-2">
                    <ChevronDown className="h-4 w-4 group-open:rotate-180 transition-transform" />
                    More Details
                  </summary>
                  <div className="mt-2 bg-gray-50 dark:bg-gray-700/50 rounded-xl p-4 space-y-1 text-sm text-gray-600 dark:text-gray-300">
                    {selectedEnquiry.terms_accepted !== undefined && <p><span className="font-semibold">Terms:</span> {selectedEnquiry.terms_accepted ? 'Yes' : 'No'}</p>}
                    {selectedEnquiry.marketing_consent !== undefined && <p><span className="font-semibold">Marketing:</span> {selectedEnquiry.marketing_consent ? 'Yes' : 'No'}</p>}
                    <p><span className="font-semibold">Channel:</span> {enquiryChannel(selectedEnquiry).label}{enquiryChannel(selectedEnquiry).inferred ? ' (from saved message)' : ''}</p>
                    {selectedEnquiry.quote_sent_method && selectedEnquiry.quote_sent_method !== 'none' && <p><span className="font-semibold">Quote requested by:</span> {selectedEnquiry.quote_sent_method === 'both' ? 'Text and email' : selectedEnquiry.quote_sent_method}</p>}
                    {selectedEnquiry.preferred_contact_method && <p><span className="font-semibold">Preferred contact:</span> {selectedEnquiry.preferred_contact_method}</p>}
                    {selectedEnquiry.additional_info && <p><span className="font-semibold">Additional info:</span> {selectedEnquiry.additional_info}</p>}
                    {selectedEnquiry.staff_notes && <p><span className="font-semibold">Staff notes:</span> {selectedEnquiry.staff_notes}</p>}
                    {selectedEnquiry.hesitation_reason && <p><span className="font-semibold">Hesitation:</span> {selectedEnquiry.hesitation_reason.replace(/_/g, ' ')}</p>}
                    {selectedEnquiry.customer_budget != null && <p><span className="font-semibold">Budget:</span> £{selectedEnquiry.customer_budget}</p>}
                  </div>
                </details>

                {/* Staff notes */}
                <div>
                  <textarea
                    value={responseText}
                    onChange={(e) => setResponseText(e.target.value)}
                    placeholder="Add staff notes..."
                    className="w-full p-3 border border-gray-300 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
                    rows={2}
                  />
                  <button
                    onClick={handleRespond}
                    disabled={responding || !responseText.trim()}
                    className="mt-2 w-full flex items-center justify-center gap-2 py-2.5 bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 font-bold rounded-xl hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors active:scale-95 disabled:opacity-50 text-sm"
                  >
                    <Send className="h-4 w-4" />
                    {responding ? 'Saving...' : 'Save Notes'}
                  </button>
                </div>
              </div>
            )}

          </div>
        )}
      </SlideUpPanel>
    </div>
  )
}

export default EnquiriesContent
