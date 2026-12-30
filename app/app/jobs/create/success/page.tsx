'use client'

import { useEffect, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { CheckCircle, MessageSquare, Mail, Clock, CreditCard } from 'lucide-react'

const RETURN_DELAY_MS = 30_000

function BookingSuccessContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const jobRef = searchParams.get('job_ref')
  const sms = searchParams.get('sms') !== '0'
  const email = !!searchParams.get('email') && searchParams.get('email') !== '0'
  const warranty = searchParams.get('warranty') === '1'

  useEffect(() => {
    sessionStorage.removeItem('job_create_form_state')
    sessionStorage.removeItem('quote_customer_data')
    sessionStorage.removeItem('job_creation_overrides')
    sessionStorage.removeItem('customer_confirm_wizard')
    const timer = window.setTimeout(() => router.replace('/app/jobs/create'), RETURN_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [router])

  const ContactIcon = sms ? MessageSquare : email ? Mail : Clock

  return (
    <div className="min-h-screen bg-gradient-to-b from-green-50 to-white dark:from-gray-900 dark:to-gray-800 flex items-center justify-center">
      <main className="w-full max-w-lg mx-auto px-4 py-6" aria-labelledby="booking-confirmed">
        <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg p-5 sm:p-8">
          <div className="text-center mb-5" role="status">
            <div className="inline-flex items-center justify-center w-16 h-16 bg-green-100 dark:bg-green-900/30 rounded-full mb-3">
              <CheckCircle className="h-10 w-10 text-green-600 dark:text-green-400" aria-hidden="true" />
            </div>
            <h1 id="booking-confirmed" className="text-3xl font-black text-gray-900 dark:text-white mb-1">You're all booked in!</h1>
            <p className="text-gray-600 dark:text-gray-400">Thank you for choosing New Forest Device Repairs.</p>
            {jobRef && (
              <div className="inline-block mt-3 bg-gray-100 dark:bg-gray-700 rounded-lg px-4 py-2">
                <span className="text-sm text-gray-500 dark:text-gray-400">Repair reference: </span>
                <span className="font-mono font-bold text-gray-900 dark:text-white">{jobRef}</span>
              </div>
            )}
          </div>

          <div className="border-t border-gray-100 dark:border-gray-700 pt-4 space-y-4">
            <div className="flex items-start gap-3">
              <ContactIcon className="h-6 w-6 flex-shrink-0 text-blue-600 dark:text-blue-400 mt-0.5" aria-hidden="true" />
              <div>
                <h2 className="font-bold text-gray-900 dark:text-white">{sms || email ? 'Track your repair' : 'Keep your repair reference'}</h2>
                <p className="text-sm text-gray-600 dark:text-gray-300">
                  {sms && email ? 'Look out for your booking confirmation and tracking link by text and email.' :
                    sms ? 'Look out for your booking confirmation and tracking link by text.' :
                    email ? 'Look out for your booking confirmation and tracking link by email.' :
                    'Our team can explain how to check your repair progress.'}
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <Clock className="h-6 w-6 flex-shrink-0 text-green-600 dark:text-green-400 mt-0.5" aria-hidden="true" />
              <div>
                <h2 className="font-bold text-gray-900 dark:text-white">We'll keep you updated</h2>
                <p className="text-sm text-gray-600 dark:text-gray-300">We'll get in touch when there's an update or your device is ready to collect.</p>
              </div>
            </div>
            {!warranty && (
              <div className="flex items-start gap-3">
                <CreditCard className="h-6 w-6 flex-shrink-0 text-purple-600 dark:text-purple-400 mt-0.5" aria-hidden="true" />
                <div>
                  <h2 className="font-bold text-gray-900 dark:text-white">Prefer to pay online?</h2>
                  <p className="text-sm text-gray-600 dark:text-gray-300">Ask us for a secure payment link, including Klarna where available, before collection.</p>
                </div>
              </div>
            )}
          </div>
          <p className="text-center text-sm font-medium text-gray-500 dark:text-gray-400 mt-5">That's everything — please hand the screen back to our team.</p>
        </div>
      </main>
    </div>
  )
}

export default function BookingSuccessPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-green-50 dark:bg-gray-900 flex items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-green-600" role="status" aria-label="Loading confirmation" />
      </div>
    }>
      <BookingSuccessContent />
    </Suspense>
  )
}
