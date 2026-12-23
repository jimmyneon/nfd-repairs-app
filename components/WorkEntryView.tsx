'use client'
import { useState } from 'react'
import { WORK_CATEGORIES, type WorkEntry } from '@/lib/job-work-log'
export default function WorkEntryView({ entry, categoryLabel, showPhotoInitially = false }: { entry: WorkEntry; categoryLabel?: string; showPhotoInitially?: boolean }) {
  const [photoOpen, setPhotoOpen] = useState(showPhotoInitially)
  const [photoFailed, setPhotoFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  return (
    <article className="space-y-2 break-words">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold text-sm text-gray-900 dark:text-white">
          {categoryLabel || WORK_CATEGORIES[entry.category]}
        </h3>
        <time
          className="text-xs text-gray-500 dark:text-gray-400"
          dateTime={entry.published_at || entry.created_at}
        >
          {new Date(entry.published_at || entry.created_at).toLocaleString(
            'en-GB',
            {
              timeZone: 'Europe/London',
              day: 'numeric',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            },
          )}
        </time>
      </div>
      {entry.body && (
        <p className="whitespace-pre-wrap text-sm leading-relaxed text-gray-700 dark:text-gray-200">
          {entry.body}
        </p>
      )}
      {entry.hasPhoto && (
        <>
          <button
            type="button"
            aria-expanded={photoOpen}
            onClick={() => { setPhotoOpen(!photoOpen); setPhotoFailed(false) }}
            className="min-h-[44px] text-sm font-bold text-primary underline"
          >
            {photoOpen ? 'Hide repair photo' : 'View repair photo'}
          </button>
          {photoOpen && photoFailed && (
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">
              Photo could not be loaded. <button type="button" className="font-bold underline" onClick={() => { setPhotoFailed(false); setRetry(n => n + 1) }}>Retry photo</button>
            </p>
          )}
          {photoOpen && entry.photoUrl && !photoFailed && (
            <a
              href={entry.photoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="block"
            >
              <img
                key={retry}
                src={retry ? `${entry.photoUrl}&retry=${retry}` : entry.photoUrl}
                onError={() => setPhotoFailed(true)}
                loading="lazy"
                alt="Photo attached to this repair update"
                className="max-h-80 w-full rounded-xl border border-gray-200 dark:border-gray-700 object-contain"
              />
            </a>
          )}
        </>
      )}
    </article>
  )
}
