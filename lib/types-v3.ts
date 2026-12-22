// Updated types to match aligned schema with quote_requests
import type { DiagnosticStage } from './advanced-diagnostics'

export type JobStatus =
  | 'QUOTE_REQUESTED'
  | 'QUOTE_APPROVED'
  | 'AWAITING_DEVICE'
  | 'DROPPED_OFF'
  | 'RECEIVED'
  | 'DIAGNOSTIC'
  | 'AWAITING_CUSTOMER'
  | 'AWAITING_DEPOSIT'
  | 'PARTS_ORDERED'
  | 'PARTS_ARRIVED'
  | 'AWAITING_WORKSHOP'
  | 'IN_REPAIR'
  | 'DELAYED'
  | 'READY_TO_COLLECT'
  | 'IN_STORAGE'
  | 'COLLECTED'
  | 'COMPLETED'
  | 'CANCELLED'

export type JobType = 'repair' | 'sell'

export interface AdditionalIssue {
  issue: string
  description?: string
  // Fields used when additional issues come from enquiry conversion
  // (additional_repairs stored as { repair, display_name, price })
  repair?: string
  display_name?: string
  price?: number
}

export interface Job {
  id: string
  job_ref: string
  
  // Customer details
  customer_name: string
  customer_phone: string | null
  customer_email?: string | null
  
  // Device details
  device_make: string
  device_model: string
  device_colour?: string | null
  issue: string
  description?: string | null
  additional_issues: AdditionalIssue[]
  device_password?: string | null
  password_not_applicable?: boolean
  
  // Type & source
  type: JobType
  source?: string | null
  page?: string | null
  
  // Status & pricing
  status: JobStatus
  quoted_price?: number | null
  price_total: number
  quoted_at?: string | null
  quote_approved_at?: string | null
  
  // Status reasons
  delay_reason?: string | null
  delay_notes?: string | null
  cancellation_reason?: string | null
  cancellation_notes?: string | null
  customer_notes?: string | null
  diagnostic_report?: string | null
  diagnosis_notes?: string | null
  diagnosis_sent_at?: string | null
  advanced_diagnostic_started_at?: string | null
  advanced_diagnostic_stage?: DiagnosticStage | null
  advanced_diagnostic_review_by?: string | null
  diagnostic_stop_requested_at?: string | null
  repair_agreed_at?: string | null
  repair_declined_at?: string | null
  repair_declined_reason?: string | null
  
  // Parts & deposit
  requires_parts_order: boolean
  parts_required: boolean
  deposit_required: boolean
  deposit_amount?: number | null
  deposit_received: boolean
  payment_received?: boolean
  
  // Device possession tracking
  device_in_shop: boolean
  
  // Tracking
  tracking_token: string
  short_token?: string | null
  
  // Onboarding
  onboarding_completed?: boolean
  customer_signature?: string | null
  terms_accepted?: boolean
  passcode_deletion_scheduled_at?: string | null
  
  // Priority & Customer Management
  collected_at?: string | null
  closed_at?: string | null
  priority_score?: number
  customer_flag?: 'sensitive' | 'awkward' | 'vip' | 'normal' | null
  customer_flag_notes?: string | null
  skip_review_request?: boolean
  repair_outcome?: 'repaired' | 'unrepaired' | null
  message_preference?: 'sms' | 'whatsapp' | null
  repair_type?: string | null
  device_type?: string | null
  is_warranty?: boolean
  linked_warranty_ticket_id?: string | null
  quick_intake?: boolean
  intake_reminder_sent_at?: string | null
  awaiting_device_followup_at?: string | null
  booking_keep_open_at?: string | null
  booking_keep_open_reason?: string | null
  
  // Multi-platform review tracking
  review_platforms_completed?: string[] | null
  last_review_platform_requested?: string | null
  review_link_opened_at?: string | null
  
  // Action-oriented enhancements
  status_changed_at?: string | null
  tracking_visit_started_at?: string | null
  tracking_link_expires_at?: string | null
  parts_ordered_at?: string | null
  parts_expected_at?: string | null
  parts_supplier?: string | null
  parts_tracking_number?: string | null
  parts_tracking_url?: string | null
  parts_reassurance_sms_sent_at?: string | null
  parts_tracking_carrier?: string | null
  parts_tracking_status?: string | null
  parts_tracking_last_event?: string | null
  parts_tracking_last_location?: string | null
  parts_tracking_updated_at?: string | null
  parts_tracking_eta?: string | null
  customer_arrived_at?: string | null
  
