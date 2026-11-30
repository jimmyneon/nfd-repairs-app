import { Loader2 } from 'lucide-react'

export default function CustomerScreenLoading() {
  return <div role="status" aria-live="polite" className="flex flex-col items-center justify-center gap-4 p-8 text-center">
    <Loader2 aria-hidden="true" className="h-10 w-10 animate-spin text-primary" />
    <p className="text-lg font-bold text-gray-900 dark:text-white">Loading customer information…</p>
    <p className="text-sm text-gray-600 dark:text-gray-300">Your repair details are ready.</p>
  </div>
}
