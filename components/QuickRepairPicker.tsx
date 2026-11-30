'use client'

import { Zap } from 'lucide-react'
import SlideUpPanel from '@/components/SlideUpPanel'
import { QUICK_REPAIRS, QuickRepair } from '@/lib/quick-repairs'

export default function QuickRepairPicker({ isOpen, onClose, onSelect }: {
  isOpen: boolean
  onClose: () => void
  onSelect: (repair: QuickRepair) => void
}) {
  return <SlideUpPanel isOpen={isOpen} onClose={onClose} title="Quick repairs" icon={<Zap className="h-5 w-5 text-primary" />} minHeight="auto">
    <p className="mb-4 text-sm text-gray-600 dark:text-gray-300">Choose a common repair, then add the exact model and agreed price.</p>
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
      {QUICK_REPAIRS.map(repair => <button key={repair.id} type="button" aria-label={repair.label} onClick={() => onSelect(repair)}
        className="rounded-xl border border-gray-200 dark:border-gray-600 px-4 py-3 text-left hover:bg-green-50 dark:hover:bg-gray-700 active:scale-95 transition-colors">
        <span className="block font-bold text-gray-900 dark:text-white">{repair.label}</span>
        <span className="mt-1 block text-xs text-gray-500 dark:text-gray-400">{repair.device_model || (repair.device_make ? 'Choose model' : 'Choose make and model')}</span>
      </button>)}
    </div>
  </SlideUpPanel>
}
