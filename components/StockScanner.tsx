'use client'

import { useEffect, useRef, useState } from 'react'
import { X, ScanBarcode, Keyboard, SwitchCamera, Flashlight } from 'lucide-react'
import { BrowserMultiFormatReader } from '@zxing/browser'
import { BarcodeFormat, DecodeHintType } from '@zxing/library'

// Only the formats on part packaging — every extra format ZXing tries
// (PDF417, Aztec…) costs decode time on each frame.
const ZXING_FORMATS = [
  BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E,
  BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.QR_CODE, BarcodeFormat.DATA_MATRIX,
]
const CHECK_DIGIT_NATIVE = new Set(['ean_13', 'ean_8', 'upc_a', 'upc_e'])
const CHECK_DIGIT_ZXING = new Set([BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E])
const NATIVE_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code', 'data_matrix']

// 720p is plenty for a barcode and decodes far faster than a full-res frame;
// continuous autofocus stops the "hold it still for ages" problem.
// A remembered camera wins — phones with several back lenses often default
// to the ultra-wide, which can't focus up close on a barcode.
const CAMERA_KEY = 'stock_camera_id'
const videoConstraints = (deviceId?: string | null): MediaStreamConstraints => ({
  video: {
    ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }),
    width: { ideal: 1280 },
    height: { ideal: 720 },
    // @ts-expect-error focusMode is supported on most phones but missing from TS DOM types
    advanced: [{ focusMode: 'continuous' }],
  },
  audio: false,
})

interface StockScannerProps {
  onClose: () => void
  purpose?: 'stock' | 'serial'
  /** Called for every decoded barcode. mode tells the parent whether to add, use or recount stock. */
  onScan: (barcode: string, mode: ScanMode) => void
  /** Add `extra` more of the last-scanned barcode in one go (scan one box, tap ×10). */
  onBulk?: (barcode: string, extra: number, mode: ScanMode) => void
  /** Stop decoding while a form sits on top — keeps typing smooth. */
  paused?: boolean
  /** Mode to open in — stock checks open straight into Count. */
  initialMode?: ScanMode
  /** A stocktake/alias scan must not accidentally become a live in/out scan. */
  modeLocked?: boolean
  allowCountMode?: boolean
  countTitle?: string
  countSummary?: { units: number; unmatched: number }
  onModeChange?: (mode: ScanMode) => void
  describeCode?: (code: string, mode: ScanMode) => string | undefined
  /** Raise above other overlays when scanning from inside the edit panel (also z-50). */
  zIndex?: string
}

// A barcode counts again once it has been out of view this long — lets you
// swipe identical boxes through one after another without a fixed wait.
const REARM_MS = 750

export type ScanMode = 'in' | 'out' | 'count'

/**
 * Camera barcode scanner for the stock page.
 * Decodes the 1D formats suppliers print on part packaging (EAN-13, UPC,
 * Code128) plus QR/DataMatrix. Stays open for continuous scanning so a
 * handful of parcels can be scanned back-to-back; the same code is ignored
 * until it leaves the frame, to stop double-counting from repeated frames.
 */
