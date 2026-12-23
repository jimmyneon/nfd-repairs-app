'use client'

import { X } from 'lucide-react'
import { JobStatus } from '@/lib/types-v3'
import { jobStatusLabel } from '@/lib/constants'
import { isPostalRepair, POSTAL_MANUAL_STATUSES } from '@/lib/postal-repair'

interface StatusSelectorModalProps {
  source?: string | null
  currentStatus: JobStatus
  onSelect: (status: JobStatus) => void
  onClose: () => void
}

export default function StatusSelectorModal({
  source,
  currentStatus,
  onSelect,
  onClose
}: StatusSelectorModalProps) {
  const postal = isPostalRepair({ source })
  const statuses: readonly JobStatus[] = postal ? POSTAL_MANUAL_STATUSES : [
    'QUOTE_APPROVED',
    'AWAITING_DEVICE',
    'RECEIVED',
    'DIAGNOSTIC',
    'AWAITING_CUSTOMER',
    'AWAITING_DEPOSIT',
    'PARTS_ORDERED',
    'PARTS_ARRIVED',
    'AWAITING_WORKSHOP',
    'IN_REPAIR',
    'DELAYED',
    'READY_TO_COLLECT',
    'IN_STORAGE',
    'COLLECTED',
    'COMPLETED',
    'CANCELLED',
  ]

  const getStatusColor = (status: JobStatus) => {
    const colors: Record<JobStatus, string> = {
      QUOTE_APPROVED: 'bg-cyan-600 hover:bg-cyan-700',
      AWAITING_DEVICE: 'bg-teal-600 hover:bg-teal-700',
      RECEIVED: 'bg-blue-700 hover:bg-blue-800',
      DIAGNOSTIC: 'bg-indigo-600 hover:bg-indigo-700',
      AWAITING_CUSTOMER: 'bg-amber-600 hover:bg-amber-700',
      AWAITING_DEPOSIT: 'bg-yellow-500 hover:bg-yellow-600',
      PARTS_ORDERED: 'bg-purple-600 hover:bg-purple-700',
      PARTS_ARRIVED: 'bg-purple-700 hover:bg-purple-800',
      AWAITING_WORKSHOP: 'bg-sky-700 hover:bg-sky-800',
      IN_REPAIR: 'bg-orange-600 hover:bg-orange-700',
      DELAYED: 'bg-red-600 hover:bg-red-700',
      READY_TO_COLLECT: 'bg-green-600 hover:bg-green-700',
      IN_STORAGE: 'bg-amber-700 hover:bg-amber-800',
      COLLECTED: 'bg-green-700 hover:bg-green-800',
      POSTAL_DISPATCHED: 'bg-blue-700 hover:bg-blue-800',
      COMPLETED: 'bg-gray-600 hover:bg-gray-700',
      CANCELLED: 'bg-gray-800 hover:bg-gray-900',
      DROPPED_OFF: 'bg-blue-600 hover:bg-blue-700',
      QUOTE_REQUESTED: 'bg-cyan-500 hover:bg-cyan-600',
    }
    return colors[status]
  }

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 z-50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-xl font-black text-gray-900">Change Status</h2>
            <p className="text-xs text-gray-600 mt-1">
              Current: <span className="font-bold">{jobStatusLabel(currentStatus, source)}</span>
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 p-1"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Status Grid - Smaller buttons to fit all without scrolling */}
        <div className="grid grid-cols-2 gap-2 mb-4">
          {statuses.map((status) => (
            <button
              key={status}
              onClick={() => onSelect(status)}
              disabled={status === currentStatus}
              className={`${getStatusColor(status)} text-white font-bold py-3 px-2 rounded-lg text-xs disabled:opacity-40 disabled:cursor-not-allowed transition-all shadow-md active:scale-95 h-16 flex items-center justify-center text-center leading-tight`}
            >
              {jobStatusLabel(status, source)}
            </button>
          ))}
        </div>

        {/* Cancel Button */}
        <button
          onClick={onClose}
          className="w-full bg-gray-200 hover:bg-gray-300 text-gray-900 font-bold py-3 px-4 rounded-xl text-base transition-colors"
        >
          Cancel
        </button>
      </div>
    </div>
  )
}
