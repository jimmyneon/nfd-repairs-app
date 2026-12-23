import { JobStatus } from './types-v3'

export const JOB_STATUS_LABELS: Record<JobStatus, string> = {
  QUOTE_REQUESTED: 'Quote Requested',
  QUOTE_APPROVED: 'Approved',
  AWAITING_DEVICE: 'Awaiting Device',
  DROPPED_OFF: 'Dropped Off',
  RECEIVED: 'Received',
  DIAGNOSTIC: 'Diagnostic',
  AWAITING_CUSTOMER: 'Awaiting Customer',
  AWAITING_DEPOSIT: 'Awaiting Deposit',
  PARTS_ORDERED: 'Parts Ordered',
  PARTS_ARRIVED: 'Parts Arrived',
  AWAITING_WORKSHOP: 'Awaiting Workshop Time',
  IN_REPAIR: 'In Repair',
  DELAYED: 'Delayed',
  READY_TO_COLLECT: 'Ready to Collect',
  IN_STORAGE: 'In Storage',
  COLLECTED: 'Collected',
  POSTAL_DISPATCHED: 'Dispatched — awaiting delivery',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
}

export const JOB_STATUS_SHORT_LABELS: Record<JobStatus, string> = {
  QUOTE_REQUESTED: 'Quote',
  QUOTE_APPROVED: 'Approved',
  AWAITING_DEVICE: 'Waiting',
  DROPPED_OFF: 'Dropped',
  RECEIVED: 'Received',
  DIAGNOSTIC: 'Diag',
  AWAITING_CUSTOMER: 'Customer',
  AWAITING_DEPOSIT: 'Deposit',
  PARTS_ORDERED: 'Parts',
  PARTS_ARRIVED: 'Arrived',
  AWAITING_WORKSHOP: 'Workshop',
  IN_REPAIR: 'Repair',
  DELAYED: 'Delayed',
  READY_TO_COLLECT: 'Collect',
  IN_STORAGE: 'Storage',
  COLLECTED: 'Collected',
  POSTAL_DISPATCHED: 'Awaiting delivery',
  COMPLETED: 'Done',
  CANCELLED: 'Cancel',
}

export const JOB_STATUS_COLORS: Record<JobStatus, string> = {
  QUOTE_REQUESTED: 'bg-sky-600 text-white !text-white',
  QUOTE_APPROVED: 'bg-cyan-600 text-white !text-white',
  AWAITING_DEVICE: 'bg-teal-600 text-white !text-white',
  DROPPED_OFF: 'bg-blue-600 text-white !text-white',
  RECEIVED: 'bg-blue-700 text-white !text-white',
  DIAGNOSTIC: 'bg-indigo-600 text-white !text-white',
  AWAITING_CUSTOMER: 'bg-amber-600 text-white !text-white',
  AWAITING_DEPOSIT: 'bg-yellow-500 text-white !text-white',
  PARTS_ORDERED: 'bg-purple-600 text-white !text-white',
  PARTS_ARRIVED: 'bg-purple-700 text-white !text-white',
  AWAITING_WORKSHOP: 'bg-sky-700 text-white !text-white',
  IN_REPAIR: 'bg-orange-600 text-white !text-white',
  DELAYED: 'bg-red-600 text-white !text-white',
  READY_TO_COLLECT: 'bg-green-600 text-white !text-white',
  IN_STORAGE: 'bg-amber-700 text-white !text-white',
  COLLECTED: 'bg-green-700 text-white !text-white',
  POSTAL_DISPATCHED: 'bg-blue-700 text-white !text-white',
  COMPLETED: 'bg-gray-600 text-white !text-white',
  CANCELLED: 'bg-gray-800 text-white !text-white',
}

export const JOB_STATUS_BORDER_COLORS: Record<JobStatus, string> = {
  QUOTE_REQUESTED: 'border-sky-500',
  QUOTE_APPROVED: 'border-cyan-500',
  AWAITING_DEVICE: 'border-teal-500',
  DROPPED_OFF: 'border-blue-500',
  RECEIVED: 'border-blue-700',
  DIAGNOSTIC: 'border-indigo-500',
  AWAITING_CUSTOMER: 'border-amber-600',
  AWAITING_DEPOSIT: 'border-yellow-500',
  PARTS_ORDERED: 'border-purple-500',
  PARTS_ARRIVED: 'border-purple-700',
  AWAITING_WORKSHOP: 'border-sky-700',
  IN_REPAIR: 'border-orange-500',
  DELAYED: 'border-red-500',
  READY_TO_COLLECT: 'border-green-500',
  IN_STORAGE: 'border-amber-700',
  COLLECTED: 'border-green-700',
  POSTAL_DISPATCHED: 'border-blue-700',
  COMPLETED: 'border-gray-500',
  CANCELLED: 'border-gray-800',
}

export const SHOP_INFO = {
  name: 'New Forest Device Repairs',
  address: 'Lymington, Hampshire',
  phone: '07410381247',
  email: 'nfdrepairs@gmail.com',
  opening_times: 'Mon 10am-5pm, Tue closed, Wed-Fri 10am-5pm, Sat 10am-3pm, Sun closed',
  google_maps_link: 'https://maps.app.goo.gl/oVczouUePXkRbrKb7',
}

export const SMS_TEMPLATE_VARIABLES = [
  '{job_ref}',
  '{customer_name}',
  '{first_name}',
  '{device_make}',
  '{device_model}',
  '{device_summary}',
  '{repair_summary}',
  '{price_total}',
  '{balance_remaining}',
  '{deposit_paid}',
  '{deposit_amount}',
  '{deposit_link}',
  '{tracking_link}',
  '{onboarding_link}',
  '{google_maps_link}',
  '{location_link}',
  '{hours_link}',
  '{review_link}',
  '{delay_reason}',
  '{delay_notes}',
  '{shop_address}',
  '{opening_times}',
  '{password_link}',
]

// Postal (ps5hdmirepair.co.uk) jobs never get collected in person — the
// same statuses read differently for staff.
export const POSTAL_STATUS_OVERRIDES: Partial<Record<JobStatus, string>> = {
  AWAITING_DEVICE: 'Awaiting console / posting in',
  DIAGNOSTIC: 'Inspection underway',
  READY_TO_COLLECT: 'Tested — awaiting balance / return',
  COLLECTED: 'Dispatched',
  COMPLETED: 'Delivered — completed',
}
export const POSTAL_STATUS_SHORT_OVERRIDES: Partial<Record<JobStatus, string>> = {
  AWAITING_DEVICE: 'Posting in',
  DIAGNOSTIC: 'Inspect',
  READY_TO_COLLECT: 'Tested',
  COLLECTED: 'Sent',
  COMPLETED: 'Delivered',
}
export const jobStatusLabel = (status: JobStatus, source?: string | null, short = false) =>
  source === 'hdmi_repair_uk'
    ? (short ? POSTAL_STATUS_SHORT_OVERRIDES : POSTAL_STATUS_OVERRIDES)[status] ?? (short ? JOB_STATUS_SHORT_LABELS : JOB_STATUS_LABELS)[status]
    : (short ? JOB_STATUS_SHORT_LABELS : JOB_STATUS_LABELS)[status]
