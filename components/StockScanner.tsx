'use client'

import { useEffect, useRef, useState } from 'react'
import { X, ScanBarcode, Keyboard } from 'lucide-react'
import { BrowserMultiFormatReader, IScannerControls } from '@zxing/browser'

interface StockScannerProps {
  onClose: () => void
  /** Called for every decoded barcode. mode tells the parent whether to add, use or recount stock. */
  onScan: (barcode: string, mode: ScanMode) => void
  /** Raise above other overlays when scanning from inside the edit panel (also z-50). */
  zIndex?: string
}

export type ScanMode = 'in' | 'out' | 'count'

/**
 * Camera barcode scanner for the stock page.
 * Decodes the 1D formats suppliers print on part packaging (EAN-13, UPC,
 * Code128) plus QR/DataMatrix. Stays open for continuous scanning so a
 * handful of parcels can be scanned back-to-back; the same code is ignored
 * for 3 seconds to stop double-counting from repeated frames.
 */
export default function StockScanner({ onClose, onScan, zIndex = 'z-50' }: StockScannerProps) {
  const [error, setError] = useState('')
  const [mode, setMode] = useState<ScanMode>('in')
  const [manual, setManual] = useState('')
  const [lastCode, setLastCode] = useState('')
  const videoRef = useRef<HTMLVideoElement>(null)
  const controlsRef = useRef<IScannerControls | null>(null)
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 })
  const modeRef = useRef<ScanMode>('in')
  modeRef.current = mode
  const onScanRef = useRef(onScan)
  onScanRef.current = onScan

  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false

    const start = async () => {
      setError('')
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('This browser cannot use the camera — open the app directly in Safari/Chrome rather than inside another app, or type the code below.')
        return
      }
      try {
        const reader = new BrowserMultiFormatReader()
        const video = videoRef.current
        if (!video) return
        controlsRef.current = await reader.decodeFromConstraints(
          { video: { facingMode: 'environment' } },
          video,
          (result) => {
            if (!result || cancelled) return
            const code = result.getText().trim()
            if (!code) return
            const now = Date.now()
            if (lastScanRef.current.code === code && now - lastScanRef.current.at < 3000) return
            lastScanRef.current = { code, at: now }
            setLastCode(code)
            try { navigator.vibrate?.(60) } catch { /* optional */ }
            beep()
            onScanRef.current(code, modeRef.current)
          }
        )
      } catch (e: any) {
        console.error('[StockScanner] camera failed:', e)
        const name = e?.name || ''
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
          setError('Camera access is blocked for this app — it will not ask again until you allow it. iPhone: tap aA in the Safari bar → Website Settings → Camera → Allow (for the installed app: Settings → the app → reset), then tap Retry. Chrome: padlock icon → Permissions → Camera → Allow.')
        } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
          setError('No camera found on this device — type the code in the box below instead.')
        } else if (name === 'NotReadableError' || name === 'AbortError') {
          setError('The camera is in use by another app — close it and tap Retry.')
        } else {
          setError('The camera did not start — check site camera permissions, or type the code below.')
        }
      }
    }

    start()
    return () => {
      cancelled = true
      controlsRef.current?.stop()
      controlsRef.current = null
    }
  }, [attempt])

  const submitManual = () => {
    const code = manual.trim()
    if (!code) return
    setLastCode(code)
    setManual('')
    onScan(code, mode)
  }

  return (
    <div className={`fixed inset-0 bg-black bg-opacity-90 ${zIndex} flex flex-col`}>
      {/* Header */}
      <div className="bg-gray-900 p-4 flex items-center justify-between">
        <h2 className="text-white text-lg font-bold">Scan Barcode</h2>
        <button
          onClick={onClose}
          className="text-white p-2 hover:bg-gray-800 rounded-lg"
          aria-label="Close scanner"
        >
          <X className="h-6 w-6" />
        </button>
      </div>

      {/* In / Out / Count toggle */}
      <div className="bg-gray-900 px-4 pb-3 flex gap-2">
        <button
          onClick={() => setMode('in')}
          className={`flex-1 py-2 rounded-xl font-bold text-sm ${mode === 'in' ? 'bg-green-600 text-white' : 'bg-gray-700 text-gray-300'}`}
        >
          Scan IN (+1)
        </button>
        <button
          onClick={() => setMode('out')}
          className={`flex-1 py-2 rounded-xl font-bold text-sm ${mode === 'out' ? 'bg-red-600 text-white' : 'bg-gray-700 text-gray-300'}`}
        >
          Scan OUT (−1)
        </button>
        <button
          onClick={() => setMode('count')}
          className={`flex-1 py-2 rounded-xl font-bold text-sm ${mode === 'count' ? 'bg-indigo-600 text-white' : 'bg-gray-700 text-gray-300'}`}
        >
          Count
        </button>
      </div>

      {/* Camera view */}
      <div className="flex-1 relative flex items-center justify-center min-h-0">
        <video ref={videoRef} className="max-w-full max-h-full" playsInline muted />

        {/* Aim frame — wider than tall suits 1D barcodes */}
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div className="w-72 h-44 border-4 border-primary rounded-2xl">
            <div className="absolute top-0 left-0 w-8 h-8 border-t-4 border-l-4 border-white rounded-tl-2xl" />
            <div className="absolute top-0 right-0 w-8 h-8 border-t-4 border-r-4 border-white rounded-tr-2xl" />
            <div className="absolute bottom-0 left-0 w-8 h-8 border-b-4 border-l-4 border-white rounded-bl-2xl" />
            <div className="absolute bottom-0 right-0 w-8 h-8 border-b-4 border-r-4 border-white rounded-br-2xl" />
          </div>
        </div>

        {lastCode && (
          <div className="absolute top-4 left-1/2 -translate-x-1/2 bg-primary text-white px-4 py-2 rounded-full text-sm font-bold shadow-lg">
            {lastCode}
          </div>
        )}

        {error && (
          <div className="absolute bottom-6 left-4 right-4 bg-yellow-500 text-white p-4 rounded-xl">
            <p className="text-sm font-medium">{error}</p>
            <button
              onClick={() => setAttempt(a => a + 1)}
              className="mt-2 w-full py-2 rounded-lg bg-white text-yellow-700 font-bold text-sm"
            >
              Retry camera
            </button>
          </div>
        )}
      </div>

      {/* Manual entry */}
      <div className="bg-gray-900 p-4 space-y-2">
        <p className="text-white text-center text-sm">
          <ScanBarcode className="inline h-4 w-4 mr-1 -mt-0.5" />
          {mode === 'count'
            ? 'Count mode — scan every item on the shelf, then close to review'
            : 'Point at the barcode — keep scanning for multiple items'}
        </p>
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Keyboard className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
            <input
              type="text"
              inputMode="text"
              placeholder="Or type the code…"
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && submitManual()}
              className="w-full pl-9 pr-3 py-3 rounded-xl bg-gray-800 text-white border border-gray-700 focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
          <button
            onClick={submitManual}
            className="px-5 py-3 rounded-xl bg-primary text-white font-bold"
          >
            Add
          </button>
        </div>
      </div>
    </div>
  )
}

/** Tiny confirmation beep — no audio asset needed. */
function beep() {
  try {
    const Ctx = window.AudioContext || (window as any).webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.frequency.value = 880
    gain.gain.setValueAtTime(0.08, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.15)
    osc.connect(gain).connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + 0.15)
  } catch { /* audio is a nicety */ }
}
