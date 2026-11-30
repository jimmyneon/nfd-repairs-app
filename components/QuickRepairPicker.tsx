'use client'

import { useEffect, useState } from 'react'
import { Zap, Smartphone, Battery, Wrench, Shield, Monitor, UserCog } from 'lucide-react'
import SlideUpPanel from '@/components/SlideUpPanel'
import { QUICK_REPAIRS, QUICK_REPAIR_MAIN_COUNT, QuickRepair, isIncompleteIntakeModel } from '@/lib/quick-repairs'

// Match the coloured icon tiles used by Quick Device Selection and Issue
// Quick Select in the intake form, instead of introducing a separate style.
function tileStyle(repair: QuickRepair) {
  if (/screen/i.test(repair.issue)) return { icon: Smartphone, color: 'bg-red-600 hover:bg-red-700' }
  if (/battery/i.test(repair.issue)) return { icon: Battery, color: 'bg-green-600 hover:bg-green-700' }
  if (/port|hdmi/i.test(repair.issue)) return { icon: Zap, color: 'bg-yellow-600 hover:bg-yellow-700' }
  if (/virus/i.test(repair.issue)) return { icon: Shield, color: 'bg-purple-600 hover:bg-purple-700' }
  if (/clean|thermal|charging/i.test(repair.issue)) return { icon: Wrench, color: 'bg-orange-600 hover:bg-orange-700' }
  if (/transfer|setup/i.test(repair.issue)) return { icon: UserCog, color: 'bg-blue-600 hover:bg-blue-700' }
  if (/glass|housing/i.test(repair.issue)) return { icon: Smartphone, color: 'bg-blue-600 hover:bg-blue-700' }
  return { icon: Monitor, color: 'bg-cyan-600 hover:bg-cyan-700' }
}

export default function QuickRepairPicker({ isOpen, onClose, onSelect }: {
  isOpen: boolean
  onClose: () => void
  onSelect: (repair: QuickRepair) => void
}) {
  const [showMore, setShowMore] = useState(false)
  useEffect(() => { if (isOpen) setShowMore(false) }, [isOpen])
  const repairs = showMore ? QUICK_REPAIRS : QUICK_REPAIRS.slice(0, QUICK_REPAIR_MAIN_COUNT)
  return <SlideUpPanel isOpen={isOpen} onClose={onClose} title="Quick repairs" icon={<Zap className="h-5 w-5 text-primary" />} minHeight="auto">
    <p className="mb-4 text-sm text-gray-600 dark:text-gray-300">Choose a repair, finish the model and add the agreed price.</p>
    <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
      {repairs.map(repair => {
        const { icon: Icon, color } = tileStyle(repair)
        return <button key={repair.id} type="button" aria-label={repair.label} onClick={() => onSelect(repair)}
          className={`${color} text-white rounded-xl font-bold shadow-md transition-all active:scale-95 aspect-square flex flex-col items-center justify-center gap-1 px-2 py-3`}>
          <Icon aria-hidden="true" className="h-6 w-6 shrink-0" />
          <span className="text-sm sm:text-base leading-tight text-center">{repair.label}</span>
          <span className="text-[10px] font-normal opacity-80 text-center">{!repair.device_type ? 'Choose device type' : isIncompleteIntakeModel(repair.device_model) ? 'Add model' : repair.device_model}</span>
        </button>
      })}
    </div>
    <button type="button" onClick={() => setShowMore(value => !value)} aria-expanded={showMore}
      className="mt-4 w-full rounded-xl border-2 border-primary py-3 font-bold text-primary hover:bg-green-50 dark:hover:bg-gray-700">
      {showMore ? 'Show top 10' : 'More repairs'}
    </button>
  </SlideUpPanel>
}
