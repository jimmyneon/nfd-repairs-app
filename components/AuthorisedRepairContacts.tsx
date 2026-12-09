'use client'
import { useCallback, useEffect, useState } from 'react'
export default function AuthorisedRepairContacts({ jobId }: { jobId: string }) {
  const [contacts, setContacts] = useState<{ id: string; name: string; phone: string; consent_at: string; receive_updates: boolean }[]>([])
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/jobs/${jobId}/contacts`, { cache: 'no-store' })
      if (!response.ok) throw Error('Could not load authorised contacts')
      setContacts((await response.json()).contacts); setError('')
    } catch { setError('Could not load authorised contacts. Refresh to try again.') }
  }, [jobId])
  useEffect(() => { void load() }, [load])
  const remove = async (id: string) => {
    setBusy(true)
    try {
      const response = await fetch(`/api/jobs/${jobId}/contacts`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) })
      if (!response.ok) throw Error('Could not remove permission')
      await load()
    } catch { setError('Could not remove permission. Please try again.') } finally { setBusy(false) }
  }
  return <section className="border-t pt-4 space-y-2 dark:border-gray-700">
    <div className="flex justify-between gap-2"><h3 className="font-semibold">Authorised repair contacts</h3><button type="button" onClick={() => void load()} className="text-primary text-sm">Refresh</button></div>
    <p className="text-xs text-gray-500 dark:text-gray-400">Customer verified permission by code to the original booking number. Progress only: no approval or collection authority. Confirm the caller&apos;s name and number.</p>
    {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
    {!error && !contacts.length && <p className="text-sm text-gray-500">No additional contacts authorised.</p>}
    {contacts.map(contact => <div key={contact.id} className="rounded-lg bg-gray-50 dark:bg-gray-700 p-3 text-sm">
      <p className="font-semibold">{contact.name}</p><p>{contact.phone}</p><p className="mt-1">{contact.receive_updates ? 'Automatic progress texts on' : 'Permission to ask only — automatic texts off'}</p>
      <p className="text-xs text-gray-500 dark:text-gray-300 mt-1">Permission recorded {new Date(contact.consent_at).toLocaleString('en-GB', { timeZone: 'Europe/London' })}</p>
      <button type="button" disabled={busy} onClick={() => void remove(contact.id)} className="text-red-600 dark:text-red-400 text-xs mt-2 py-2">Remove permission</button>
    </div>)}
  </section>
}
