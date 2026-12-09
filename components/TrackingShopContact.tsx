'use client'
import { useState } from 'react'
import { MapPin, MessageSquare, Share2 } from 'lucide-react'
import { SHOP_INFO } from '@/lib/constants'

export default function TrackingShopContact({
  share = false,
}: {
  share?: boolean
}) {
  const [message, setMessage] = useState('')
  async function shareShop() {
    try {
      const data = {
        title: SHOP_INFO.name,
        text: 'Device repairs in Lymington',
        url: 'https://nfdr.uk/',
      }
      if (navigator.share) await navigator.share(data)
      else {
        await navigator.clipboard.writeText(data.url)
        setMessage('Shop website copied — ready to share.')
      }
    } catch (error) {
      if ((error as Error).name !== 'AbortError')
        setMessage('You can share our website: https://nfdr.uk/')
    }
  }
  return (
    <section
      aria-label="Contact the shop"
      className="rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-5 shadow-sm space-y-3"
    >
      <h2 className="font-bold text-lg text-gray-900 dark:text-white">
        Contact the shop
      </h2>
      <p className="text-sm text-gray-600 dark:text-gray-300">
        5A New Street, Lymington, Hampshire
        <br />
        {SHOP_INFO.opening_times}
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <a
          href={`sms:${SHOP_INFO.phone}`}
          className="flex items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 font-bold text-white"
        >
          <MessageSquare className="h-5 w-5 shrink-0" />
          Text the shop
        </a>
        <a
          href={SHOP_INFO.google_maps_link}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center justify-center gap-2 rounded-xl bg-gray-100 dark:bg-gray-700 px-4 py-3 font-bold text-gray-900 dark:text-white"
        >
          <MapPin className="h-5 w-5 shrink-0" />
          Directions
        </a>
      </div>
      <p className="text-xs text-gray-500 dark:text-gray-400">
        If anything is unclear or your link stops working, text us before making
        a trip.
      </p>
      {share && (
        <button
          type="button"
          onClick={shareShop}
          className="w-full flex items-center justify-center gap-2 rounded-xl border border-gray-300 dark:border-gray-600 px-4 py-3 font-semibold text-gray-900 dark:text-white"
        >
          <Share2 className="h-5 w-5" />
          Share the shop with someone
        </button>
      )}
      {message && (
        <p role="status" className="text-sm text-primary">
          {message}
        </p>
      )}
    </section>
  )
}
