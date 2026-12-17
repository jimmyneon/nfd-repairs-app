import { LANDLINE_CONSENT_TEXT } from '@/lib/landline-contact'

export default function LandlineConsent({ checked, onChange, error }: {
  checked: boolean
  onChange: (checked: boolean) => void
  error?: string
}) {
  return (
    <div data-field="landline" className="mt-3 rounded-xl border-2 border-blue-200 bg-blue-50 p-4 dark:border-blue-800 dark:bg-blue-900/20">
      <p className="text-sm font-semibold text-gray-900 dark:text-white mb-1">Home phone number</p>
      <p className="text-sm text-gray-700 dark:text-gray-300 mb-3">We cannot send text updates to a landline. Alex will call for diagnostic results or when your device is ready for collection only. You can provide an email address for other repair updates.</p>
      <label className="flex items-start gap-3 cursor-pointer">
        <input name="landlineAccepted" type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} className="mt-0.5 h-5 w-5 flex-shrink-0 rounded text-primary" />
        <span className="text-sm font-semibold text-gray-900 dark:text-white">{LANDLINE_CONSENT_TEXT}</span>
      </label>
      {error && <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{error}</p>}
    </div>
  )
}
