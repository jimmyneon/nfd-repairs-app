'use client'
import { useState } from 'react'
export default function CustomerRepairContact({ token, allowAdd = true }: { token: string; allowAdd?: boolean }) {
  const [open, setOpen] = useState(false), [operation, setOperation] = useState<'add' | 'remove'>(allowAdd ? 'add' : 'remove')
  const [name, setName] = useState(''), [phone, setPhone] = useState(''), [receiveUpdates, setReceiveUpdates] = useState(true), [permission, setPermission] = useState(false)
  const [challengeId, setChallengeId] = useState(''), [code, setCode] = useState(''), [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState('')
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); if (busy) return
    setBusy(true); setError(''); setMessage('')
    try {
      const response = await fetch(`/api/tracking/${token}/contacts`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(challengeId ? { action: 'verify', challengeId, code } : { action: 'request-code', operation, name, phone, permission, receiveUpdates }) })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Could not save permission')
      setMessage(data.message)
      if (data.challengeId) { setChallengeId(data.challengeId); setCode('') } else { setChallengeId(''); setPhone(''); setName(''); setPermission(false); setCode('') }
    } catch (e: any) { setError(e.message || 'Please text us for help.') } finally { setBusy(false) }
  }
  const reset = () => { setChallengeId(''); setCode(''); setError(''); setMessage('') }
  const inputClass = 'block w-full mt-1 border rounded-lg p-3 bg-white dark:bg-gray-900 dark:border-gray-600'
  return <section className="rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-5 text-gray-900 dark:text-white" aria-label="Repair contact permissions">
    <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="w-full text-left font-semibold py-1">{allowAdd ? 'Add another number for repair updates' : 'Remove an authorised repair contact'}</button>
    {open && <div className="mt-3 space-y-3">
      <p className="text-sm text-gray-600 dark:text-gray-300">Let a named person ask about repair progress, and choose whether they also receive status texts, including when it is ready. Your main number stays the same. They cannot approve work, collect the device or access private device information through this permission.</p>
      {allowAdd && !challengeId && <div className="flex gap-3 text-sm">{(['add', 'remove'] as const).map(value => <button key={value} type="button" aria-pressed={operation === value} onClick={() => { setOperation(value); reset() }} className={`rounded-lg p-2 ${operation === value ? 'bg-primary text-white' : 'bg-gray-100 dark:bg-gray-700'}`}>{value === 'add' ? 'Add / change permission' : 'Remove permission'}</button>)}</div>}
      <form onSubmit={submit} className="space-y-3 text-sm">
        {challengeId ? <>
          <p>Enter the code sent to the original booking number to confirm this change for the number ending {phone.replace(/\D/g, '').slice(-4)}.</p>
          <label className="block">Verification code<input type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required minLength={6} maxLength={6} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} className={inputClass} /></label>
          <button type="button" onClick={reset} className="text-primary underline py-2">Change details or request a new code</button>
        </> : <>
          {operation === 'add' && <label className="block">Their name<input required maxLength={100} value={name} onChange={e => setName(e.target.value)} className={inputClass} /></label>}
          <label className="block">Their telephone number<input type="tel" required maxLength={30} value={phone} onChange={e => setPhone(e.target.value)} className={inputClass} /></label>
          {operation === 'add' && <>
            <label className="block">What should they receive?<select value={receiveUpdates ? 'texts' : 'permission'} onChange={e => setReceiveUpdates(e.target.value === 'texts')} className={inputClass}><option value="texts">Permission to ask + automatic progress texts</option><option value="permission">Permission to ask only (no automatic texts)</option></select></label>
            <label className="flex gap-2 items-start"><input type="checkbox" required checked={permission} onChange={e => setPermission(e.target.checked)} className="mt-1" /><span>I am the customer who booked this repair. I authorise progress information to be shared with this person using the option above. They know I am providing their details and agree to receive any texts I have selected. I have checked their number is correct.</span></label>
          </>}
          <p className="text-xs text-gray-500 dark:text-gray-400">We send a code to the number already on the booking to confirm the change. Never give this code to anyone else. This contact receives repair updates only, without prices, payment links or private device information.</p>
        </>}
        {error && <p role="alert" className="text-red-600 dark:text-red-400">{error}</p>}{message && <p role="status" className="text-green-700 dark:text-green-400">{message}</p>}
        <button disabled={busy} className="w-full bg-primary text-white rounded-lg p-3 font-semibold disabled:opacity-50">{busy ? 'Please wait…' : challengeId ? 'Verify code and save' : 'Send verification code'}</button>
      </form>
      <p className="text-xs text-gray-500 dark:text-gray-400">Permission is recorded on this repair. You can withdraw or change it here, or message us. The recipient can stop texts using the link in each update. Automatic progress texts are sent Monday–Saturday, 8am–8pm UK time; verification codes are requested by you.</p>
    </div>}
  </section>
}
