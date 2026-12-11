'use client'

import { useState } from 'react'
import { PoundSterling, RefreshCw, CheckCircle, XCircle, Send } from 'lucide-react'
import SlideUpPanel from './SlideUpPanel'
import { createClient } from '@/lib/supabase-browser'

interface PriceSetterModalProps {
  jobId: string
  currentPrice: number
  paymentReceived?: boolean
  depositRequired?: boolean
  depositReceived?: boolean
  depositAmount?: number | null
  paidSoFar?: number
  balanceDue?: number
  onClose: () => void
  onSaved: () => void
}

export default function PriceSetterModal({
  jobId, currentPrice, paymentReceived = false,
  depositRequired = false, depositReceived = false, depositAmount = null,
  paidSoFar = 0, balanceDue = 0,
  onClose, onSaved,
}: PriceSetterModalProps) {
  const [price, setPrice] = useState(currentPrice > 0 ? currentPrice.toString() : '')
  const [payLoading, setPayLoading] = useState(false)
  const [isPaid, setIsPaid] = useState(paymentReceived)
  const supabase = createClient() as any
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [partAmount, setPartAmount] = useState(
    balanceDue > 0 ? balanceDue.toFixed(2) : ''
  )
  const [partLoading, setPartLoading] = useState(false)
  const [partError, setPartError] = useState('')
  const [linkLoading, setLinkLoading] = useState(false)
  const [linkMsg, setLinkMsg] = useState('')

  const handleSave = async () => {
    const numPrice = parseFloat(price)
    if (isNaN(numPrice) || numPrice < 0) {
      setError('Please enter a valid price')
      return
    }

    setSaving(true)
    setError('')
    try {
      const response = await fetch(`/api/jobs/${jobId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ price_total: numPrice }),
      })

      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Failed to update price')
      }

      onSaved()
      onClose()
    } catch (err: any) {
      setError(err.message || 'Failed to update price')
    } finally {
      setSaving(false)
    }
  }

  const handleTogglePaid = async () => {
    setPayLoading(true)
    const newValue = !isPaid
    try {
      await supabase.from('jobs').update({ payment_received: newValue }).eq('id', jobId)
      await supabase.from('job_events').insert({
        job_id: jobId,
        type: 'NOTE',
        message: newValue
          ? `Payment of £${currentPrice.toFixed(2)} marked as received`
          : 'Payment status reset to unpaid',
      })
      setIsPaid(newValue)
      onSaved()
    } catch (err) {
      console.error('Error updating payment status:', err)
    } finally {
      setPayLoading(false)
    }
  }

  const handleRecordPartPayment = async () => {
    const num = parseFloat(partAmount)
    if (isNaN(num) || num <= 0) {
      setPartError('Enter a valid amount')
      return
    }
    setPartLoading(true)
    setPartError('')
    try {
      const response = await fetch(`/api/jobs/${jobId}/record-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: num }),
      })
      const data = await response.json()
      if (!response.ok) {
        throw new Error(data.error || 'Failed to record payment')
      }
      if (data.fully_paid) setIsPaid(true)
      onSaved()
    } catch (err: any) {
      setPartError(err.message || 'Failed to record payment')
    } finally {
      setPartLoading(false)
    }
  }

  const handleSendPaymentLink = async () => {
    setLinkLoading(true)
    setLinkMsg('')
    try {
      const response = await fetch('/api/jobs/send-payment-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId }),
      })
      const data = await response.json()
      if (!response.ok) {
        throw new Error(data.error || 'Failed to send payment link')
      }
      setLinkMsg('Payment link texted to the customer.')
      onSaved()
    } catch (err: any) {
      setLinkMsg(err.message || 'Failed to send payment link')
    } finally {
      setLinkLoading(false)
    }
  }

  const canMarkPaid = currentPrice > 0 && (!depositRequired || depositReceived)
  const balance = depositReceived ? currentPrice - (depositAmount || 0) : currentPrice
  const outstanding = balanceDue > 0 ? balanceDue : balance

  return (
    <SlideUpPanel
      isOpen={true}
      onClose={onClose}
      title="Set Price"
      icon={<PoundSterling className="h-5 w-5 text-primary" />}
      minHeight="50vh"
    >
      <div className="space-y-4">
        <div>
          <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">
            Total Price (£)
          </label>
          <input
            type="number"
            step="0.01"
            min="0"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            className="w-full px-4 py-3 text-2xl font-bold border-2 border-gray-300 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
            placeholder="Enter price"
            autoFocus
          />
        </div>

        {error && (
          <p className="text-sm text-red-600 dark:text-red-400 font-medium">{error}</p>
        )}

        {/* Payment Status */}
        {canMarkPaid && (
          <div className={`rounded-xl p-4 border-2 transition-colors ${
            isPaid
              ? 'border-green-300 dark:border-green-700 bg-green-50 dark:bg-green-900/20'
              : 'border-orange-300 dark:border-orange-700 bg-orange-50 dark:bg-orange-900/20'
          }`}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                {isPaid ? (
                  <CheckCircle className="h-5 w-5 text-green-600" />
                ) : (
                  <XCircle className="h-5 w-5 text-orange-600" />
                )}
                <span className="font-bold text-gray-900 dark:text-white text-sm">
                  {isPaid ? 'Payment Received' : 'Payment Outstanding'}
                </span>
              </div>
              <span className="text-sm font-semibold text-gray-700 dark:text-gray-300">
                {isPaid ? '£' + currentPrice.toFixed(2) : '£' + outstanding.toFixed(2) + ' due'}
              </span>
            </div>
            {!isPaid && paidSoFar > 0 && (
              <p className="mt-2 text-xs font-semibold text-gray-600 dark:text-gray-300">
                £{paidSoFar.toFixed(2)} already paid — £{outstanding.toFixed(2)} remaining
              </p>
            )}
            <button
              onClick={handleTogglePaid}
              disabled={payLoading}
              className={`w-full mt-3 font-bold py-2.5 px-4 rounded-lg text-sm disabled:opacity-50 transition-all active:scale-95 flex items-center justify-center gap-2 ${
                isPaid
                  ? 'bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300'
                  : 'bg-green-600 hover:bg-green-700 text-white'
              }`}
            >
              {payLoading ? (
                <RefreshCw className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle className="h-4 w-4" />
              )}
              {isPaid ? 'Mark as Unpaid' : 'Mark as Paid'}
            </button>
          </div>
        )}

        {/* Record a part payment taken in the shop (cash/card machine) */}
        {canMarkPaid && !isPaid && outstanding > 0 && (
          <div className="rounded-xl p-4 border-2 border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-900/20">
            <label className="block text-sm font-semibold text-gray-900 dark:text-white">
              Record a part payment (£)
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0.01"
                max={outstanding}
                value={partAmount}
                onChange={(e) => setPartAmount(e.target.value)}
                placeholder={outstanding.toFixed(2)}
                className="mt-1 w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 p-3 text-xl"
              />
            </label>
            {partError && (
              <p className="mt-2 text-sm text-red-600 dark:text-red-400 font-medium">{partError}</p>
            )}
            <button
              onClick={handleRecordPartPayment}
              disabled={partLoading}
              className="w-full mt-3 bg-blue-600 hover:bg-blue-700 text-white font-bold py-2.5 px-4 rounded-lg text-sm disabled:opacity-50 transition-all active:scale-95 flex items-center justify-center gap-2"
            >
              {partLoading ? (
                <RefreshCw className="h-4 w-4 animate-spin" />
              ) : (
                <PoundSterling className="h-4 w-4" />
              )}
              Record Payment
            </button>
            <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
              For cash or card-machine payments taken in the shop. It comes off
              the balance, so any payment link only ever asks for what&apos;s
              left.
            </p>
          </div>
        )}

        {/* Text the customer their online payment link at any point */}
        {!isPaid && outstanding > 0 && (
          <div>
            <button
              onClick={handleSendPaymentLink}
              disabled={linkLoading}
              className="w-full border-2 border-primary text-primary hover:bg-primary/5 font-bold py-2.5 px-4 rounded-lg text-sm disabled:opacity-50 transition-all active:scale-95 flex items-center justify-center gap-2"
            >
              {linkLoading ? (
                <RefreshCw className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              Text Payment Link — £{outstanding.toFixed(2)} due
            </button>
            {linkMsg && (
              <p className="mt-2 text-xs font-semibold text-gray-600 dark:text-gray-300">
                {linkMsg}
              </p>
            )}
          </div>
        )}

        <div className="flex gap-3">
          <button
            onClick={onClose}
            className="flex-1 bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-900 dark:text-white font-bold py-3 px-4 rounded-xl transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="flex-1 bg-primary hover:bg-primary-dark text-white font-bold py-3 px-4 rounded-xl transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {saving ? (
              <RefreshCw className="h-5 w-5 animate-spin" />
            ) : (
              <PoundSterling className="h-5 w-5" />
            )}
            Save Price
          </button>
        </div>
      </div>
    </SlideUpPanel>
  )
}
