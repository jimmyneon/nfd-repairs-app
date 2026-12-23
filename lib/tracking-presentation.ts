import type { JobStatus } from './types-v3'

type StageTools = {
  payment: boolean
  collection: boolean
  aftercare: boolean
  invoice: boolean
  newRepair: boolean
}
const waiting: StageTools = {
  payment: false,
  collection: false,
  aftercare: false,
  invoice: false,
  newRepair: false,
}
const collection: StageTools = { ...waiting, payment: true, collection: true }
const finished: StageTools = {
  ...waiting,
  aftercare: true,
  invoice: true,
  newRepair: true,
}

// Customer actions follow the saved job stage; report visibility is independent.
export const TRACKING_STAGE_TOOLS: Record<JobStatus, StageTools> = {
  QUOTE_REQUESTED: waiting,
  QUOTE_APPROVED: waiting,
  AWAITING_DEVICE: waiting,
  DROPPED_OFF: waiting,
  RECEIVED: waiting,
  DIAGNOSTIC: waiting,
  AWAITING_CUSTOMER: waiting,
  AWAITING_DEPOSIT: { ...waiting, payment: true },
  PARTS_ORDERED: waiting,
  PARTS_ARRIVED: waiting,
  AWAITING_WORKSHOP: waiting,
  IN_REPAIR: waiting,
  DELAYED: waiting,
  READY_TO_COLLECT: collection,
  IN_STORAGE: collection,
  COLLECTED: finished,
  POSTAL_DISPATCHED: finished,
  COMPLETED: finished,
  CANCELLED: { ...waiting, newRepair: true },
}
export function trackingStageTools(status: string) {
  return TRACKING_STAGE_TOOLS[status as JobStatus] || waiting
}