export default function StockScanner({ onClose, onScan, onBulk, paused = false, initialMode = 'in', zIndex = 'z-50', purpose = 'stock', modeLocked = false, onModeChange, describeCode, allowCountMode = true, countTitle, countSummary }: StockScannerProps) {
  const pausedRef = useRef(paused)
  pausedRef.current = paused
  const [error, setError] = useState('')
  const [mode, setMode] = useState<ScanMode>(initialMode)
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([])
  const [torchAvailable, setTorchAvailable] = useState(false)
  const [torchOn, setTorchOn] = useState(false)
  const trackRef = useRef<MediaStreamTrack | null>(null)
  const [manual, setManual] = useState('')
  const [lastCode, setLastCode] = useState('')
  const videoRef = useRef<HTMLVideoElement>(null)
  // seenAt refreshes on every frame the code is visible; it only counts again
  // after it has left the frame for REARM_MS.
  const lastScanRef = useRef<{ code: string; seenAt: number }>({ code: '', seenAt: 0 })
  const absentSinceRef = useRef(0)
  useEffect(() => { absentSinceRef.current = 0 }, [paused])
  const modeRef = useRef<ScanMode>(initialMode)
  modeRef.current = mode
  const onScanRef = useRef(onScan)
  onScanRef.current = onScan

  const [attempt, setAttempt] = useState(0)
  const [engine, setEngine] = useState<'' | 'native' | 'zxing'>('')

  useEffect(() => {
    let cancelled = false
    let stream: MediaStream | null = null
    let frameTimer: ReturnType<typeof setTimeout> | null = null

    // EAN/UPC carry a check digit, so one read is trustworthy. Code 128/39
    // labels (e.g. TXPRO-11-BAT) misread on blurry frames — "TXPcQ-1MPL-BIX" —
    // so those need the same value on two reads in a row before counting.
    let candidate = { code: '', at: 0 }
    const handleCode = (raw: string, trusted: boolean) => {
      if (cancelled || pausedRef.current) return
      const code = raw.trim()
      if (!code) return
      const now = Date.now()
      const rearmed = absentSinceRef.current !== 0 && now - absentSinceRef.current >= REARM_MS
      absentSinceRef.current = 0
      const alreadyCounted = lastScanRef.current.code === code && !rearmed
      if (!trusted && !alreadyCounted) {
        if (candidate.code !== code || now - candidate.at > 800) {
          candidate = { code, at: now }
          return
        }
      }
      if (alreadyCounted) {
        lastScanRef.current.seenAt = now
        return
      }
      lastScanRef.current = { code, seenAt: now }
      setLastCode(code)
      try { navigator.vibrate?.(60) } catch { /* optional */ }
      beep()
      onScanRef.current(code, modeRef.current)
    }

    const noteAbsent = () => {
      if (!pausedRef.current && !absentSinceRef.current) absentSinceRef.current = Date.now()
      if (absentSinceRef.current && Date.now() - absentSinceRef.current >= REARM_MS) {
        lastScanRef.current = { code: '', seenAt: 0 }
        candidate = { code: '', at: 0 }
      }
    }

    const describeError = (e: any) => {
      const name = e?.name || ''
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
        return 'Camera access is blocked for this app. iPhone: Settings → Safari → Camera → Allow (or remove and re-add the home-screen app), then tap Retry. Android Chrome: padlock icon → Permissions → Camera → Allow.'
      }
      if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera found on this device — type the code in the box below instead.'
      if (name === 'NotReadableError' || name === 'AbortError') return 'The camera is in use by another app — close it and tap Retry.'
      return 'The camera did not start — tap Retry, or type the code below.'
    }

    const openCamera = async () => {
      const saved = localStorage.getItem(CAMERA_KEY)
      let media: MediaStream
      try {
        media = await navigator.mediaDevices.getUserMedia(videoConstraints(saved))
      } catch (e: any) {
        // Remembered camera gone (new phone / OS update) — forget it.
        if (!saved || e?.name === 'NotAllowedError') throw e
        localStorage.removeItem(CAMERA_KEY)
        media = await navigator.mediaDevices.getUserMedia(videoConstraints())
      }
      const track = media.getVideoTracks()[0]
      trackRef.current = track || null
      setTorchOn(false)
      setTorchAvailable(Boolean((track?.getCapabilities?.() as any)?.torch))
      // Labels are only readable once permission is granted.
      navigator.mediaDevices.enumerateDevices().then(devices => {
        const video = devices.filter(d => d.kind === 'videoinput')
        const back = video.filter(d => /back|rear|environment/i.test(d.label))
        setCameras(back.length > 1 ? back : video)
      }).catch(() => {})
      return media
    }

    const start = async () => {
      setError('')
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('This browser cannot use the camera — open the app directly in Safari/Chrome rather than inside another app, or type the code below.')
        return
      }
      const video = videoRef.current
      if (!video) return

      // Fast path: the phone's built-in barcode detector (Chrome/Android and
      // newer Safari) — hardware-accelerated, decodes in a few milliseconds.
      const Detector = (window as any).BarcodeDetector
      if (Detector) {
        try {
          const supported: string[] = await Detector.getSupportedFormats()
          const formats = NATIVE_FORMATS.filter(f => supported.includes(f))
          if (formats.includes('ean_13') || formats.includes('code_128')) {
            const detector = new Detector({ formats })
            stream = await openCamera()
            if (cancelled) { stream.getTracks().forEach(t => t.stop()); return }
            video.srcObject = stream
            await video.play()
            setEngine('native')
            const loop = async () => {
              if (cancelled) return
              try {
                if (!pausedRef.current && video.readyState >= 2) {
                  const found = await detector.detect(video)
                  if (found?.length) handleCode(found[0].rawValue, CHECK_DIGIT_NATIVE.has(found[0].format))
                  else noteAbsent()
                }
              } catch { /* a dropped frame is fine */ }
              frameTimer = setTimeout(loop, 60)
            }
            loop()
            return
          }
        } catch (e: any) {
          if (e?.name && e.name !== 'TypeError') {
            console.error('[StockScanner] camera failed:', e)
            setError(describeError(e))
            return
          }
          // Detector itself unusable — fall through to ZXing
          stream?.getTracks().forEach(t => t.stop())
          stream = null
        }
      }

      // Fallback (iPhone): ZXing runs on the main thread, so keep each look
      // cheap — decode only the aim-box strip, downscaled, ~8 times a second,
      // and never while a form is open on top.
      try {
        if (!stream) {
          stream = await openCamera()
          if (cancelled) { stream.getTracks().forEach(t => t.stop()); return }
          video.srcObject = stream
          await video.play()
        }
        const hints = new Map<DecodeHintType, any>([[DecodeHintType.POSSIBLE_FORMATS, ZXING_FORMATS]])
        const reader = new BrowserMultiFormatReader(hints)
        setEngine('zxing')
        const canvas = document.createElement('canvas')
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        const loop = () => {
          if (cancelled) return
          if (!pausedRef.current && ctx && video.readyState >= 2 && video.videoWidth) {
            const vw = video.videoWidth
            const vh = video.videoHeight
            const cw = vw * 0.8
            const ch = vh * 0.5
            const scale = Math.min(1, 800 / cw)
            canvas.width = Math.round(cw * scale)
            canvas.height = Math.round(ch * scale)
            ctx.drawImage(video, (vw - cw) / 2, (vh - ch) / 2, cw, ch, 0, 0, canvas.width, canvas.height)
            try {
              const result = reader.decodeFromCanvas(canvas)
              handleCode(result.getText(), CHECK_DIGIT_ZXING.has(result.getBarcodeFormat()))
            } catch { noteAbsent() }
          }
          frameTimer = setTimeout(loop, 120)
        }
        loop()
      } catch (e: any) {
        console.error('[StockScanner] camera failed:', e)
        setError(describeError(e))
      }
    }

    start()
    return () => {
      cancelled = true
      if (frameTimer) clearTimeout(frameTimer)
      stream?.getTracks().forEach(t => t.stop())
    }
  }, [attempt])

  const switchCamera = () => {
    if (cameras.length < 2) return
    const current = trackRef.current?.getSettings().deviceId
    const idx = cameras.findIndex(c => c.deviceId === current)
    const next = cameras[(idx + 1) % cameras.length]
    localStorage.setItem(CAMERA_KEY, next.deviceId)
    setAttempt(a => a + 1)
  }

  const toggleTorch = async () => {
    const track = trackRef.current
    if (!track) return
    try {
      await track.applyConstraints({ advanced: [{ torch: !torchOn } as any] })
      setTorchOn(!torchOn)
    } catch { setTorchAvailable(false) }
  }

  const changeMode = (next: ScanMode) => {
    if (modeLocked || next === mode) return
    modeRef.current = next
    setMode(next)
    setLastCode('')
    onModeChange?.(next)
  }

  const submitManual = () => {
    const code = manual.trim()
    if (!code || pausedRef.current) return
    lastScanRef.current = { code, seenAt: Date.now() }
    absentSinceRef.current = 0
    setLastCode(code)
    setManual('')
    onScan(code, mode)
  }

  return (
    <div className={`fixed inset-0 bg-black bg-opacity-90 ${zIndex} flex flex-col`}>
      {/* Header */}
      <div className="bg-gray-900 p-4 flex items-center justify-between">
        <div>
          <h2 className="text-white text-lg font-bold">{purpose === 'serial' ? 'Scan console serial number' : mode === 'count' ? countTitle || 'Stock count' : modeLocked ? 'Attach barcode' : 'Scan Barcode'}</h2>
          {mode === 'count' && countSummary && <p className="text-sm text-white font-semibold">{countSummary.units} scanned{countSummary.unmatched? ` · ${countSummary.unmatched} unmatched`:''}</p>}
          {engine && (
            <p className={`text-[11px] font-semibold ${engine === 'native' ? 'text-green-400' : 'text-amber-400'}`}>
              {engine === 'native' ? 'Fast scanner (built-in)' : 'Compatibility scanner'}
            </p>
          )}
        </div>
        <div className="flex items-center gap-1">
          {torchAvailable && (
            <button
              onClick={toggleTorch}
              className={`p-2 rounded-lg ${torchOn ? 'bg-yellow-400 text-gray-900' : 'text-white hover:bg-gray-800'}`}
              aria-label="Toggle torch"
            >
              <Flashlight className="h-6 w-6" />
            </button>
          )}
          {cameras.length > 1 && (
            <button
              onClick={switchCamera}
              className="flex items-center gap-1 text-white px-2 py-2 hover:bg-gray-800 rounded-lg text-xs font-bold"
              aria-label="Switch camera"
            >
              <SwitchCamera className="h-6 w-6" />
              {Math.max(1, cameras.findIndex(c => c.deviceId === trackRef.current?.getSettings().deviceId) + 1)}/{cameras.length}
            </button>
          )}
          <button
            onClick={onClose}
            className="text-white p-2 hover:bg-gray-800 rounded-lg"
            aria-label="Close scanner"
          >
            <X className="h-6 w-6" />
          </button>
        </div>
      </div>

      {/* In / Out / Count toggle */}
      {purpose === "stock" && !modeLocked && <div className="bg-gray-900 px-4 pb-3 flex gap-2">
        <button
          onClick={() => changeMode('in')}
          className={`flex-1 py-2 rounded-xl font-bold text-sm ${mode === 'in' ? 'bg-green-600 text-white' : 'bg-gray-700 text-gray-300'}`}
        >
          Scan IN (+1)
        </button>
        <button
          onClick={() => changeMode('out')}
          className={`flex-1 py-2 rounded-xl font-bold text-sm ${mode === 'out' ? 'bg-red-600 text-white' : 'bg-gray-700 text-gray-300'}`}
        >
          Scan OUT (−1)
        </button>
        {allowCountMode && <button
          onClick={() => changeMode('count')}
          className={`flex-1 py-2 rounded-xl font-bold text-sm ${mode === 'count' ? 'bg-indigo-600 text-white' : 'bg-gray-700 text-gray-300'}`}
        >
          Count
        </button>}
      </div>}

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
            {describeCode?.(lastCode, mode) || lastCode}
          </div>
        )}

        {/* Multiples: scan one box, tap how many more of the same */}
        {lastCode && onBulk && !paused && !error && (
          <div className="absolute bottom-4 left-4 right-4 bg-black/70 rounded-2xl p-3">
            <p className="text-white text-xs font-semibold text-center mb-2">
              More of the same box? {mode === 'out' ? 'Take out' : mode === 'count' ? 'Count' : 'Add'} extra:
            </p>
            <div className="flex gap-2">
              {[1, 5, 10].map(extra => (
                <button
                  key={extra}
                  onClick={() => onBulk(lastCode, extra, mode)}
                  className={`flex-1 py-3 rounded-xl font-black text-lg text-white active:scale-95 transition-transform ${
                    mode === 'out' ? 'bg-red-600' : mode === 'count' ? 'bg-indigo-600' : 'bg-green-600'
                  }`}
                >
                  {mode === 'out' ? '−' : '+'}{extra}
                </button>
              ))}
            </div>
            <p className="text-gray-300 text-[11px] text-center mt-2">
              Move each box out of view before scanning the next, or use the buttons above.
            </p>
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
          {purpose === 'serial' ? 'Point the camera at the serial-number barcode' : mode === 'count'
            ? 'Scan every item, then view results'
            : 'Point at the barcode — keep scanning for multiple items'}
        </p>
        {cameras.length > 1 && (
          <p className="text-gray-400 text-center text-[11px]">
            Slow to read or blurry up close? Tap <SwitchCamera className="inline h-3 w-3 -mt-0.5" /> to try another lens — it's remembered.
          </p>
        )}
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Keyboard className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
            <input
              type="text"
              inputMode="text"
              placeholder={purpose === 'serial' ? 'Or type the serial number…' : 'Or type the code…'}
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && submitManual()}
              className="w-full pl-9 pr-3 py-3 rounded-xl bg-gray-800 text-white border border-gray-700 focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
          <button
            onClick={submitManual}
            disabled={paused}
            className="px-5 py-3 rounded-xl bg-primary text-white font-bold"
          >
            {purpose === 'serial' ? 'Use serial' : 'Add'}
          </button>
        </div>
        {mode==='count'&&<button onClick={onClose} className="w-full rounded-xl bg-indigo-600 text-white font-bold py-4">View results{countSummary?` · ${countSummary.units} scanned`:''}</button>}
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
