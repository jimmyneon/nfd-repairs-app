'use client'
import { useState, useEffect, useRef, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { CheckCircle, Lock, Unlock, AlertCircle, Smartphone, ChevronRight, Shield } from 'lucide-react'
import { useBookingCheckin } from '@/lib/use-booking-checkin'
import { prepareBookingSuccessSound } from '@/lib/booking-success-sound'
import CustomerScreenLoading from '@/components/CustomerScreenLoading'
import LandlineConsent from '@/components/LandlineConsent'
import { bookingPhoneError, isUkLandline, isForeignContactNumber, normaliseUkContactNumber, landlineConsentMessage } from '@/lib/landline-contact'

import { isPs5HdmiRepair, PS5_HDMI_COOLING_SERVICE } from '@/lib/quick-repairs'

function CustomerConfirmContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  
  const [customerName, setCustomerName] = useState('')
  const [customerPhone, setCustomerPhone] = useState('')
  const [customerEmail, setCustomerEmail] = useState('')
  const [devicePassword, setDevicePassword] = useState('')
  const [termsAccepted, setTermsAccepted] = useState(false)
  const [repairAgreementAccepted, setRepairAgreementAccepted] = useState(false)
  const [marketingOptIn, setMarketingOptIn] = useState(false)
  const [loading, setLoading] = useState(false)
  const [submissionError, setSubmissionError] = useState('')
  const submitting = useRef(false)

  useEffect(() => {
    router.prefetch('/app/jobs/create/success')
  }, [router])
  const [showPassword, setShowPassword] = useState(false)
  const [shakeTerms, setShakeTerms] = useState(false)
  const [consentedPhone, setConsentedPhone] = useState('')
  const isLandline = isUkLandline(customerPhone)
  const isForeignNumber = isForeignContactNumber(customerPhone)
  const landlineAccepted = isLandline && consentedPhone === normaliseUkContactNumber(customerPhone)
  const setLandlineAccepted = (checked: boolean) => setConsentedPhone(checked ? normaliseUkContactNumber(customerPhone) : '')
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({})
  const [showValidationSummary, setShowValidationSummary] = useState(false)
  const [currentStep, setCurrentStep] = useState(0)
  const [editingField, setEditingField] = useState<string | null>(null)
  const [keyboardInset, setKeyboardInset] = useState(0)

  // Mobile keyboards can shrink the visual viewport without resizing the layout.
  // Keep navigation above the keyboard rather than below the visible screen.
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const update = () => {
      setKeyboardInset(Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop))
    }
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    window.addEventListener('resize', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [])

  // Get job data from URL params
  const jobId = searchParams.get('jobId') // For completing onboarding on existing job
  const jobData = {
    device_make: searchParams.get('device_make') || '',
    device_model: searchParams.get('device_model') || '',
    device_type: searchParams.get('device_type') || '',
    issue: searchParams.get('issue') || '',
    description: searchParams.get('description') || '',
    price_total: searchParams.get('price_total') || '0',
    requires_parts_order: searchParams.get('requires_parts_order') === 'true',
    device_left_with_us: searchParams.get('device_left_with_us') === 'true',
    passcode_requirement: searchParams.get('passcode_requirement') || 'recommended',
    linked_quote_id: searchParams.get('linked_quote_id') || null,
    is_warranty: searchParams.get('is_warranty') === 'true',
    linked_warranty_ticket_id: searchParams.get('linked_warranty_ticket_id') || null,
  }

  const coolingSelected = !jobId && !jobData.is_warranty && isPs5HdmiRepair(jobData) && searchParams.get('ps5_cooling_service') === 'true'
  const passcodeRequired = jobData.passcode_requirement !== 'not_required'
  const totalSteps = passcodeRequired ? 5 : 4 // name, phone, email, [passcode], summary
  const summaryStep = passcodeRequired ? 4 : 3
  const checkin = useBookingCheckin(currentStep, totalSteps, loading)

  // Load saved wizard state from sessionStorage (survives back navigation)
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const savedWizard = sessionStorage.getItem('customer_confirm_wizard')
      if (savedWizard) {
        try {
          const saved = JSON.parse(savedWizard)
          if (saved.customerName) setCustomerName(saved.customerName)
          if (saved.customerPhone) setCustomerPhone(saved.customerPhone)
          if (saved.customerEmail) setCustomerEmail(saved.customerEmail)
          if (saved.devicePassword && (!saved.passcodeMethod || saved.passcodeMethod === 'provided')) setDevicePassword(saved.devicePassword)
          if (saved.currentStep !== undefined) setCurrentStep(saved.currentStep)
        } catch (e) {
          // Ignore parse errors
        }
      }

      // Also check for quote customer data (takes priority for pre-filling)
      const quoteCustomerData = sessionStorage.getItem('quote_customer_data')
      if (quoteCustomerData) {
        try {
          const data = JSON.parse(quoteCustomerData)
          setCustomerName(data.customer_name || '')
          setCustomerPhone(data.customer_phone || '')
          setCustomerEmail(data.customer_email || '')
          sessionStorage.removeItem('quote_customer_data')
          if (data.customer_name && data.customer_phone) {
            setCurrentStep(summaryStep)
          }
        } catch (error) {
          console.error('Failed to load quote customer data:', error)
        }
      }
    }
  }, [])

  // Save wizard state to sessionStorage whenever fields change
  useEffect(() => {
    if (typeof window !== 'undefined') {
      sessionStorage.setItem('customer_confirm_wizard', JSON.stringify({
        customerName,
        customerPhone,
        customerEmail,
        devicePassword,
        currentStep,
      }))
    }
  }, [customerName, customerPhone, customerEmail, devicePassword, currentStep])

  const isSmallDevice = ['phone', 'tablet', 'watch'].includes(jobData.device_type)
  const diagnosticFee = isSmallDevice ? '£20' : '£40'

  const nameIsEmail = customerName.includes('@')
  const nameEmailError = 'Please enter your full name, not an email address. We will ask for your email address separately.'
  const summaryNameEmailError = 'Please enter your full name, not an email address. Use the email field below.'
  const nameStepError = nameIsEmail ? nameEmailError : validationErrors.customerName
  const summaryNameError = nameIsEmail ? summaryNameEmailError : validationErrors.customerName

  // Wizard navigation
  const goNext = () => {
    // Validate current step before proceeding
    if (currentStep === 0 && (!customerName.trim() || nameIsEmail)) {
      setValidationErrors({ customerName: nameIsEmail ? nameEmailError : 'Please enter your full name' })
      setShowValidationSummary(true)
      return
    }
    if (currentStep === 1) {
      const error = bookingPhoneError(customerPhone)
      if (error) {
        setValidationErrors({ customerPhone: error })
        setShowValidationSummary(true)
        return
      }
      if (isLandline && !landlineAccepted) {
        setValidationErrors({ landline: 'Please confirm that Alex may call your home phone for diagnostics or collection' })
        setShowValidationSummary(true)
        return
      }
    }
    if (currentStep === 2 && isForeignNumber && !customerEmail.trim()) {
      setValidationErrors({ customerEmail: 'Foreign phone numbers need an email for updates' })
      setShowValidationSummary(true)
      return
    }

    setValidationErrors({})
    setShowValidationSummary(false)
    setCurrentStep(prev => Math.min(prev + 1, totalSteps - 1))
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const goBack = () => {
    setValidationErrors({})
    setShowValidationSummary(false)
    setCurrentStep(prev => Math.max(prev - 1, 0))
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const handleSubmit = async () => {
    if (submitting.current) return
    setSubmissionError('')
    const errors: Record<string, string> = {}

    if (nameIsEmail) {
      errors.customerName = summaryNameEmailError
    } else if (!customerName.trim()) {
      errors.customerName = 'Please enter your full name'
    }

    const phoneError = bookingPhoneError(customerPhone)
    if (phoneError) errors.customerPhone = phoneError

    if (isForeignNumber && !customerEmail.trim()) {
      errors.customerEmail = 'Foreign phone numbers cannot receive SMS. Please provide an email address for updates.'
    }

    if (isLandline && !landlineAccepted) {
      errors.landline = 'Please confirm that Alex may call your home phone for diagnostics or collection'
    }

    if (!repairAgreementAccepted) {
      errors.repairAgreement = 'Please accept the repair agreement to continue'
    }

    // If there are validation errors, show them and prevent submission
    if (Object.keys(errors).length > 0) {
      setValidationErrors(errors)
      setShowValidationSummary(true)
      
      // Trigger shake + scroll to terms if terms not accepted
      if (errors.repairAgreement) {
        setShakeTerms(true)
        setTimeout(() => setShakeTerms(false), 600)
        const termsEl = document.getElementById('terms-section')
        if (termsEl) {
          termsEl.scrollIntoView({ behavior: 'smooth', block: 'center' })
        }
      }
      
      // Scroll to the first error field
      const firstErrorField = Object.keys(errors)[0]
      const errorElement = document.querySelector(`[data-field="${firstErrorField}"]`) || document.getElementById('terms-section')
      if (errorElement) {
        errorElement.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
      
      // Hide validation summary after 10 seconds
      setTimeout(() => {
        setShowValidationSummary(false)
      }, 10000)
      
      return
    }
    
    // Clear any previous validation errors
    setValidationErrors({})
    setShowValidationSummary(false)

    // Unlock mobile browser audio while the Confirm Booking tap is still active.
    // Only play after the booking has been saved successfully.
    const finishSound = prepareBookingSuccessSound()
    submitting.current = true
    setLoading(true)

    try {
      // Get override options from sessionStorage (from advanced options on create page)
      let overrideOptions = null
      if (typeof window !== 'undefined') {
        const storedOverrides = sessionStorage.getItem('job_creation_overrides')
        if (storedOverrides) {
          overrideOptions = JSON.parse(storedOverrides)
          // Keep overrides until the booking really saves, so retries are identical.
        }
      }

      // Ensure price_total is a valid number
      const priceValue = parseFloat(jobData.price_total)
      const finalPrice = isNaN(priceValue) ? 0 : priceValue

      const payload = {
        customer_name: customerName.trim(),
        customer_phone: customerPhone.trim(),
        landline_call_consent: landlineAccepted,
        customer_email: customerEmail.trim() || null,
        device_type: jobData.device_type || null,
        device_make: jobData.device_make || 'Unknown',
        device_model: jobData.device_model || 'Unknown',
        issue: jobData.issue || 'Repair needed',
        description: jobData.description || null,
        ...(coolingSelected ? { additional_issues: [PS5_HDMI_COOLING_SERVICE] } : {}),
        price_total: jobData.is_warranty ? 0 : finalPrice,
        quoted_price: jobData.is_warranty ? 0 : finalPrice,
        requires_parts_order: jobData.requires_parts_order,
        source: 'staff_manual',
        device_password: passcodeRequired ? devicePassword.trim() || null : null,
        password_not_applicable: false,
        passcode_requirement: jobData.passcode_requirement,
        passcode_method: passcodeRequired && devicePassword.trim() ? 'provided' : null,
        customer_signature: null,
        terms_accepted: true,
        marketing_opt_in: marketingOptIn,
        onboarding_completed: true,
        defer_notifications: true,
        checkin_session_id: checkin.getSessionId(),
        checkin_total_steps: totalSteps,
        device_in_shop: jobData.device_left_with_us,
        linked_quote_id: jobData.linked_quote_id,
        is_warranty: jobData.is_warranty,
        linked_warranty_ticket_id: jobData.linked_warranty_ticket_id,
        // Advanced overrides for importing old jobs
        initial_status: overrideOptions?.initial_status || null,
        skip_sms: overrideOptions?.skip_initial_sms || false,
      }

      console.log('🔍 Required fields check:', {
        customer_name: payload.customer_name,
        customer_phone: payload.customer_phone,
        price_total: payload.price_total,
        types: {
          customer_name: typeof payload.customer_name,
          customer_phone: typeof payload.customer_phone,
          price_total: typeof payload.price_total,
        }
      })

      // If jobId is present, update existing job instead of creating new one
      if (jobId) {
        // Update existing job with onboarding data
        const { createClient } = await import('@/lib/supabase-browser')
        const supabase = createClient() as any
        
        const { error: updateError } = await supabase
          .from('jobs')
          .update({
            customer_name: payload.customer_name,
            customer_phone: payload.customer_phone,
            customer_email: payload.customer_email,
            device_password: payload.device_password,
            password_not_applicable: payload.password_not_applicable,
            passcode_method: payload.passcode_method,
            terms_accepted: true,
            terms_accepted_at: new Date().toISOString(),
            marketing_opt_in: marketingOptIn,
            marketing_opt_in_at: marketingOptIn ? new Date().toISOString() : null,
            onboarding_completed: true,
            onboarding_completed_at: new Date().toISOString(),
            device_in_shop: true,
            status: 'RECEIVED', // Update status to RECEIVED now that device is in shop
          } as any)
          .eq('id', jobId)

        if (updateError) {
          alert(`Failed to complete onboarding: ${updateError.message}`)
          setLoading(false)
          return
        }

        // Record the customer's consent in the repair timeline.
        if (landlineAccepted) {
          const { error: consentError } = await supabase.from('job_events').insert({
            job_id: jobId,
            type: 'SYSTEM',
            message: landlineConsentMessage(customerPhone),
          })
          if (consentError) {
            alert('Booking updated, but landline call consent could not be saved. Please retry.')
            setLoading(false)
            return
          }
        }

        // Log event
        await supabase.from('job_events').insert({
          job_id: jobId,
          type: 'SYSTEM',
          message: 'Onboarding completed in-shop by staff',
        } as any)

        // Clear wizard state so next job starts fresh
        if (typeof window !== 'undefined') {
          sessionStorage.removeItem('customer_confirm_wizard')
        }
        // Existing-job onboarding keeps its staff workflow.
        checkin.complete(jobId)
        finishSound(true)
        router.push(`/app/jobs/${jobId}`)
        return
      }

      // Otherwise create new job
      const response = await fetch('/api/jobs/create-v3', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })

      const result = await response.json()

      console.log('🔍 API Response:', result)

      if (response.ok) {
        // Clear form state so next job starts fresh
        if (typeof window !== 'undefined') {
          sessionStorage.removeItem('job_create_form_state')
          sessionStorage.removeItem('quote_customer_data')
          sessionStorage.removeItem('job_creation_overrides')
          sessionStorage.removeItem('customer_confirm_wizard')
        }
        // Show success and redirect
        // API returns job_ref directly, not nested in result.job
        const notificationsSkipped = payload.skip_sms || result.sms_skipped
        const successParams = new URLSearchParams({
          job_ref: result.job_ref || '',
          sms: !notificationsSkipped && !isLandline && !isForeignNumber ? '1' : '0',
          email: !notificationsSkipped && !result.email_skipped && payload.customer_email ? '1' : '0',
          warranty: jobData.is_warranty ? '1' : '0',
        })
        checkin.complete(result.job_id)
        finishSound(true)
        router.replace(`/app/jobs/create/success?${successParams.toString()}`)
      } else {
        setSubmissionError('We could not save the booking. Please try again or ask a member of staff.')
        setLoading(false)
      }
    } catch (error) {
      console.error('Error creating job:', error)
      setSubmissionError('Connection interrupted. Your details are still here — please try again or ask a member of staff.')
      setLoading(false)
    } finally {
      submitting.current = false
      // On error, release audio without making a success sound.
      finishSound(false)
    }
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <div className="container mx-auto px-4 py-4 max-w-4xl">

        {/* Progress dots */}
        <div className="flex items-center justify-center gap-2 mb-4">
          {Array.from({ length: totalSteps }).map((_, i) => (
            <div
              key={i}
              className={`h-2.5 rounded-full transition-all duration-300 ${
                i === currentStep
                  ? 'bg-primary w-12'
                  : i < currentStep
                    ? 'bg-primary w-6'
                    : 'bg-gray-300 dark:bg-gray-600 w-6'
              }`}
            />
          ))}
        </div>

        {/* Mobile device banner — compact, only on small screens */}
        <div className="md:hidden bg-white dark:bg-gray-800 rounded-xl shadow p-3 mb-4 flex items-center gap-3">
          <Smartphone className="h-5 w-5 text-primary flex-shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="font-bold text-sm text-gray-900 dark:text-white truncate">
              {jobData.device_make} {jobData.device_model}
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400 truncate">{jobData.issue}</p>
            {coolingSelected && <p className="text-xs text-gray-500 dark:text-gray-400">+ Cooling system service</p>}
          </div>
          {jobData.price_total && parseFloat(jobData.price_total) > 0 && !jobData.is_warranty && (
            <p className="font-bold text-primary text-base flex-shrink-0">£{parseFloat(jobData.price_total).toFixed(2)}</p>
          )}
          {jobData.is_warranty && (
            <span className="text-xs font-bold text-green-600 bg-green-100 dark:bg-green-900/30 px-2 py-1 rounded-full flex-shrink-0">WARRANTY</span>
          )}
        </div>

        <div className="relative md:pr-[19rem]">
          {/* Main wizard column */}
          <div className="max-w-2xl mx-auto w-full">

        {/* Step 0: Full Name */}
        {currentStep === 0 && (
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg p-4 sm:p-6">
            <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">
              What's your full name?
            </h2>
            <p className="text-sm text-gray-500 dark:text-gray-400 mb-3">
              We need this for your repair booking
            </p>
            <input
              type="text"
              value={customerName}
              aria-invalid={!!nameStepError}
              aria-describedby={nameStepError ? 'customer-name-error' : undefined}
              onChange={(e) => {
                setCustomerName(e.target.value)
                if (validationErrors.customerName) {
                  setValidationErrors({})
                  setShowValidationSummary(false)
                }
              }}
              onKeyDown={(e) => { if (e.key === 'Enter') goNext() }}
              className={`w-full px-4 py-4 text-xl border-2 rounded-xl focus:outline-none focus:ring-2 focus:border-transparent bg-white dark:bg-gray-700 text-gray-900 dark:text-white ${
                nameStepError ? 'border-red-500 focus:ring-red-500' : 'border-gray-300 dark:border-gray-600 focus:ring-primary'
              }`}
              placeholder="Enter your full name"
              enterKeyHint="next"
              autoFocus
            />
            {nameStepError && (
              <p id="customer-name-error" role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400 flex items-center gap-1">
                <AlertCircle className="h-4 w-4" />
                {nameStepError}
              </p>
            )}
          </div>
        )}

        {/* Step 1: Phone Number */}
        {currentStep === 1 && (
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg p-4 sm:p-6">
            <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">
              What's your mobile or home phone number?
            </h2>
            <p className="text-sm text-gray-500 dark:text-gray-400 mb-3">
              Mobile numbers receive text updates; home phones receive essential calls only.
            </p>
            <input
              type="tel"
              value={customerPhone}
              onChange={(e) => {
                setCustomerPhone(e.target.value)
                setConsentedPhone('')
                setValidationErrors({})
                setShowValidationSummary(false)
              }}
              onKeyDown={(e) => { if (e.key === 'Enter') goNext() }}
              className={`w-full px-4 py-4 text-xl border-2 rounded-xl focus:outline-none focus:ring-2 focus:border-transparent bg-white dark:bg-gray-700 text-gray-900 dark:text-white ${
                validationErrors.customerPhone ? 'border-red-500 focus:ring-red-500' : 'border-gray-300 dark:border-gray-600 focus:ring-primary'
              }`}
              placeholder="07410 123 456"
              enterKeyHint="next"
              autoFocus
            />
            {validationErrors.customerPhone && (
              <p className="mt-2 text-sm text-red-600 dark:text-red-400 flex items-center gap-1">
                <AlertCircle className="h-4 w-4" />
                {validationErrors.customerPhone}
              </p>
            )}
            {isForeignNumber && (
              <div className="mt-3 bg-orange-50 dark:bg-orange-900/20 border-2 border-orange-300 dark:border-orange-700 rounded-xl p-4">
                <p className="text-sm text-orange-900 dark:text-orange-100 font-semibold mb-1">Foreign Number Detected</p>
                <p className="text-xs text-orange-800 dark:text-orange-200">We can only send SMS to UK numbers. You'll need to provide an email on the next step.</p>
              </div>
            )}
            {isLandline && <LandlineConsent checked={landlineAccepted} onChange={setLandlineAccepted} error={validationErrors.landline} />}
          </div>
        )}

        {/* Step 2: Email */}
        {currentStep === 2 && (
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg p-4 sm:p-6">
            <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-1">
              {isForeignNumber ? "Email address" : "Email (optional)"}
            </h2>
            <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
              {isForeignNumber ? "Required — we can't SMS your foreign number" : "Get repair updates by email"}
            </p>
            <input
              type="email"
              value={customerEmail}
              onChange={(e) => { setCustomerEmail(e.target.value); if (validationErrors.customerEmail) { setValidationErrors({}); setShowValidationSummary(false) } }}
              onKeyDown={(e) => { if (e.key === 'Enter') goNext() }}
              className={`w-full px-4 py-4 text-xl border-2 rounded-xl focus:outline-none focus:ring-2 focus:border-transparent bg-white dark:bg-gray-700 text-gray-900 dark:text-white ${validationErrors.customerEmail ? 'border-red-500 focus:ring-red-500' : 'border-gray-300 dark:border-gray-600 focus:ring-primary'}`}
              placeholder="your@email.com"
              enterKeyHint="next"
              autoFocus
            />
            {validationErrors.customerEmail && (
              <p className="mt-2 text-sm text-red-600 dark:text-red-400 flex items-center gap-1"><AlertCircle className="h-4 w-4" />{validationErrors.customerEmail}</p>
            )}
          </div>
        )}

        {/* Step 3: Passcode */}
        {currentStep === 3 && passcodeRequired && (
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg p-4 sm:p-6">
            <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">Device password or passcode</h2>
            <p className="text-sm text-gray-500 dark:text-gray-400 mb-3">We use this to test your device after repair.</p>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                aria-label="Device password or passcode"
                value={devicePassword}
                onChange={(e) => setDevicePassword(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') goNext() }}
                autoComplete="off"
                className="w-full px-4 py-3 pr-12 border-2 border-gray-300 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-lg font-mono"
                placeholder="Enter password or passcode"
                enterKeyHint="next"
                autoFocus
              />
              <button type="button" aria-label={showPassword ? 'Hide passcode' : 'Show passcode'} onClick={() => setShowPassword(!showPassword)} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700 dark:text-gray-400">{showPassword ? <Unlock className="h-5 w-5" /> : <Lock className="h-5 w-5" />}</button>
            </div>
            <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">Can't provide it now? Leave this blank and continue.</p>
            <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">Stored securely, deleted 7 days after repair.</p>
          </div>
        )}

        {currentStep < summaryStep && (
          <>
            <div aria-hidden="true" className={keyboardInset > 0 ? 'h-24' : 'h-24 md:hidden [@media(max-height:600px)]:!block'} />
            <div
              data-testid="wizard-navigation"
              style={{ bottom: keyboardInset }}
              className={`fixed inset-x-0 z-40 px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] bg-white dark:bg-gray-800 border-t border-gray-200 dark:border-gray-700 shadow-lg ${keyboardInset > 0 ? '' : 'md:static md:mt-3 md:rounded-xl md:border [@media(max-height:600px)]:!fixed'}`}
            >
              <div className="flex gap-2 max-w-2xl mx-auto">
                {currentStep > 0 && <button type="button" onClick={goBack} className="px-4 py-3 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 font-bold rounded-xl active:scale-95">Back</button>}
                {currentStep === 2 && !isForeignNumber && <button type="button" onClick={() => { setCustomerEmail(''); goNext() }} className="px-4 py-3 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 font-bold rounded-xl active:scale-95">Skip</button>}
                <button type="button" onClick={goNext} className="flex-1 min-h-[48px] bg-primary hover:bg-primary-dark text-white font-bold px-3 py-3 rounded-xl text-lg active:scale-95 flex items-center justify-center gap-2">Continue <ChevronRight className="h-5 w-5" /></button>
              </div>
            </div>
          </>
        )}

        {/* Final Step: Summary + Terms + Confirm */}
        {currentStep === summaryStep && (
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg p-6 sm:p-8">
            <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-1">Check your details</h2>
            <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">Accept the repair terms below, then tap Finish booking.</p>
            <div className="space-y-3 mb-6">
              <div data-field="customerName">
                <input type="text" value={customerName} aria-invalid={!!summaryNameError} aria-describedby={summaryNameError ? 'summary-name-error' : undefined} onChange={(e) => {
                  setCustomerName(e.target.value)
                  setValidationErrors(prev => {
                    const next = { ...prev }
                    delete next.customerName
                    return next
                  })
                }} className={`w-full px-4 py-3 text-lg border-2 rounded-xl focus:outline-none focus:ring-2 focus:border-transparent bg-gray-50 dark:bg-gray-700 text-gray-900 dark:text-white ${summaryNameError ? 'border-red-500 focus:ring-red-500' : 'border-gray-200 dark:border-gray-600 focus:ring-primary'}`} placeholder="Full name" />
                {summaryNameError && (
                  <p id="summary-name-error" role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400 flex items-center gap-1">
                    <AlertCircle className="h-4 w-4" />
                    {summaryNameError}
                  </p>
                )}
              </div>

              <div data-field="customerPhone">
                 <input type="tel" aria-label="Mobile or home phone" value={customerPhone} onChange={(e) => { setCustomerPhone(e.target.value); setConsentedPhone('') }} className="w-full px-4 py-3 text-lg border-2 border-gray-200 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent bg-gray-50 dark:bg-gray-700 text-gray-900 dark:text-white" placeholder="Mobile or home phone" />
                 {validationErrors.customerPhone && <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{validationErrors.customerPhone}</p>}
                 {isLandline && <LandlineConsent checked={landlineAccepted} onChange={setLandlineAccepted} error={validationErrors.landline} />}
               </div>

              <input type="email" value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} className="w-full px-4 py-3 text-lg border-2 border-gray-200 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent bg-gray-50 dark:bg-gray-700 text-gray-900 dark:text-white" placeholder="Email (optional)" />
              {passcodeRequired && (
                <div className="px-4 py-3 border-2 border-gray-200 dark:border-gray-600 rounded-xl bg-gray-50 dark:bg-gray-700">
                  <div className="flex items-center justify-between">
                    <span className="text-lg text-gray-900 dark:text-white">
                      {devicePassword.trim() ? 'Passcode: provided' : 'Passcode: not provided'}
                    </span>
                    <button onClick={() => setEditingField(editingField === 'passcode' ? null : 'passcode')} className="text-sm text-primary font-semibold">
                      {editingField === 'passcode' ? 'Done' : 'Change'}
                    </button>
                  </div>
                  {editingField === 'passcode' && (
                    <div className="mt-3">
                      <input type="password" aria-label="Device password or passcode" value={devicePassword} onChange={(e) => setDevicePassword(e.target.value)} autoComplete="off" className="w-full px-3 py-2 border-2 border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary bg-white dark:bg-gray-700 text-gray-900 dark:text-white font-mono" placeholder="Enter password or passcode" />
                      <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">Leave blank if you can't provide it now.</p>
                    </div>
                  )}
                </div>
              )}
              {jobData.requires_parts_order && !jobData.is_warranty && (
                <div className="bg-yellow-50 dark:bg-yellow-900/20 border-2 border-yellow-200 dark:border-yellow-800 rounded-xl p-3 text-sm text-yellow-900 dark:text-yellow-100">£20 deposit needed for parts order</div>
              )}
              {jobData.is_warranty && (
                <div className="bg-green-50 dark:bg-green-900/20 border-2 border-green-200 dark:border-green-800 rounded-xl p-3 text-sm text-green-900 dark:text-green-100 font-semibold flex items-center gap-2">
                  <Shield className="h-4 w-4" />
                  Warranty repair — no charge
                </div>
              )}
            </div>

            {!jobData.is_warranty && (jobData.issue?.toLowerCase().includes('water') || jobData.issue?.toLowerCase().includes('no power') || jobData.issue?.toLowerCase().includes('not loading') || jobData.issue?.toLowerCase().includes('black screen')) && (
              <div className="bg-yellow-50 dark:bg-yellow-900/20 border-2 border-yellow-200 dark:border-yellow-800 rounded-xl p-4 mb-4">
                <h5 className="font-bold text-yellow-900 dark:text-yellow-100 mb-1 text-sm">Diagnostic Fee: {diagnosticFee}</h5>
                <p className="text-xs text-yellow-800 dark:text-yellow-200">Waived if you proceed with the repair.</p>
              </div>
            )}

                        <div id="terms-section" onClick={() => { setRepairAgreementAccepted(!repairAgreementAccepted); setTermsAccepted(!repairAgreementAccepted); setShakeTerms(false) }} className={`border-2 rounded-xl p-4 mb-4 transition-all cursor-pointer ${repairAgreementAccepted ? 'border-green-300 dark:border-green-700 bg-green-50 dark:bg-green-900/20' : shakeTerms ? 'border-red-400 bg-red-50 dark:bg-red-900/20 animate-shake' : 'border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700'}`}>
              <div className="flex items-start gap-3">
                <input type="checkbox" checked={repairAgreementAccepted} onChange={(e) => { setRepairAgreementAccepted(e.target.checked); setTermsAccepted(e.target.checked); setShakeTerms(false) }} onClick={(e) => e.stopPropagation()} className={`w-6 h-6 text-primary focus:ring-primary border-2 rounded mt-0.5 flex-shrink-0 ${shakeTerms ? 'border-red-500 animate-pulse' : 'border-gray-300'}`} />
                <span className="text-sm font-semibold text-gray-900 dark:text-white">
                  I agree to the repair terms and conditions
                </span>
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-2 ml-9 leading-relaxed">
                Diagnostic fees may apply. Back up your data. Storage fees for uncollected devices.{' '}
                <a href="https://nfdr.uk/terms-and-conditions/" target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="text-primary underline">View full terms</a>
              </p>
            </div>

            <div className="border-2 border-gray-200 dark:border-gray-600 rounded-xl p-4 mb-4 bg-gray-50 dark:bg-gray-700">
              <div className="flex items-start gap-3">
                <input type="checkbox" checked={marketingOptIn} onChange={(e) => setMarketingOptIn(e.target.checked)} className="w-6 h-6 text-primary focus:ring-primary border-2 rounded mt-0.5 flex-shrink-0 border-gray-300" />
                <div>
                  <span className="text-sm font-semibold text-gray-900 dark:text-white">
                    Yes! Send me exclusive repair deals &amp; money-saving tips
                  </span>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 leading-relaxed">
                    Be first to hear about price drops, seasonal offers, and free repair tips. Max 1–2 messages a month — unsubscribe anytime.
                  </p>
                </div>
              </div>
            </div>

            {submissionError && <p role="alert" className="mb-3 rounded-xl bg-red-50 dark:bg-red-900/20 p-3 text-sm text-red-800 dark:text-red-200">{submissionError}</p>}
            <div className="flex gap-3">
              <button onClick={goBack} disabled={loading} className="px-6 py-4 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 font-bold rounded-xl text-lg active:scale-95 transition-all">Back</button>
              <button onClick={handleSubmit} disabled={loading} className="flex-1 bg-gradient-to-r from-green-500 to-green-600 hover:from-green-600 hover:to-green-700 active:scale-95 text-white font-bold py-4 px-6 rounded-xl text-lg disabled:opacity-50 disabled:cursor-not-allowed transition-all shadow-lg flex items-center justify-center gap-2 min-h-[56px]">
                {loading ? (<><div className="animate-spin rounded-full h-6 w-6 border-b-2 border-white"></div> Saving booking…</>) : (<><CheckCircle className="h-6 w-6" /> Finish booking</>)}
              </button>
            </div>
          </div>
        )}

          </div>

          {/* Device info sidebar — absolutely positioned to match main card height exactly */}
          <div className="hidden md:block absolute top-0 right-0 bottom-0 w-72">
            <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg p-5 h-full flex flex-col overflow-hidden">
              {/* Icon + device */}
              <div className="flex flex-col items-center text-center mb-3">
                <div className="w-16 h-16 bg-primary/10 rounded-2xl flex items-center justify-center flex-shrink-0 mb-2">
                  <Smartphone className="h-8 w-8 text-primary" />
                </div>
                <p className="font-bold text-base text-gray-900 dark:text-white leading-tight">
                  {jobData.device_make} {jobData.device_model}
                </p>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{jobData.issue}</p>
                {coolingSelected && <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">+ Cooling system service (£{PS5_HDMI_COOLING_SERVICE.price})</p>}
              </div>

              {/* Price or Warranty badge */}
              {jobData.is_warranty ? (
                <div className="text-center mb-3 pb-3 border-b border-gray-100 dark:border-gray-700">
                  <p className="text-xs font-semibold text-green-500 uppercase tracking-wide">Warranty</p>
                  <p className="text-lg font-black text-green-600">No Charge</p>
                </div>
              ) : jobData.price_total && parseFloat(jobData.price_total) > 0 ? (
                <div className="text-center mb-3 pb-3 border-b border-gray-100 dark:border-gray-700">
                  <p className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wide">Price</p>
                  <p className="text-2xl font-black text-primary">£{parseFloat(jobData.price_total).toFixed(2)}</p>
                </div>
              ) : null}

              {/* Customer info — fills progressively, scrolls if needed */}
              <div className="flex-1 overflow-y-auto space-y-3">
                <p className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wide">Your Details</p>
                <div className="space-y-2">
                  <div className={`flex items-center gap-2 text-sm ${customerName ? 'text-gray-900 dark:text-white' : 'text-gray-300 dark:text-gray-600'}`}>
                    <CheckCircle className={`h-4 w-4 flex-shrink-0 ${customerName ? 'text-green-500' : 'text-gray-300 dark:text-gray-600'}`} />
                    <span className="truncate">{customerName || 'Name'}</span>
                  </div>
                  <div className={`flex items-center gap-2 text-sm ${customerPhone ? 'text-gray-900 dark:text-white' : 'text-gray-300 dark:text-gray-600'}`}>
                    <CheckCircle className={`h-4 w-4 flex-shrink-0 ${customerPhone ? 'text-green-500' : 'text-gray-300 dark:text-gray-600'}`} />
                    <span className="truncate">{customerPhone || 'Phone'}</span>
                  </div>
                  <div className={`flex items-center gap-2 text-sm ${customerEmail ? 'text-gray-900 dark:text-white' : 'text-gray-300 dark:text-gray-600'}`}>
                    <CheckCircle className={`h-4 w-4 flex-shrink-0 ${customerEmail ? 'text-green-500' : 'text-gray-300 dark:text-gray-600'}`} />
                    <span className="truncate">{customerEmail || 'Email (optional)'}</span>
                  </div>
                  {passcodeRequired && (
                    <div className={`flex items-center gap-2 text-sm ${devicePassword.trim() ? 'text-gray-900 dark:text-white' : 'text-gray-300 dark:text-gray-600'}`}>
                      <CheckCircle className={`h-4 w-4 flex-shrink-0 ${devicePassword.trim() ? 'text-green-500' : 'text-gray-300 dark:text-gray-600'}`} />
                      <span className="truncate">{devicePassword.trim() ? 'Passcode set' : 'Passcode not provided'}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Deposit info at bottom */}
              {jobData.requires_parts_order && !jobData.is_warranty && (
                <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg p-2 text-xs text-yellow-900 dark:text-yellow-100 mt-3">
                  £20 deposit needed for parts
                </div>
              )}
            </div>
          </div>

        </div>

      </div>

    </div>
  )
}

export default function CustomerConfirmPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center"><CustomerScreenLoading /></div>
    }>
      <CustomerConfirmContent />
    </Suspense>
  )
}