  // Post-collection SMS tracking (review request sent immediately)
  post_collection_sms_scheduled_at?: string | null
  post_collection_sms_sent_at?: string | null
  post_collection_sms_delivery_status?: string | null
  post_collection_sms_body?: string | null
  
  // Aftercare SMS tracking (sent 3 days after collection, includes review link)
  aftercare_sms_scheduled_at?: string | null
  aftercare_sms_sent_at?: string | null
  aftercare_sms_delivery_status?: string | null
  aftercare_sms_body?: string | null
  
  // Review reminder SMS tracking (sent 5 days after collection, only if no review clicked)
  review_reminder_sms_scheduled_at?: string | null
  review_reminder_sms_sent_at?: string | null
  review_reminder_sms_delivery_status?: string | null
  review_reminder_sms_body?: string | null
  
  // Collection reminder tracking (aligned to T&Cs: 30 days collect, 90 days dispose)
  collection_reminder_1_sent_at?: string | null  // Day 3
  collection_reminder_2_sent_at?: string | null  // Day 10
  collection_reminder_3_sent_at?: string | null  // Day 15
  collection_reminder_4_sent_at?: string | null  // Day 25
  collection_reminder_5_sent_at?: string | null  // Day 60 (in storage)
  collection_reminder_6_sent_at?: string | null  // Day 85 (final notice)
  storage_moved_at?: string | null               // Day 30
  disposal_flagged_at?: string | null             // Day 90
  
  // Relationships
  conversation_id?: string | null
  customer_id?: string | null
  quote_request_id?: string | null
  
  // Timestamps
  created_at: string
  updated_at: string
}

export interface JobEvent {
  id: string
  job_id: string
  type: 'STATUS_CHANGE' | 'NOTE' | 'SYSTEM'
  message: string
  created_at: string
  created_by?: string | null
}

export interface SMSTemplate {
  id: string
  key: string
  body: string
  is_active: boolean
  updated_at: string
}

export interface SMSLog {
  id: string
  job_id: string
  template_key?: string | null
  body_rendered: string
  status: 'PENDING' | 'SENT' | 'FAILED'
  sent_at?: string | null
  error_message?: string | null
  created_at: string
}

export interface EmailLog {
  id: string
  job_id: string
  template_key?: string | null
  subject: string
  body_html: string
  body_text?: string | null
  recipient_email: string
  status: 'PENDING' | 'SENT' | 'FAILED'
  sent_at?: string | null
  error_message?: string | null
  resend_id?: string | null
  created_at: string
}

export interface Notification {
  id: string
  type: string
  title: string
  body: string
  job_id?: string | null
  is_read: boolean
  created_at: string
}

export interface PushSubscription {
  id: string
  user_id: string
  endpoint: string
  p256dh: string
  auth: string
  created_at: string
  updated_at: string
}

export interface Database {
  public: {
    Tables: {
      jobs: {
        Row: Job
        Insert: Omit<Job, 'id' | 'job_ref' | 'tracking_token' | 'created_at' | 'updated_at'>
        Update: Partial<Omit<Job, 'id' | 'job_ref' | 'tracking_token' | 'created_at'>>
      }
      job_events: {
        Row: JobEvent
        Insert: Omit<JobEvent, 'id' | 'created_at'>
        Update: Partial<Omit<JobEvent, 'id' | 'created_at'>>
      }
      sms_templates: {
        Row: SMSTemplate
        Insert: Omit<SMSTemplate, 'id' | 'updated_at'>
        Update: Partial<Omit<SMSTemplate, 'id'>>
      }
      sms_logs: {
        Row: SMSLog
        Insert: Omit<SMSLog, 'id' | 'created_at'>
        Update: Partial<Omit<SMSLog, 'id' | 'created_at'>>
      }
      notifications: {
        Row: Notification
        Insert: Omit<Notification, 'id' | 'created_at'>
        Update: Partial<Omit<Notification, 'id' | 'created_at'>>
      }
      push_subscriptions: {
        Row: PushSubscription
        Insert: Omit<PushSubscription, 'id' | 'created_at' | 'updated_at'>
        Update: Partial<Omit<PushSubscription, 'id' | 'created_at'>>
      }
    }
  }
}
