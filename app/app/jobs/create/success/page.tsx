'use client'

import { useEffect, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { CheckCircle, MessageSquare, Mail, Clock, CreditCard } from 'lucide-react'

const RETURN_DELAY_MS = 30_000

function BookingSuccessContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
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

  const ContactIcon = sms ? MessageSquare : Mail

  return (
    <div className="min-h-screen bg-gradient-to-b from-green-50 to-white dark:from-gray-900 dark:to-gray-800 flex items-center justify-center">
      <main className="w-full max-w-lg mx-auto px-4 py-6" aria-labelledby="booking-confirmed">
        <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg p-5 sm:p-8">
          <div className="text-center mb-5" role="status">
            <div className="inline-flex items-center justify-center w-16 h-16 bg-green-100 dark:bg-green-900/30 rounded-full mb-3">
              <CheckCircle className="h-10 w-10 text-green-600 dark:text-green-400" aria-hidden="true" />
            </div>
            <h1 id="booking-confirmed" className="text-3xl font-black text-gray-900 dark:text-white mb-1">You're all booked in!</h1>
          </div>

          <div className="border-t border-gray-100 dark:border-gray-700 pt-5 space-y-5 text-base sm:text-lg text-gray-800 dark:text-gray-200">
            {(sms || email) && (
              <div className="flex items-start gap-3">
                <ContactIcon className="h-6 w-6 flex-shrink-0 text-blue-600 dark:text-blue-400 mt-0.5" aria-hidden="true" />
                <p>
                  {sms && email ? 'Look out for your booking details and tracking link by text and email.' :
                    sms ? 'Look out for your booking details and tracking link by text.' :
                    'Look out for your booking details and tracking link by email.'}
                </p>
              </div>
            )}
            <div className="flex items-start gap-3">
              <Clock className="h-6 w-6 flex-shrink-0 text-green-600 dark:text-green-400 mt-0.5" aria-hidden="true" />
              <p>We'll let you know when your device is ready to collect.</p>
            </div>
            {!warranty && (
              <div className="flex items-start gap-3">
                <CreditCard className="h-6 w-6 flex-shrink-0 text-purple-600 dark:text-purple-400 mt-0.5" aria-hidden="true" />
                <p>Pay on collection, or ask for a link to pay online beforehand, including Klarna where available.</p>
              </div>
            )}
          </div>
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
