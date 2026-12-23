'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Job } from '@/lib/types-v3'
import {
  WORK_CATEGORIES,
  type WorkCategory,
  type WorkEntry,
} from '@/lib/job-work-log'
import DiagnosticReportEditor from './DiagnosticReportEditor'
import CustomerNotesEditor from './CustomerNotesEditor'
import WorkEntryView from './WorkEntryView'
import { isPostalRepair } from '@/lib/postal-repair'
import { prepareRepairPhoto } from '@/lib/repair-photo'
import { queueRepairPhotos, subscribeRepairPhotoQueue, listRepairPhotoQueue, drainRepairPhotoQueue, type QueuedRepairPhoto } from '@/lib/repair-photo-queue'
type StaffEntry = WorkEntry & { photoPath: string | null }
export default function TechnicianWorkspace({
  job,
  onUpdate,
  onSendReport,
}: {
  job: Job
  onUpdate: () => void
  onSendReport: (report: string) => void
}) {
  const postal = isPostalRepair(job)
  const categories = postal ? {
    note: 'Arrival · packaging, serial & condition',
    diagnosis: 'Before repair · fault and existing damage',
    work_done: 'After repair · repair performed',
    tests: 'Functionality · test results',
    aftercare: 'Dispatch · packing and tracking',
    warranty: 'Warranty return',
  } : WORK_CATEGORIES
  const [tab, setTab] = useState<'log' | 'reports' | 'preview'>('log'),
    [entries, setEntries] = useState<StaffEntry[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false)
  const defaultCategory: WorkCategory = postal && job.status === 'DIAGNOSTIC' ? 'diagnosis' : postal && job.status === 'IN_REPAIR' ? 'tests' : 'note'
  const [category, setCategory] = useState<WorkCategory>(defaultCategory),
    [body, setBody] = useState(''),
    [photo, setPhoto] = useState<File | null>(null),
    [editing, setEditing] = useState<StaffEntry | null>(null)
  const [pendingPhotos, setPendingPhotos] = useState<QueuedRepairPhoto[]>([])
  const photoInput = useRef<HTMLInputElement>(null)
  const requestId = useRef(''),
    photoPath = useRef<string | null>(null)
  const endpoint = `/api/jobs/${job.id}/work-log`
  const load = useCallback(async () => {
    const response = await fetch(endpoint, { cache: 'no-store' }),
      data = await response.json()
    if (!response.ok)
      throw new Error(data.error || 'Workshop records could not be loaded.')
    setEntries(data.entries || [])
  }, [endpoint])
  useEffect(() => {
    let live = true
    load()
      .catch((e) => {
        if (live) setError(e.message)
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [load])
  useEffect(() => {
    let active = true
    const refreshQueue = () => {
      void listRepairPhotoQueue().then(items => {
        if (active) setPendingPhotos(items.filter(item => item.jobId === job.id))
      }).catch(() => {})
    }
    refreshQueue()
    const unsubscribe = subscribeRepairPhotoQueue(event => {
      if (event.detail.jobId !== job.id) return
      refreshQueue()
      if (event.detail.saved) {
        void load().then(() => {
          if (active) setMessage('Photo uploaded and saved privately to this job.')
        }).catch(e => { if (active) setError(e.message) })
      }
    })
    return () => { active = false; unsubscribe() }
  }, [job.id, load])
  const reset = () => {
    if (photoInput.current) photoInput.current.value = ''
    setBody('')
    setPhoto(null)
    setEditing(null)
    setCategory(defaultCategory)
    requestId.current = ''
    photoPath.current = null
  }
  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      if (photo && !editing) {
        await queueRepairPhotos(job.id, category, [photo], body)
        reset()
        setMessage('Photo saved on this device. It will upload privately in the background; you can leave this screen.')
        return
      }
      if (photo && !photoPath.current) {
        const form = new FormData()
        form.set('photo', await prepareRepairPhoto(photo))
        const upload = await fetch(endpoint, { method: 'POST', body: form }),
          data = await upload.json()
        if (!upload.ok)
          throw new Error(data.error || 'Photo could not be uploaded.')
        photoPath.current = data.photoPath
      }
      if (!requestId.current) requestId.current = crypto.randomUUID()
      const response = await fetch(endpoint, {
          method: editing ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            category,
            body,
            photoPath: photoPath.current,
            requestId: requestId.current,
            ...(editing
              ? {
                  id: editing.id,
                  updatedAt: editing.updated_at,
                  action: 'save',
                }
              : {}),
          }),
        }),
        data = await response.json()
      if (!response.ok)
        throw new Error(data.error || 'Entry could not be saved.')
      reset()
      setMessage(
        postal ? 'Evidence saved privately.' : 'Saved privately. Use Share with customer only when you want it on tracking.',
      )
      await load()
      onUpdate()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function visibility(entry: StaffEntry) {
    if (busy || (postal && !entry.published_at && (entry.category !== 'tests' || !entry.hasPhoto))) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const response = await fetch(endpoint, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: entry.id,
            updatedAt: entry.updated_at,
            action: entry.published_at ? 'revoke' : 'publish',
          }),
        }),
        data = await response.json()
      if (!response.ok)
        throw new Error(data.error || 'Visibility could not be changed.')
      setMessage(
        entry.published_at
          ? 'Kept private. It is no longer available on tracking.'
          : postal ? 'Selected as the customer proof photo. Any previous selection is now private.' : 'Shared on tracking. No text message has been sent.',
      )
      await load()
      onUpdate()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-primary/20 bg-primary/5 p-4">
        <p className="font-bold text-gray-900 dark:text-white">
          {postal ? 'Private postal repair evidence' : 'Your workshop record'}
        </p>
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
          {postal ? 'Notes and evidence stay private. For a successful repair, upload a working-display photo and select one for the customer; selecting another replaces the previous proof.' : 'Notes and photos start private. You choose which entries or reports the customer can see.'}
        </p>
      </div>
      {postal && <div className="rounded-xl border border-gray-200 dark:border-gray-700 p-3 space-y-2">
        <p className="font-bold">Evidence checklist</p>
        {(Object.entries(categories) as [WorkCategory, string][]).filter(([key]) => key !== 'warranty').map(([key, label]) => {
          const records = entries.filter(e => e.category === key)
          return <button key={key} type="button" disabled={busy || !!editing} onClick={() => setCategory(key)} className="w-full flex items-center justify-between gap-2 text-left text-sm py-1">
            <span>{label}</span><span className={records.length ? 'text-green-700 dark:text-green-300' : 'text-gray-500'}>{records.length ? records.length + ' recorded' : 'Add'}</span>
          </button>
        })}
        <p className="text-xs text-gray-500">Add one or more entries per stage. Include photographs of the serial number, old and new port, working display and packed console.</p>
      </div>}
      {job.is_warranty && (
        <div className="rounded-xl bg-amber-50 dark:bg-amber-900/20 p-3 text-sm text-amber-900 dark:text-amber-200">
          <p className="font-bold">Warranty return</p>
          <p>
            Record what was reported, what you checked and the agreed next step.
          </p>
          {job.linked_warranty_ticket_id && (
            <a
              className="inline-block py-2 font-bold underline"
              href={`/app/warranty/${job.linked_warranty_ticket_id}`}
            >
              Open warranty case
            </a>
          )}
        </div>
      )}
      {!postal && <div
        className="grid grid-cols-3 gap-2"
        aria-label="Technician workspace views"
      >
        {(['log', 'reports', 'preview'] as const).map((key) => (
          <button
            type="button"
            key={key}
            aria-pressed={tab === key}
            onClick={() => setTab(key)}
            className={`rounded-lg px-2 py-3 text-sm font-semibold ${tab === key ? 'bg-primary text-white' : 'bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-white'}`}
          >
            {key === 'log'
              ? 'Notes & photos'
              : key === 'reports'
                ? 'Reports'
                : 'Customer view'}
          </button>
        ))}
      </div>
      }
      {error && (
        <div role="alert" className="text-sm text-red-700 dark:text-red-300">
          {error}
          <button
            type="button"
            onClick={() =>
              load()
                .then(() => setError(''))
                .catch((e) => setError(e.message))
            }
            className="ml-2 underline font-semibold"
          >
            Refresh log
          </button>
        </div>
      )}
      {message && (
        <p role="status" className="text-sm text-primary">
          {message}
        </p>
      )}
      <div hidden={tab !== 'log'} className="space-y-4">
        {pendingPhotos.length > 0 && (
          <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-900/20 p-3 text-sm text-amber-900 dark:text-amber-200 space-y-1">
            <p className="font-bold">{pendingPhotos.length} photo{pendingPhotos.length === 1 ? '' : 's'} saved locally · upload pending</p>
            {pendingPhotos.some(item => item.error) ? <>
              <p>{pendingPhotos.find(item => item.error)?.error} Your photo is retained for retry.</p>
              <button type="button" className="font-bold underline" onClick={() => void drainRepairPhotoQueue(true)}>Retry upload now</button>
            </> : <p>You can leave this screen. Uploads resume when the app is online.</p>}
          </div>
        )}
        <form onSubmit={save} className="space-y-3">
          <h3 className="font-bold text-gray-900 dark:text-white">
            {editing ? 'Edit privately' : 'Add a private entry'}
          </h3>
          <label className="block text-sm font-semibold text-gray-900 dark:text-white">
            Entry type
            <select
              aria-label="Entry type"
              disabled={busy}
              value={category}
              onChange={(e) => setCategory(e.target.value as WorkCategory)}
              className="mt-1 w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 p-3"
            >
              {Object.entries(categories).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm font-semibold text-gray-900 dark:text-white">
            Notes
            <textarea
              aria-label="Technician notes"
              disabled={busy}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              maxLength={10000}
              rows={5}
              placeholder={postal ? "Record serial number, existing damage, contamination, work done, test result or tracking reference…" : "Findings, work done, test results or advice for this repair…"}
              className="mt-1 w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 p-3"
            />
          </label>
          <label className="block text-sm font-semibold text-gray-900 dark:text-white">
            {postal && category === 'diagnosis' ? 'Inspection photo (required to finish inspection)' : postal && category === 'tests' ? 'Functionality-test photo (required for a successful repair)' : 'Add a photo (optional)'}
            <input
              aria-label="Add repair photo"
              ref={photoInput}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              disabled={busy}
              onChange={(e) => {
                const selected = e.target.files?.[0] || null
                setPhoto(selected)
                photoPath.current = selected ? null : editing?.photoPath || null
              }}
              className="mt-2 block w-full text-sm"
            />
          </label>
          {photo && (
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {photo.name} selected — tap Save photo privately below to upload it.
            </p>
          )}
          {editing?.hasPhoto && !photo && (
            <p className="text-xs text-gray-500 dark:text-gray-400">
              The existing photo will be kept unless you choose a replacement.
            </p>
          )}
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {postal ? 'Evidence is staff-only. Include only information needed for the repair and potential disputes.' : 'Saving edits keeps the entry private until you share it again. Please check photos for passwords, messages or personal information before sharing.'}
          </p>
          <div className="flex gap-2">
            <button
              disabled={
                busy ||
                loading ||
                (!body.trim() && !photo && !photoPath.current)
              }
              className="rounded-xl bg-primary px-5 py-3 font-bold text-white disabled:opacity-50"
            >
              {busy ? 'Saving…' : photo ? 'Save photo privately' : 'Save privately'}
            </button>
            {editing && (
              <button
                type="button"
                onClick={reset}
                disabled={busy}
                className="px-4 py-3 font-semibold"
              >
                Cancel edit
              </button>
            )}
          </div>
        </form>
        {loading && <p>Loading workshop records…</p>}
        {!loading && !entries.length && !pendingPhotos.length && (
          <p className="text-sm text-gray-500 dark:text-gray-400">
            No workshop entries yet. Add findings, work done, test results or
            warranty advice above.
          </p>
        )}
        {entries.map((entry) => (
          <div
            key={entry.id}
            className="rounded-xl border border-gray-200 dark:border-gray-700 p-4 space-y-3"
          >
            <p
              className={`text-xs font-bold ${entry.published_at ? 'text-green-700 dark:text-green-300' : 'text-gray-500 dark:text-gray-400'}`}
            >
              {entry.published_at
                ? (postal ? 'Selected customer proof photo' : 'Visible to customer')
                : 'Private — staff only'}
            </p>
            <WorkEntryView entry={entry} categoryLabel={categories[entry.category]} showPhotoInitially />
            <div className="flex flex-wrap gap-2">
              {(!postal || entry.published_at || (entry.category === 'tests' && entry.hasPhoto)) && <button
                type="button"
                disabled={busy}
                onClick={() => visibility(entry)}
                className="rounded-lg border border-primary px-3 py-3 text-sm font-bold text-primary disabled:opacity-50"
              >
                {entry.published_at ? 'Keep private' : postal ? 'Show to customer — select proof photo' : 'Share with customer'}
              </button>}
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (photoInput.current) photoInput.current.value = ''
                  setEditing(entry)
                  setBody(entry.body)
                  setCategory(entry.category)
                  setPhoto(null)
                  photoPath.current = entry.photoPath
                  requestId.current = ''
                  setTab('log')
                }}
                className="px-3 py-3 text-sm font-semibold text-gray-700 dark:text-gray-200"
              >
                Edit privately
              </button>
            </div>
          </div>
        ))}
        <details className="border-t border-gray-200 dark:border-gray-700 pt-3">
          <summary className="cursor-pointer font-semibold text-sm text-gray-900 dark:text-white py-2">
            Earlier notes (private)
          </summary>
          {job.diagnosis_notes && (
            <p className="mt-3 whitespace-pre-wrap text-sm text-gray-700 dark:text-gray-200">
              {job.diagnosis_notes}
            </p>
          )}
          {!postal && <div className="mt-3">
            <CustomerNotesEditor job={job} onUpdate={onUpdate} />
          </div>}
        </details>
      </div>
      {!postal && <><div hidden={tab !== 'reports'}>
        <DiagnosticReportEditor
          job={job}
          onUpdate={onUpdate}
          onSendMessage={onSendReport}
        />
      </div>
      <div hidden={tab !== 'preview'} className="space-y-4">
        <h3 className="font-bold text-gray-900 dark:text-white">
          Shared workshop updates
        </h3>
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Only these entries appear on tracking. Published diagnostic reports
          appear separately. This preview does not add a customer tracking
          visit.
        </p>
        {entries
          .filter((entry) => entry.published_at)
          .map((entry) => (
            <WorkEntryView key={entry.id} entry={entry} />
          ))}
        {!entries.some((entry) => entry.published_at) && (
          <p className="text-sm text-gray-600 dark:text-gray-300">
            No workshop entries have been shared yet.
          </p>
        )}
      </div></>}
    </div>
  )
}
