'use client'
import { useState } from 'react'
import { SHOP_INFO } from '@/lib/constants'
export default function RepairContactPreferences({ params }: { params: { token: string } }) {
  const [done, setDone] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const stop = async () => {
    setBusy(true); setError('')
    try {
      const response = await fetch(`/api/repair-contact/${params.token}`, { method: 'POST' })
      if (!response.ok) throw Error('Please try again or text us for help.')
      setDone(true)
    } catch (e: any) { setError(e.message) } finally { setBusy(false) }
  }
  return <main className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center p-5"><div className="max-w-md rounded-2xl bg-white dark:bg-gray-800 p-6 shadow text-gray-900 dark:text-white space-y-4">
    <h1 className="text-xl font-bold">Repair update texts</h1>
    <p>{done ? 'Text updates to this nominated number have been stopped. The main customer’s updates are unchanged.' : 'You were nominated to receive progress texts for a repair. You can stop these texts here.'}</p>
    {!done && <button onClick={stop} disabled={busy} className="w-full bg-primary text-white rounded-xl p-4 font-bold disabled:opacity-50">{busy ? 'Saving…' : 'Stop repair update texts'}</button>}
    {error && <p role="alert" className="text-red-600">{error}</p>}<a href={`sms:${SHOP_INFO.phone}`} className="inline-block text-primary underline">Text New Forest Device Repairs</a>
  </div></main>
}
