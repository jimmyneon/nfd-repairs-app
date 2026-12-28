'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase-browser'
import { Search, Home, Bell, Settings, ScanBarcode, Plus, Minus, Trash2, X, Barcode, ClipboardCheck, Check, Pencil } from 'lucide-react'
import Link from 'next/link'
import StockScanner, { type ScanMode } from '@/components/StockScanner'
import SlideUpPanel from '@/components/SlideUpPanel'
import { STOCK_CATEGORIES, type StockItem } from '@/lib/stock'
import { observeCount, needsRecount, prepareCheck, isCheckSubmission, type StockCount, type CheckSubmission } from '@/lib/stock-check'

export const dynamic = 'force-dynamic'

const CATEGORY_LABELS: Record<string, string> = {
  screen: 'Screens',
  battery: 'Batteries',
  other: 'Other',
}

const CATEGORY_SINGULAR: Record<string, string> = {
  screen: 'Screen',
  battery: 'Battery',
  other: 'Other',
}

const STOCK_MAKES = ['iPhone', 'iPad', 'Other'] as const

type Toast = { text: string; kind: 'ok' | 'err' } | null

// Queued offline-first operations, synced to the server in order.
// (Entries saved before 'kind' existed are count changes.)
type PendingChange =
  | { id: string; kind?: 'delta'; itemId: string; delta: number; barcode?: string }
  | { id: string; kind: 'create'; itemId: string; item: StockItem }
  | { id: string; kind: 'attach'; itemId: string; barcode: string }

function isToday(iso: string | null) {
  return Boolean(iso) && new Date(iso!).toDateString() === new Date().toDateString()
}

function describeCheck(iso: string | null) {
  if (!iso) return 'never'
  const d = new Date(iso)
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  if (isToday(iso)) return `today ${time}`
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 864e5)
  return days === 1 ? `yesterday ${time}` : `${days} days ago`
}

type RecentScan = { at: string; delta: number; action: string; scanned: boolean; item: string | null }

function timeAgo(iso: string) {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  return `${days}d ago`
}

const PENDING_KEY = 'stock_pending_v1'
const CHECK_KEY = 'stock_check_v1'
const CHECK_SUBMISSION_KEY = 'stock_check_submission_v1'
const ITEMS_CACHE_KEY = 'stock_items_cache_v1'

export default function StockPage() {
  const [sameDay, setSameDay] = useState(false)
  const [savingCapacity, setSavingCapacity] = useState(false)
  const [held, setHeld] = useState<Record<string, number> | null>(null)
  const [items, setItems] = useState<StockItem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [searchTerm, setSearchTerm] = useState('')
  const [category, setCategory] = useState<string>('all')
  const [unreadCount, setUnreadCount] = useState(0)

  const [showScanner, setShowScanner] = useState(false)
  const [attachBarcodeTo, setAttachBarcodeTo] = useState<string | null>(null)
  const [pendingBarcode, setPendingBarcode] = useState<string | null>(null)
  // Stocktake: barcode → counted tally built during Count mode, applied on review.
  const countSessionRef = useRef<Map<string, StockCount>>(new Map())
  const submissionRef = useRef<CheckSubmission | null>(null)
  const submittingRef = useRef(false)
  const [submission, setSubmission] = useState<CheckSubmission | null>(null)
  const [savingCheck, setSavingCheck] = useState(false)
  const [checkError, setCheckError] = useState('')
  // Bumped whenever countSessionRef changes so the check panel re-renders.
  const [countVersion, setCountVersion] = useState(0)
  const [showStockCheck, setShowStockCheck] = useState(false)
  const [scannerMode, setScannerMode] = useState<ScanMode>('in')
  const [lastCheckAt, setLastCheckAt] = useState<string | null>(null)
  const [editFromCheck, setEditFromCheck] = useState(false)
  const [showAddItem, setShowAddItem] = useState(false)
  const [editItem, setEditItem] = useState<StockItem | null>(null)
  const [toast, setToast] = useState<Toast>(null)
  // Per-item demand from jobs + scans (id → per_week / suggested minimum).
  const [usage, setUsage] = useState<Record<string, { per_week: number; suggested: number }>>({})
  const [recent, setRecent] = useState<RecentScan[]>([])
  const [showRecent, setShowRecent] = useState(false)

  const supabase = createClient() as any

  const flash = (text: string, kind: 'ok' | 'err' = 'ok') => {
    setToast({ text, kind })
    setTimeout(() => setToast(null), 3500)
  }

  const persistCheck = () => {
    try {
      if (countSessionRef.current.size) localStorage.setItem(CHECK_KEY, JSON.stringify([...countSessionRef.current]))
      else localStorage.removeItem(CHECK_KEY)
      return true
    } catch {
      setCheckError('This device could not save the draft locally. Keep this page open.')
      return false
    }
  }
  const updateCount = (id: string, quantity: number | null) => {
    if (submissionRef.current) return
    if (quantity === null) countSessionRef.current.delete(id)
    else {
      const item = itemsRef.current.find(i => i.id === id)
      if (!item) return
      countSessionRef.current.set(id, observeCount(item, quantity, countSessionRef.current.get(id)))
    }
    persistCheck()
    setCountVersion(v => v + 1)
  }
  const setPendingSubmission = (value: CheckSubmission | null) => {
    try {
      if (value) localStorage.setItem(CHECK_SUBMISSION_KEY, JSON.stringify(value))
      else localStorage.removeItem(CHECK_SUBMISSION_KEY)
    } catch { return false }
    submissionRef.current = value
    setSubmission(value)
    return true
  }

  // ---- Offline-first scan queue ------------------------------------------
  // Every scan/± changes the count on screen instantly and is appended to a
  // queue persisted in localStorage; the queue syncs to the server in the
  // background, in order, retrying until it lands. Server reloads always
  // re-apply still-pending changes so counts never jump backwards.
  const itemsRef = useRef<StockItem[]>([])
  const serverItemsRef = useRef<StockItem[]>([])
  const pendingRef = useRef<PendingChange[]>([])
  const flushingRef = useRef(false)
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [pendingCount, setPendingCount] = useState(0)
  const [syncOffline, setSyncOffline] = useState(false)

  const applyPending = (base: StockItem[]) => {
    let list = [...base]
    const known = new Set(base.map(i => i.id))
    for (const p of pendingRef.current) {
      if (p.kind === 'create' && !known.has(p.item.id)) {
        list.push(p.item)
        known.add(p.item.id)
      }
    }
    for (const p of pendingRef.current) {
      if (p.kind === 'attach') {
        list = list.map(i => i.id === p.itemId && !i.barcodes.includes(p.barcode)
          ? { ...i, barcodes: [...i.barcodes, p.barcode] } : i)
      } else if (p.kind !== 'create') {
        list = list.map(i => i.id === p.itemId ? { ...i, quantity: Math.max(0, i.quantity + p.delta) } : i)
      }
    }
    return list.sort((a, b) => a.name.localeCompare(b.name))
  }

  const showItems = (base: StockItem[]) => {
    const next = applyPending(base)
    itemsRef.current = next
    setItems(next)
  }

  const persistPending = () => {
    try { localStorage.setItem(PENDING_KEY, JSON.stringify(pendingRef.current)) } catch { /* storage full/private */ }
    setPendingCount(pendingRef.current.length)
  }

  const loadSeq = useRef(0)
  const loadItems = async () => {
    // Overlapping reloads (realtime + post-sync) can return out of order —
    // only the newest request may update the list.
    const seq = ++loadSeq.current
    try {
      const res = await fetch('/api/stock')
      const data = await res.json().catch(() => ({}))
      if (seq !== loadSeq.current) return
      // An in-flight queue operation may already be in this response but
      // still be in the optimistic overlay. Fetch again after it settles.
      if (flushingRef.current) { scheduleReload(); return }
      if (!res.ok) throw new Error(data.error || `Could not load stock (HTTP ${res.status})`)
      serverItemsRef.current = data.items || []
      setSameDay(data.sameDay === true)
      setHeld(data.held ?? null)
      setLastCheckAt(data.last_check_at ?? null)
      if (Array.isArray(data.recent)) setRecent(data.recent)
      fetch('/api/stock/usage').then(r => r.ok ? r.json() : null).then(d => {
        if (d?.usage) setUsage(d.usage)
      }).catch(() => { /* suggestions are best-effort */ })
      try { localStorage.setItem(ITEMS_CACHE_KEY, JSON.stringify(serverItemsRef.current)) } catch { /* ignore */ }
      showItems(serverItemsRef.current)
      setLoadError('')
    } catch (e: any) {
      if (seq !== loadSeq.current) return
      // Keep showing the cached list — scanning still works offline.
      if (itemsRef.current.length === 0) setLoadError(e.message || 'Could not load stock')
    }
    setLoading(false)
  }

  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scheduleReload = () => {
    if (reloadTimer.current) clearTimeout(reloadTimer.current)
    reloadTimer.current = setTimeout(loadItems, 800)
  }

  const flushQueue = async () => {
    if (flushingRef.current) return
    flushingRef.current = true
    if (retryTimer.current) { clearTimeout(retryTimer.current); retryTimer.current = null }
    let synced = false
    try {
      while (pendingRef.current.length > 0) {
        const change = pendingRef.current[0]
        let res: Response
        try {
          res = change.kind === 'create'
            ? await fetch('/api/stock', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...change.item, id: change.item.id }),
              })
            : change.kind === 'attach'
              ? await fetch(`/api/stock/${change.itemId}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ add_barcode: change.barcode }),
                })
              : await fetch('/api/stock/scan', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ item_id: change.itemId, delta: change.delta, barcode: change.barcode, operation_id: change.id }),
                })
        } catch {
          setSyncOffline(true)
          retryTimer.current = setTimeout(flushQueue, 4000)
          return
        }
        if (res.status >= 500 || [401, 403, 408, 429].includes(res.status)) {
          setSyncOffline(true)
          retryTimer.current = setTimeout(flushQueue, 4000)
          return
        }
        // 2xx = saved; other 4xx (e.g. item deleted) can never succeed — drop it.
        const data = await res.json().catch(() => ({} as any))
        if (!res.ok || data.warning) {
          const message = data.error || data.warning || 'A change could not be saved'
          flash(message, 'err')
          if ((change.kind === 'attach' || change.kind === 'create') && countSessionRef.current.has(change.itemId)) {
            updateCount(change.itemId, null)
            setCheckError(message + ' — recount the affected item before saving.')
          }
        }
        if (res.ok && data.item) {
          const previous = serverItemsRef.current.find(i => i.id === change.itemId)
          const item: StockItem = { ...previous, ...data.item, barcodes: data.item.barcodes ?? previous?.barcodes ?? [] }
          serverItemsRef.current = [...serverItemsRef.current.filter(i => i.id !== change.itemId), item]
          // New catalogue entries created during a count start at zero. Only
          // adopt the server's version once their creation actually succeeds.
          const observation = countSessionRef.current.get(item.id)
          if (change.kind === 'create' && !data.warning && observation && observation.expected === 0 &&
              !observation.version && item.quantity === 0 && item.updated_at) {
            countSessionRef.current.set(item.id, { ...observation, version: item.updated_at })
            persistCheck()
            setCountVersion(v => v + 1)
          }
        }
        pendingRef.current = pendingRef.current.filter(p => p.id !== change.id)
        // Never let a stale optimistic snapshot jump back after a save.
        ++loadSeq.current
        persistPending()
        try { localStorage.setItem(ITEMS_CACHE_KEY, JSON.stringify(serverItemsRef.current)) } catch { /* cache only */ }
        showItems(serverItemsRef.current)
        setSyncOffline(false)
        synced = true
      }
    } finally {
      flushingRef.current = false
    }
    if (synced) scheduleReload()
  }

  const enqueue = (op: PendingChange) => {
    pendingRef.current = [...pendingRef.current, op]
    persistPending()
    showItems(serverItemsRef.current)
    flushQueue()
  }
  const opId = () => crypto.randomUUID()

  /** Record a quantity change locally right now, sync it in the background. */
  const queueChange = (itemId: string, delta: number, barcode?: string) =>
    enqueue({ id: opId(), kind: 'delta', itemId, delta, barcode })

  /** New item exists on this phone immediately; created on the server behind the scenes. */
  const queueCreate = (draft: Omit<StockItem, 'id'>) => {
    const item: StockItem = { ...draft, id: crypto.randomUUID() }
    enqueue({ id: opId(), kind: 'create', itemId: item.id, item })
    return item
  }

  /** Attach a barcode to an item locally now, server behind the scenes. */
  const queueAttach = (itemId: string, barcode: string) =>
    enqueue({ id: opId(), kind: 'attach', itemId, barcode })

  const loadUnreadNotifications = async () => {
    const { count } = await supabase
      .from('notifications')
      .select('*', { count: 'exact', head: true })
      .eq('is_read', false)
    setUnreadCount(count || 0)
  }

  useEffect(() => {
    try {
      pendingRef.current = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]')
      setPendingCount(pendingRef.current.length)
      const savedCheck = JSON.parse(localStorage.getItem(CHECK_KEY) || '[]')
      if (Array.isArray(savedCheck) && savedCheck.length) {
        // Older drafts have counts but no version. Keep them visible and
        // require a recount rather than silently applying an old observation.
        countSessionRef.current = new Map(savedCheck.map(([id, value]) => [
          id, typeof value === 'number' ? { counted: value, expected: null, version: null } : value,
        ]))
        setCountVersion(v => v + 1)
      }
      const savedSubmission = JSON.parse(localStorage.getItem(CHECK_SUBMISSION_KEY) || 'null')
      if (isCheckSubmission(savedSubmission)) {
        submissionRef.current = savedSubmission
        setSubmission(savedSubmission)
        setShowStockCheck(true)
      }
      const cached = JSON.parse(localStorage.getItem(ITEMS_CACHE_KEY) || 'null')
      if (Array.isArray(cached)) {
        serverItemsRef.current = cached
        showItems(cached)
        setLoading(false)
      }
      // The afternoon order-list notification links here with ?order=1.
      if (new URLSearchParams(window.location.search).get('order')) setCategory('order')
    } catch { /* corrupt cache — fall back to network */ }
    loadItems()
    flushQueue()
    loadUnreadNotifications()
    const onOnline = () => flushQueue()
    window.addEventListener('online', onOnline)

    const sub = supabase
      .channel('stock-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stock_items' }, () => scheduleReload())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stock_barcodes' }, () => scheduleReload())
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications' }, () => loadUnreadNotifications())
      .subscribe()

    return () => {
      sub.unsubscribe()
      window.removeEventListener('online', onOnline)
      if (retryTimer.current) clearTimeout(retryTimer.current)
    }
  }, [])

  // Items at or below their reorder level — the order list the afternoon check
  // and the "To order" chip both use. Order-on-demand parts only join it
  // once a job actually needs one (order_needed, set by job matching).
  const lowItems = useMemo(
    () => items.filter(i =>
      i.quantity <= (i.reorder_level ?? 0) && (!i.order_on_demand || i.order_needed)
    ),
    [items]
  )

  const filtered = useMemo(() => {
    let list = category === 'order' ? lowItems : items
    if (category !== 'all' && category !== 'order') list = list.filter(i => i.category === category)
    if (searchTerm) {
      const tokens = searchTerm.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
      list = list.filter(i => {
        const hay = `${i.name} ${i.device_make || ''} ${i.device_model || ''} ${i.barcodes.join(' ')}`.toLowerCase()
        return tokens.every(t => hay.includes(t))
      })
    }
    return list
  }, [items, category, searchTerm, lowItems])

  const counts = useMemo(() => ({
    all: items.length,
    order: lowItems.length,
    screen: items.filter(i => i.category === 'screen').length,
    battery: items.filter(i => i.category === 'battery').length,
    other: items.filter(i => i.category === 'other').length,
  }), [items, lowItems])

  const outOfStock = items.filter(i => i.quantity === 0).length

  const totals = useMemo(() => {
    const sum = (cat?: string) => items.filter(i => !cat || i.category === cat).reduce((n, i) => n + i.quantity, 0)
    return { units: sum(), screen: sum('screen'), battery: sum('battery'), other: sum('other') }
  }, [items])

  const checkInProgress = Boolean(submission) || (countVersion >= 0 && countSessionRef.current.size > 0)

  const startStockCheck = () => setShowStockCheck(true)

  const finishStockCheck = async (zeroUnchecked = false) => {
    if (submittingRef.current) return
    if (pendingRef.current.length || flushingRef.current) {
      setCheckError('Wait for pending stock changes to sync before saving the check.')
      return
    }
    let request = submissionRef.current
    if (!request) {
      const review = prepareCheck(itemsRef.current, countSessionRef.current, zeroUnchecked)
      if (review.conflicts.length || !review.counts.length) {
        setCheckError('Review any changed or missing stock lines and recount them first.')
        return
      }
      const description = review.full ? 'full stock check' : 'partial stock check'
      if (!window.confirm(`Save this ${description}? ${review.counts.length} lines reviewed, ${review.corrected} quantities to correct. Unchecked lines are not changed unless explicitly marked zero.`)) return
      request = { check_id: crypto.randomUUID(), full: review.full, counts: review.counts }
      if (!setPendingSubmission(request)) {
        setCheckError('This device could not safely store the save request. No counts have been submitted.')
        return
      }
    }
    submittingRef.current = true
    setSavingCheck(true)
    setCheckError('')
    try {
      const res = await fetch('/api/stock/check', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
      })
      const data = await res.json().catch(() => ({}))
      if (res.status === 409 || res.status === 400) {
        // No writes occurred. Preserve observations and refresh the stock
        // versions; a changed line must be reset and physically recounted.
        if (!setPendingSubmission(null)) throw new Error('Could not clear the saved request on this device')
        setCheckError(data.error || 'Stock changed during the count. Recount the affected lines.')
        await loadItems()
        return
      }
      if (!res.ok || data.check_id !== request.check_id || !data.checked_at ||
          typeof data.corrected !== 'number' || typeof data.full !== 'boolean') {
        throw new Error(data.error || 'No confirmed save receipt. Retry to check whether it was saved.')
      }
      // An acknowledged receipt is the only way a submitted draft is cleared.
      countSessionRef.current = new Map()
      persistCheck()
      setCountVersion(v => v + 1)
      if (!setPendingSubmission(null)) throw new Error('Saved on server, but this device could not clear the receipt. Retry to confirm.')
      if (data.full) setLastCheckAt(data.checked_at)
      setShowStockCheck(false)
      flash(`${data.full ? 'Full' : 'Partial'} stock check saved — ${data.corrected} corrected`)
      await loadItems()
    } catch (error: any) {
      setCheckError(error.message || 'Could not confirm the save. Retry; your counts are retained.')
    } finally {
      submittingRef.current = false
      setSavingCheck(false)
    }
  }

  /** "+5 more of the same" from the scanner — one queued change, not five. */
  const handleBulk = (barcode: string, extra: number, mode: ScanMode) => {
    if (attachBarcodeTo) return
    const found = itemsRef.current.find(i => i.barcodes.includes(barcode))
    if (!found) {
      flash('Save the new item first — its form has a quantity', 'err')
      return
    }
    if (mode === 'count') {
      const counted = (countSessionRef.current.get(found.id)?.counted ?? 0) + extra
      updateCount(found.id, counted)
      flash(`${found.name}: counted ${counted}`)
      return
    }
    const delta = mode === 'out' ? -Math.min(extra, found.quantity) : extra
    if (delta === 0) {
      flash(`${found.name} is already at 0`, 'err')
      return
    }
    queueChange(found.id, delta, barcode)
    flash(`${found.name} → ${found.quantity + delta}`)
  }

  /** Every camera decode or manual code comes through here. */
  const handleScan = async (barcode: string, mode: ScanMode) => {
    // Count mode: stocktake — tally locally, nothing is written until the
    // review is confirmed. Lookup happens against the loaded items, no API.
    if (mode === 'count' && !attachBarcodeTo) {
      if (submissionRef.current) return
      const found = itemsRef.current.find(i => i.barcodes.includes(barcode))
      if (!found) {
        if (pendingBarcode) {
          flash('Finish naming the current item first', 'err')
          return
        }
        setPendingBarcode(barcode)
        return
      }
      const counted = (countSessionRef.current.get(found.id)?.counted ?? 0) + 1
      updateCount(found.id, counted)
      flash(`${found.name}: counted ${counted}`)
      return
    }

    // Scanning from the edit panel attaches the code to that item instead
    // of counting stock.
    if (attachBarcodeTo) {
      const owner = itemsRef.current.find(i => i.barcodes.includes(barcode))
      const target = itemsRef.current.find(i => i.id === attachBarcodeTo)
      if (owner && owner.id !== attachBarcodeTo) {
        flash(`That barcode is already on ${owner.name}`, 'err')
        return
      }
      queueAttach(attachBarcodeTo, barcode)
      flash(`Barcode added to ${target?.name || 'item'}`)
      setAttachBarcodeTo(null)
      setShowScanner(false)
      return
    }
    // In/Out: look the barcode up in the local list — no network wait.
    const found = itemsRef.current.find(i => i.barcodes.includes(barcode))
    if (!found) {
      // Unknown barcode → ask for a name, register it against the new item.
      if (pendingBarcode) {
        flash('Finish naming the current item first', 'err')
        return
      }
      setPendingBarcode(barcode)
      return
    }
    const delta = mode === 'out' ? -1 : 1
    if (delta < 0 && found.quantity === 0) {
      flash(`${found.name} is already at 0`, 'err')
      return
    }
    queueChange(found.id, delta, barcode)
    flash(`${found.name} → ${Math.max(0, found.quantity + delta)}`)
  }

  const adjustQuantity = (item: StockItem, delta: number) => {
    if (delta < 0 && item.quantity === 0) return
    queueChange(item.id, delta)
  }

  // Items whose proven demand suggests a higher minimum than they have.
  const suggestions = useMemo(
    () => items.filter(i => (usage[i.id]?.suggested ?? 0) > (i.reorder_level ?? 0)),
    [items, usage]
  )

  // Suggested order quantity ≈ a week of demand minus what's on the shelf.
  const orderQty = (i: StockItem) =>
    usage[i.id] ? Math.max(1, Math.ceil(usage[i.id].per_week) - i.quantity) : null

  const patchItem = async (item: StockItem, body: Record<string, any>) => {
    const res = await fetch(`/api/stock/${item.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      flash(`Could not save ${item.name}`, 'err')
      return false
    }
    serverItemsRef.current = serverItemsRef.current.map(i => i.id === item.id ? { ...i, ...body } : i)
    showItems(serverItemsRef.current)
    return true
  }

  const saveMinimum = (item: StockItem, level: number) => patchItem(item, { reorder_level: level })
  const toggleOnOrder = (item: StockItem) => patchItem(item, { on_order: !item.on_order })

  /** Order list as plain text for pasting into the supplier's order. */
  const copyOrderList = async () => {
    const lines = filtered.filter(i => !i.on_order).map(i =>
      `${i.name} — ${i.quantity} left${orderQty(i) ? ` — order ~${orderQty(i)}` : ''}`
    )
    if (lines.length === 0) {
      flash('Nothing to copy', 'err')
      return
    }
    const text = `Stock order ${new Date().toLocaleDateString('en-GB')}\n${lines.join('\n')}`
    try {
      await navigator.clipboard.writeText(text)
      flash(`${lines.length} item order list copied`)
    } catch {
      flash('Could not copy — long-press to select instead', 'err')
    }
  }

  const applySuggestions = async () => {
    let done = 0
    for (const i of suggestions) {
      if (await saveMinimum(i, usage[i.id].suggested)) done++
    }
    flash(done ? `${done} minimum${done === 1 ? '' : 's'} updated from job history` : 'Could not save minimums', done ? 'ok' : 'err')
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      {/* Header */}
      <header className="bg-white dark:bg-gray-800 shadow-sm sticky top-0 z-10">
        <div className="px-4 py-3">
          <div className="flex items-center justify-between mb-3">
            <h1 className="text-xl font-bold text-gray-900 dark:text-white">Stock</h1>
            <div className="flex items-center space-x-3">
              <Link href="/app/jobs" className="text-gray-600 hover:text-primary" title="Home">
                <Home className="h-6 w-6" />
              </Link>
              <Link href="/app/notifications" className="relative text-gray-600 hover:text-primary">
                <Bell className="h-6 w-6" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 bg-red-500 text-white text-xs rounded-full h-5 w-5 flex items-center justify-center">
                    {unreadCount}
                  </span>
                )}
              </Link>
              <Link href="/app/settings" className="text-gray-600 hover:text-primary">
                <Settings className="h-6 w-6" />
              </Link>
            </div>
          </div>

          {/* Scan + Add buttons */}
          <div className="flex gap-2 mb-3">
            <button
              onClick={() => { setScannerMode('in'); setShowScanner(true) }}
              className="flex-1 h-14 bg-primary text-white rounded-xl font-bold text-lg shadow-md flex items-center justify-center gap-2 active:scale-95 transition-transform"
            >
              <ScanBarcode className="h-6 w-6" />
              Scan
            </button>
            <button
              onClick={startStockCheck}
              className="h-14 px-4 bg-indigo-600 text-white rounded-xl font-bold flex items-center gap-2 active:scale-95 transition-transform"
            >
              <ClipboardCheck className="h-5 w-5" />
              Check
            </button>
            <button
              onClick={() => setShowAddItem(true)}
              className="h-14 px-4 bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-white rounded-xl font-bold flex items-center gap-2"
            >
              <Plus className="h-5 w-5" />
              New
            </button>
          </div>

          {/* Totals */}
          {items.length > 0 && (
            <div className="grid grid-cols-3 gap-2 mb-3">
              {[
                { label: 'Total units', value: totals.units, cls: 'text-gray-900 dark:text-white' },
                { label: 'Screens', value: totals.screen, cls: 'text-blue-600 dark:text-blue-400' },
                { label: 'Batteries', value: totals.battery, cls: 'text-green-600 dark:text-green-400' },
              ].map(t => (
                <div key={t.label} className="bg-gray-50 dark:bg-gray-700/60 rounded-xl px-3 py-2 text-center">
                  <p className={`text-2xl font-black leading-tight ${t.cls}`}>{t.value}</p>
                  <p className="text-[11px] font-semibold text-gray-500 dark:text-gray-400">{t.label}</p>
                </div>
              ))}
            </div>
          )}
          {items.length > 0 && (
            <p className={`mb-3 text-xs font-semibold ${isToday(lastCheckAt) ? 'text-green-600 dark:text-green-400' : 'text-amber-600 dark:text-amber-400'}`}>
              {items.length} item{items.length === 1 ? '' : 's'}{totals.other ? ` · ${totals.other} other part${totals.other === 1 ? '' : 's'}` : ''} · Last stock check: {describeCheck(lastCheckAt)}
            </p>
          )}

          {checkInProgress && !showStockCheck && (
            <button
              onClick={startStockCheck}
              className="w-full mb-3 py-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 font-bold text-sm"
            >
              {submission ? 'Stock check awaiting save confirmation' : `Stock check in progress — ${countSessionRef.current.size} of ${items.length} counted`} · Resume
            </button>
          )}

          {/* Search */}
          <div className="relative mb-3">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-gray-400" />
            <input
              type="text"
              placeholder="Search items or barcodes..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full h-14 pl-10 pr-4 border border-gray-300 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
            />
          </div>

          {/* Category chips */}
          <div className="flex gap-2 overflow-x-auto pb-1">
            {(['all', 'order', ...STOCK_CATEGORIES] as const).map(c => (
              <button
                key={c}
                onClick={() => setCategory(c)}
                className={`px-4 py-2 rounded-full font-bold text-sm whitespace-nowrap ${
                  category === c
                    ? c === 'order' ? 'bg-amber-500 text-white' : 'bg-primary text-white'
                    : c === 'order' && counts.order > 0
                      ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300'
                      : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300'
                }`}
              >
                {c === 'all' ? 'All' : c === 'order' ? 'To order' : CATEGORY_LABELS[c]} ({counts[c]})
              </button>
            ))}
          </div>

          {pendingCount > 0 && (
            <p className={`mt-2 text-xs font-semibold ${syncOffline ? 'text-amber-600 dark:text-amber-400' : 'text-gray-500 dark:text-gray-400'}`}>
              {syncOffline
                ? `No connection — ${pendingCount} change${pendingCount === 1 ? '' : 's'} saved on this phone, will sync automatically`
                : `Syncing ${pendingCount} change${pendingCount === 1 ? '' : 's'}…`}
            </p>
          )}

          {outOfStock > 0 && (
            <p className="mt-2 text-sm font-semibold text-red-600 dark:text-red-400">
              {outOfStock} item{outOfStock === 1 ? '' : 's'} out of stock
            </p>
          )}

          {category === 'order' && (
            <div className="mt-2 flex gap-2">
              {filtered.length > 0 && (
                <button
                  onClick={copyOrderList}
                  className="flex-1 py-2.5 rounded-xl bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 font-bold text-sm"
                >
                  Copy order list
                </button>
              )}
              {suggestions.length > 0 && (
                <button
                  onClick={applySuggestions}
                  className="flex-1 py-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 font-bold text-sm"
                >
                  Apply {suggestions.length} minimum{suggestions.length === 1 ? '' : 's'} from job history
                </button>
              )}
            </div>
          )}
        </div>
      </header>

      {/* Item list */}
      <main className="p-4 space-y-3">
        <button type="button" aria-pressed={sameDay} disabled={loading || savingCapacity}
          className={'w-full rounded-xl p-3 text-sm font-semibold ' + (sameDay ? 'bg-green-700 text-white' : 'bg-gray-200 text-gray-800')}
          onClick={async () => {
            setSavingCapacity(true)
            try {
              const res = await fetch('/api/stock', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sameDay: !sameDay }) })
              if (!res.ok) throw new Error()
              setSameDay(!sameDay)
              await loadItems()
            } catch { flash('Could not update same-day availability', 'err') }
            finally { setSavingCapacity(false) }
          }}>
          Same-day iPhone screens online · {sameDay ? 'On for today' : 'Off'} · Resets nightly
        </button>
        {loadError && (
          <div className="bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-xl p-4 text-red-700 dark:text-red-300 text-sm font-medium">
            {loadError}
          </div>
        )}

        {filtered.length === 0 && !loadError && (
          <div className="text-center py-12">
            <ScanBarcode className="h-12 w-12 text-gray-300 dark:text-gray-600 mx-auto mb-3" />
            <p className="text-gray-500 dark:text-gray-400 font-medium">
              {items.length === 0
                ? 'No stock yet — scan your first barcode to add an item'
                : category === 'order'
                  ? 'Nothing to order — everything is above its reorder level'
                  : 'Nothing matches that search'}
            </p>
          </div>
        )}

        {filtered.map(item => (
          <div
            key={item.id}
            className={`bg-white dark:bg-gray-800 rounded-2xl p-4 shadow-sm border ${
              item.quantity === 0
                ? 'border-red-200 dark:border-red-800'
                : 'border-gray-200 dark:border-gray-700'
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <button className="flex-1 text-left" onClick={() => setEditItem(item)}>
                <p className="font-bold text-gray-900 dark:text-white leading-tight">{item.name}</p>
                {!!held?.[item.id] && <p className="text-sm font-medium text-amber-700 dark:text-amber-300">{held[item.id]} held · {Math.max(0, item.quantity - held[item.id])} available</p>}
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                  {CATEGORY_LABELS[item.category] || item.category}
                  {item.device_model ? ` · ${[item.device_make, item.device_model].filter(Boolean).join(' ')}` : ''}
                  {' · '}{item.barcodes.length} barcode{item.barcodes.length === 1 ? '' : 's'}
                  {category === 'order' && ` · order at ${item.reorder_level ?? 0}`}
                  {item.on_order && <span className="text-green-600 dark:text-green-400 font-bold"> · ordered ✓</span>}
                  {item.order_on_demand && !item.order_needed && <span className="text-gray-400"> · order on demand</span>}
                  {item.order_needed && <span className="text-amber-600 dark:text-amber-400 font-bold"> · needed for a job</span>}
                </p>
              </button>

              {/* Quantity stepper */}
              <div className="flex items-center gap-2 flex-shrink-0">
                <button
                  onClick={() => adjustQuantity(item, -1)}
                  disabled={item.quantity === 0}
                  className="w-10 h-10 rounded-xl bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 flex items-center justify-center disabled:opacity-40 active:scale-90 transition-transform"
                  aria-label={`Decrease ${item.name}`}
                >
                  <Minus className="h-5 w-5" />
                </button>
                <span className={`w-10 text-center text-xl font-black ${
                  item.quantity === 0
                    ? 'text-red-600 dark:text-red-400'
                    : item.quantity <= (item.reorder_level ?? 0)
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-gray-900 dark:text-white'
                }`}
                  title={item.quantity <= (item.reorder_level ?? 0) ? 'On the order list' : undefined}
                >
                  {item.quantity}
                </span>
                <button
                  onClick={() => adjustQuantity(item, 1)}
                  className="w-10 h-10 rounded-xl bg-primary text-white flex items-center justify-center active:scale-90 transition-transform"
                  aria-label={`Increase ${item.name}`}
                >
                  <Plus className="h-5 w-5" />
                </button>
              </div>
            </div>

            {category === 'order' && (
              <div className="mt-2 pt-2 border-t border-gray-100 dark:border-gray-700 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-gray-500 dark:text-gray-400">
                    {usage[item.id]
                      ? `used ~${usage[item.id].per_week}×/week over the last 8 weeks`
                      : 'no recent usage'}
                    {orderQty(item) ? ` · order ~${orderQty(item)}` : ''}
                  </span>
                  {usage[item.id] && usage[item.id].suggested > (item.reorder_level ?? 0) && (
                    <button
                      onClick={() => saveMinimum(item, usage[item.id].suggested)}
                      className="text-xs font-bold text-indigo-600 dark:text-indigo-400 whitespace-nowrap"
                    >
                      Set min {usage[item.id].suggested}
                    </button>
                  )}
                </div>
                <button
                  onClick={() => toggleOnOrder(item)}
                  className={`w-full py-2 rounded-xl text-xs font-bold ${
                    item.on_order
                      ? 'bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300'
                      : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'
                  }`}
                >
                  {item.on_order ? 'Ordered ✓ — tap if it hasn\'t been' : 'Mark as ordered'}
                </button>
              </div>
            )}
          </div>
        ))}

        {/* Recent movements — why the numbers are what they are */}
        {recent.length > 0 && (
          <div className="mt-4">
            <button
              onClick={() => setShowRecent(v => !v)}
              className="w-full text-left text-xs font-bold text-gray-500 dark:text-gray-400 py-2"
            >
              Recent activity {showRecent ? '▲' : '▼'}
            </button>
            {showRecent && (
              <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 divide-y divide-gray-100 dark:divide-gray-700">
                {recent.slice(0, 10).map((r, i) => (
                  <div key={i} className="flex items-center justify-between px-3 py-2 text-sm">
                    <span className="text-gray-700 dark:text-gray-300 min-w-0 truncate">
                      {r.action === 'check' || r.action === 'check_partial' ? (
                        <span className="font-semibold">{r.action === 'check' ? 'Full' : 'Partial'} stock check completed</span>
                      ) : <>
                        <span className={`font-black ${r.delta > 0 ? 'text-green-600' : r.delta < 0 ? 'text-red-500' : 'text-gray-500'}`}>
                          {r.delta > 0 ? `+${r.delta}` : r.delta}
                        </span>{' '}
                        {r.item || 'unknown item'}
                        <span className="text-gray-400 dark:text-gray-500 text-xs">
                          {' '}· {r.scanned ? 'scan' : r.action === 'create' ? 'new item' : 'adjustment/job'}
                        </span>
                      </>}
                    </span>
                    <span className="text-xs text-gray-400 dark:text-gray-500 whitespace-nowrap ml-2">{timeAgo(r.at)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      {/* Scanner overlay */}
      {showScanner && (
        <StockScanner
          onClose={() => {
            setShowScanner(false)
            setAttachBarcodeTo(null)
            if (!attachBarcodeTo && (scannerMode === 'count' || countSessionRef.current.size > 0)) setShowStockCheck(true)
          }}
          onScan={handleScan}
          onBulk={attachBarcodeTo ? undefined : handleBulk}
          initialMode={scannerMode}
          modeLocked={Boolean(attachBarcodeTo) || scannerMode === 'count'}
          onModeChange={setScannerMode}
          describeCode={(code, mode) => {
            const item = itemsRef.current.find(i => i.barcodes.includes(code))
            if (!item) return undefined
            return mode === 'count' ? `${item.name}: counted ${countSessionRef.current.get(item.id)?.counted ?? 0}` : `${item.name}: ${item.quantity} in stock`
          }}
          paused={Boolean(pendingBarcode) || showStockCheck}
          zIndex={attachBarcodeTo ? 'z-[60]' : 'z-50'}
        />
      )}

      {/* Quick-add form — new item from an unknown scan, or the New button */}
      {(pendingBarcode || showAddItem) && (
        <NewItemForm
          barcode={pendingBarcode}
          items={items}
          onClose={() => { setPendingBarcode(null); setShowAddItem(false) }}
          onCreate={(draft) => {
            const counting = scannerMode === 'count' && showScanner
            // Register an unknown catalogue line at zero; the actual shelf
            // quantity must still go through the confirmed reconciliation.
            const item = queueCreate(counting ? { ...draft, quantity: 0 } : draft)
            if (counting) updateCount(item.id, draft.quantity)
            setPendingBarcode(null)
            setShowAddItem(false)
            flash(counting ? `${item.name}: counted ${draft.quantity}; catalogue entry added` : `${item.name} added — qty ${item.quantity}`)
          }}
          onAttach={(target, code) => {
            queueAttach(target.id, code)
            // In Count mode the scan that opened this form was one box.
            if (scannerMode === 'count' && showScanner) {
              updateCount(target.id, (countSessionRef.current.get(target.id)?.counted ?? 0) + 1)
            }
            setPendingBarcode(null)
            setShowAddItem(false)
            flash(`Barcode added to ${target.name}`)
          }}
          onError={(msg) => flash(msg, 'err')}
        />
      )}

      {/* Item editor */}
      {editItem && (
        <EditItemPanel
          item={items.find(i => i.id === editItem.id) || editItem}
          items={items}
          usage={usage[editItem.id] || null}
          onClose={() => { setEditItem(null); if (editFromCheck) { setEditFromCheck(false); setShowStockCheck(true) } }}
          onSaved={(msg) => {
            flash(msg)
            setEditItem(null)
            loadItems()
            if (editFromCheck) { setEditFromCheck(false); setShowStockCheck(true) }
          }}
          onError={(msg) => flash(msg, 'err')}
          onScanRequested={() => {
            // Attach another barcode to this item by scanning it
            setAttachBarcodeTo(editItem.id)
            setScannerMode('in')
            setShowScanner(true)
          }}
        />
      )}

      {/* Stock check — tick through the list and/or scan to count */}
      {showStockCheck && (
        <StockCheckPanel
          items={items}
          counted={countSessionRef.current}
          version={countVersion}
          onSetCount={updateCount}
          pendingCount={pendingCount}
          submission={submission}
          saving={savingCheck}
          error={checkError}
          onScanToCount={() => {
            setShowStockCheck(false)
            setScannerMode('count')
            setShowScanner(true)
          }}
          onSave={finishStockCheck}
          onEdit={(item) => {
            setShowStockCheck(false)
            setEditFromCheck(true)
            setEditItem(item)
          }}
          onDiscard={() => {
            if (submissionRef.current || !window.confirm('Discard the unsaved physical counts? Catalogue entries already added are kept.')) return
            countSessionRef.current = new Map()
            persistCheck()
            setCountVersion(v => v + 1)
            setCheckError('')
            setShowStockCheck(false)
          }}
          onClose={() => setShowStockCheck(false)}
        />
      )}

      {/* Toast — above the scanner (z-50) so scan feedback is visible */}
      {toast && (
        <div className={`fixed top-4 left-1/2 -translate-x-1/2 z-[70] px-5 py-3 rounded-xl shadow-xl font-bold text-sm text-white ${
          toast.kind === 'ok' ? 'bg-green-600' : 'bg-red-600'
        }`}>
          {toast.text}
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*  Quick-add: name a scanned (or manual) new item                     */
/* ------------------------------------------------------------------ */

function NewItemForm({ barcode, items, onClose, onCreate, onAttach, onError }: {
  barcode: string | null
  items: StockItem[]
  onClose: () => void
  onCreate: (draft: Omit<StockItem, 'id'>) => void
  onAttach: (target: StockItem, barcode: string) => void
  onError: (msg: string) => void
}) {
  const [name, setName] = useState('')
  // Remember the last make so a run of iPad stock doesn't need re-picking.
  const [make, setMake] = useState<string>(() =>
    (typeof window !== 'undefined' && localStorage.getItem('stock_last_make')) || 'iPhone'
  )
  // Remember the part type too — a batch of batteries shouldn't need
  // "Battery" tapped on every single one.
  const [category, setCategory] = useState<string>(() =>
    (typeof window !== 'undefined' && localStorage.getItem('stock_last_category')) || 'screen'
  )
  const [deviceModel, setDeviceModel] = useState('')
  const [quantity, setQuantity] = useState(1)
  // Reorder minimum — remembered like the other choices so a whole batch
  // gets the same "order more at" level.
  const [reorderLevel, setReorderLevel] = useState(() =>
    Number(localStorage.getItem('stock_last_reorder') ?? 0) || 0
  )
  const pickReorderLevel = (n: number) => {
    const level = Math.max(0, Math.min(20, n))
    setReorderLevel(level)
    try { localStorage.setItem('stock_last_reorder', String(level)) } catch { /* ignore */ }
  }
  // Order-on-demand — remembered like the other choices.
  const [orderOnDemand, setOrderOnDemand] = useState(() =>
    typeof window !== 'undefined' && localStorage.getItem('stock_last_on_demand') === '1'
  )
  const pickOnDemand = (v: boolean) => {
    setOrderOnDemand(v)
    try { localStorage.setItem('stock_last_on_demand', v ? '1' : '0') } catch { /* ignore */ }
  }
  // Store the choice the moment it's tapped — not only on save — so it
  // sticks whichever way the form is finished (new item, add to existing…).
  const pickMake = (m: string) => {
    setMake(m)
    try { localStorage.setItem('stock_last_make', m) } catch { /* ignore */ }
  }
  // Screens come in two grades — part of the item name ("iPhone 16 OLED
  // Screen") so Alex and job matching can tell them apart. Remembered too.
  const [grade, setGrade] = useState<'LCD' | 'OLED'>(() =>
    (typeof window !== 'undefined' && localStorage.getItem('stock_last_grade') === 'OLED') ? 'OLED' : 'LCD'
  )
  const pickGrade = (g: 'LCD' | 'OLED') => {
    setGrade(g)
    try { localStorage.setItem('stock_last_grade', g) } catch { /* ignore */ }
  }
  const pickCategory = (c: string) => {
    setCategory(c)
    try { localStorage.setItem('stock_last_category', c) } catch { /* ignore */ }
  }
  const [saving, setSaving] = useState(false)
  // Strip a typed "iPhone"/"iPad" prefix — the make is already chosen.
  // Strip a typed make prefix and any typed grade — both are chosen above.
  const cleanModel = deviceModel.trim()
    .replace(new RegExp(`^${make}\\s*`, 'i'), '')
    .replace(/\b(lcd|oled)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
  const isOther = category === 'other'
  const isScreen = category === 'screen'
  const autoName = [make === 'Other' ? '' : make, cleanModel, isScreen ? grade : '', isOther ? '' : CATEGORY_SINGULAR[category]]
    .filter(Boolean).join(' ')
  const finalName = isOther ? name.trim() : autoName
  // 'new' creates an item; 'existing' attaches the scanned barcode to an
  // item already on the list (a second supplier barcode on the same part).
  const [formMode, setFormMode] = useState<'new' | 'existing'>('new')
  const [itemSearch, setItemSearch] = useState('')

  const matchingItems = itemSearch.trim()
    ? items.filter(i => {
        const hay = `${i.name} ${i.device_make || ''} ${i.device_model || ''}`.toLowerCase()
        return itemSearch.toLowerCase().split(/\s+/).every(t => hay.includes(t))
      })
    : items

  // Both save to the phone instantly — the page syncs them in the background.
  const attachTo = (target: StockItem) => {
    if (barcode) onAttach(target, barcode)
  }

  const save = () => {
    if (!isOther && !cleanModel) {
      onError('Type the model, e.g. 11 or 12 Pro Max')
      return
    }
    if (!finalName) {
      onError('Give the item a name first')
      return
    }
    const duplicate = items.find(i => i.name.toLowerCase() === finalName.toLowerCase())
    if (duplicate && barcode) {
      // Same part, new barcode — attach rather than making a second item.
      onAttach(duplicate, barcode)
      return
    }
    if (duplicate) {
      onError(`${duplicate.name} is already on the list — use its + button`)
      return
    }
    try {
      localStorage.setItem('stock_last_make', make)
      localStorage.setItem('stock_last_category', category)
    } catch { /* ignore */ }
    onCreate({
      name: finalName,
      category,
      device_make: make === 'Other' ? null : make,
      device_model: cleanModel || null,
      quantity,
      reorder_level: reorderLevel,
      order_on_demand: orderOnDemand,
      notes: null,
      barcodes: barcode ? [barcode] : [],
    })
  }

  return (
    <div className="fixed inset-0 z-[60] bg-black bg-opacity-60 flex items-end sm:items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-800 rounded-2xl w-full max-w-md p-5 shadow-2xl">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-black text-gray-900 dark:text-white">
            {barcode ? 'Barcode not recognised' : 'New item'}
          </h2>
          <button onClick={onClose} className="p-2 text-gray-400 hover:text-gray-600" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>

        {barcode && (
          <div className="mb-4 flex items-center gap-2 bg-gray-100 dark:bg-gray-700 rounded-xl px-3 py-2">
            <Barcode className="h-4 w-4 text-gray-500" />
            <span className="font-mono text-sm text-gray-700 dark:text-gray-300">{barcode}</span>
          </div>
        )}

        {/* New vs attach-to-existing — only meaningful for a scanned code */}
        {barcode && (
          <div className="flex gap-2 mb-4">
            <button
              onClick={() => setFormMode('new')}
              className={`flex-1 py-2 rounded-xl font-bold text-sm ${
                formMode === 'new' ? 'bg-primary text-white' : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'
              }`}
            >
              New item
            </button>
            <button
              onClick={() => setFormMode('existing')}
              className={`flex-1 py-2 rounded-xl font-bold text-sm ${
                formMode === 'existing' ? 'bg-primary text-white' : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'
              }`}
            >
              Add to existing
            </button>
          </div>
        )}

        {formMode === 'existing' && barcode ? (
          <>
            <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">Which item is this barcode for?</label>
            <input
              autoFocus
              type="text"
              placeholder="Search your items…"
              value={itemSearch}
              onChange={(e) => setItemSearch(e.target.value)}
              className="w-full h-12 px-3 mb-2 border border-gray-300 dark:border-gray-600 rounded-xl bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary"
            />
            <div className="max-h-64 overflow-y-auto space-y-1 mb-4">
              {matchingItems.length === 0 && (
                <p className="text-sm text-gray-500 dark:text-gray-400 py-3 text-center">No items match</p>
              )}
              {matchingItems.map(i => (
                <button
                  key={i.id}
                  onClick={() => attachTo(i)}
                  disabled={saving}
                  className="w-full text-left flex items-center justify-between bg-gray-50 dark:bg-gray-700 rounded-xl px-3 py-2.5 disabled:opacity-50"
                >
                  <div className="min-w-0">
                    <p className="font-bold text-gray-900 dark:text-white text-sm truncate">{i.name}</p>
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      {CATEGORY_LABELS[i.category] || i.category} · {i.quantity} in stock
                    </p>
                  </div>
                  <Plus className="h-4 w-4 text-primary flex-shrink-0 ml-2" />
                </button>
              ))}
            </div>
          </>
        ) : (
          <>
        <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">Device</label>
        <div className="flex gap-2 mb-3">
          {STOCK_MAKES.map(m => (
            <button key={m} onClick={() => pickMake(m)}
              className={`flex-1 py-2.5 rounded-xl font-bold text-sm ${
                make === m ? 'bg-primary text-white' : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'
              }`}>
              {m}
            </button>
          ))}
        </div>

        <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">Part</label>
        <div className="flex gap-2 mb-3">
          {STOCK_CATEGORIES.map(c => (
            <button key={c} onClick={() => pickCategory(c)}
              className={`flex-1 py-2.5 rounded-xl font-bold text-sm ${
                category === c ? 'bg-primary text-white' : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'
              }`}>
              {CATEGORY_SINGULAR[c]}
            </button>
          ))}
        </div>

        {isScreen && (
          <>
            <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">Screen type</label>
            <div className="flex gap-2 mb-3">
              {(['LCD', 'OLED'] as const).map(g => (
                <button key={g} onClick={() => pickGrade(g)}
                  className={`flex-1 py-2.5 rounded-xl font-bold text-sm ${
                    grade === g ? 'bg-primary text-white' : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'
                  }`}>
                  {g}
                </button>
              ))}
            </div>
          </>
        )}

        <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">
          Model{isOther ? ' (optional)' : ''}
        </label>
        <div className="flex items-center mb-3 border border-gray-300 dark:border-gray-600 rounded-xl bg-white dark:bg-gray-700 focus-within:ring-2 focus-within:ring-primary overflow-hidden">
          {make !== 'Other' && (
            <span className="pl-3 pr-1 font-bold text-gray-500 dark:text-gray-400">{make}</span>
          )}
          <input
            autoFocus
            type="text"
            inputMode="text"
            autoCapitalize="words"
            placeholder={make === 'iPad' ? 'e.g. 9, Air 4, Pro 11' : 'e.g. 11, 12 Pro Max, SE 2020'}
            value={deviceModel}
            onChange={(e) => setDeviceModel(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && save()}
            className="flex-1 h-12 px-2 bg-transparent text-gray-900 dark:text-white focus:outline-none"
          />
        </div>

        {isOther ? (
          <>
            <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">Name</label>
            <input
              type="text"
              placeholder="e.g. Charging port flex"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full h-12 px-3 mb-3 border border-gray-300 dark:border-gray-600 rounded-xl bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </>
        ) : (
          <p className="mb-3 text-sm text-gray-500 dark:text-gray-400">
            Saves as <span className="font-bold text-gray-900 dark:text-white">{autoName || '…'}</span>
          </p>
        )}

        <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">Quantity scanned in</label>
        <div className="flex items-center gap-3 mb-3">
          <button
            onClick={() => setQuantity(q => Math.max(0, q - 1))}
            className="w-11 h-11 rounded-xl bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 flex items-center justify-center"
          >
            <Minus className="h-5 w-5" />
          </button>
          <span className="text-2xl font-black text-gray-900 dark:text-white w-12 text-center">{quantity}</span>
          <button
            onClick={() => setQuantity(q => q + 1)}
            className="w-11 h-11 rounded-xl bg-primary text-white flex items-center justify-center"
          >
            <Plus className="h-5 w-5" />
          </button>
        </div>

        <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">Order more when down to</label>
        <div className="flex items-center gap-3 mb-5">
          <button
            onClick={() => pickReorderLevel(reorderLevel - 1)}
            className="w-11 h-11 rounded-xl bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 flex items-center justify-center"
          >
            <Minus className="h-5 w-5" />
          </button>
          <span className="text-2xl font-black text-gray-900 dark:text-white w-12 text-center">{reorderLevel}</span>
          <button
            onClick={() => pickReorderLevel(reorderLevel + 1)}
            className="w-11 h-11 rounded-xl bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 flex items-center justify-center"
          >
            <Plus className="h-5 w-5" />
          </button>
          <p className="text-xs text-gray-500 dark:text-gray-400 flex-1">
            {reorderLevel === 0 ? 'On the order list when it runs out' : `On the order list at ${reorderLevel} or fewer`}
          </p>
        </div>

        <label className="flex items-start gap-3 mb-5 cursor-pointer">
          <input
            type="checkbox"
            checked={orderOnDemand}
            onChange={e => pickOnDemand(e.target.checked)}
            className="mt-0.5 h-5 w-5 rounded accent-primary"
          />
          <span className="text-xs text-gray-600 dark:text-gray-300">
            <span className="font-bold block">Order on demand</span>
            Never kept on the shelf — only goes on the order list when a job needs it.
          </span>
        </label>

        <button
          onClick={save}
          disabled={saving}
          className="w-full h-12 bg-primary text-white rounded-xl font-bold disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save item'}
        </button>
          </>
        )}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*  Edit panel: details, barcodes, delete                              */
/* ------------------------------------------------------------------ */

function EditItemPanel({ item, items, usage, onClose, onSaved, onError, onScanRequested }: {
  item: StockItem
  items: StockItem[]
  usage: { per_week: number; suggested: number } | null
  onClose: () => void
  onSaved: (msg: string) => void
  onError: (msg: string) => void
  onScanRequested: () => void
}) {
  const [name, setName] = useState(item.name)
  const [category, setCategory] = useState(item.category)
  const [deviceMake, setDeviceMake] = useState(item.device_make || '')
  const [deviceModel, setDeviceModel] = useState(item.device_model || '')
  const [notes, setNotes] = useState(item.notes || '')
  const [reorderLevel, setReorderLevel] = useState(item.reorder_level ?? 0)
  const [orderOnDemand, setOrderOnDemand] = useState(Boolean(item.order_on_demand))
  const [newBarcode, setNewBarcode] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setName(item.name)
    setCategory(item.category)
    setDeviceMake(item.device_make || '')
    setDeviceModel(item.device_model || '')
    setNotes(item.notes || '')
    setReorderLevel(item.reorder_level ?? 0)
  }, [item.id])

  const patch = async (body: Record<string, any>): Promise<StockItem | null> => {
    const res = await fetch(`/api/stock/${item.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await res.json()
    if (!res.ok) {
      onError(data.error || 'Could not save')
      return null
    }
    return data.item
  }

  const save = async () => {
    if (!name.trim()) {
      onError('Name cannot be blank')
      return
    }
    setSaving(true)
    const saved = await patch({
      name: name.trim(),
      category,
      device_make: deviceMake.trim() || null,
      device_model: deviceModel.trim() || null,
      notes: notes.trim() || null,
      reorder_level: reorderLevel,
      order_on_demand: orderOnDemand,
    })
    if (saved) onSaved(`${saved.name} updated`)
    setSaving(false)
  }

  const addBarcode = async (code: string) => {
    const trimmed = code.trim()
    if (!trimmed) return
    const saved = await patch({ add_barcode: trimmed })
    if (saved) {
      setNewBarcode('')
      onSaved('Barcode added')
    }
  }

  const removeBarcode = async (code: string) => {
    const saved = await patch({ remove_barcode: code })
    if (saved) onSaved('Barcode removed')
  }

  const [mergeInto, setMergeInto] = useState('')
  const mergeItem = async () => {
    const target = items.find(i => i.id === mergeInto)
    if (!target) return
    if (!window.confirm(`Merge "${item.name}" (qty ${item.quantity}) into "${target.name}"? Barcodes and stock move across and "${item.name}" is removed.`)) return
    const res = await fetch(`/api/stock/${item.id}/merge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ into: target.id }),
    })
    const data = await res.json().catch(() => ({}))
    if (res.ok) onSaved(`Merged into ${target.name} — now ${data.quantity}`)
    else onError(data.error || 'Could not merge')
  }

  const deleteItem = async () => {
    if (!window.confirm(`Delete "${item.name}"? Its barcodes go with it.`)) return
    const res = await fetch(`/api/stock/${item.id}`, { method: 'DELETE' })
    if (res.ok) {
      onSaved(`${item.name} deleted`)
    } else {
      onError('Could not delete item')
    }
  }

  return (
    <SlideUpPanel isOpen={true} onClose={onClose} title="Edit item" minHeight="70vh">
      <div className="space-y-4">
        <div>
          <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">Name</label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full h-12 px-3 border border-gray-300 dark:border-gray-600 rounded-xl bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">Type</label>
          <div className="flex gap-2">
            {STOCK_CATEGORIES.map(c => (
              <button
                key={c}
                onClick={() => setCategory(c)}
                className={`flex-1 py-2 rounded-xl font-bold text-sm ${
                  category === c ? 'bg-primary text-white' : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'
                }`}
              >
                {CATEGORY_LABELS[c]}
              </button>
            ))}
          </div>
        </div>

        <div className="flex gap-2">
          <div className="flex-1">
            <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">Make</label>
            <input
              type="text"
              placeholder="iPhone"
              value={deviceMake}
              onChange={(e) => setDeviceMake(e.target.value)}
              className="w-full h-12 px-3 border border-gray-300 dark:border-gray-600 rounded-xl bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
          <div className="flex-1">
            <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">Model</label>
            <input
              type="text"
              placeholder="11 Pro"
              value={deviceModel}
              onChange={(e) => setDeviceModel(e.target.value)}
              className="w-full h-12 px-3 border border-gray-300 dark:border-gray-600 rounded-xl bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">
            Barcodes ({item.barcodes.length})
          </label>
          {item.barcodes.length > 0 && (
            <div className="space-y-1 mb-2">
              {item.barcodes.map(code => (
                <div key={code} className="flex items-center justify-between bg-gray-50 dark:bg-gray-700 rounded-xl px-3 py-2">
                  <span className="font-mono text-sm text-gray-700 dark:text-gray-300 flex items-center gap-2">
                    <Barcode className="h-4 w-4 text-gray-400" />
                    {code}
                  </span>
                  <button
                    onClick={() => removeBarcode(code)}
                    className="p-1 text-red-500 hover:text-red-700"
                    aria-label={`Remove barcode ${code}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <input
              type="text"
              placeholder="Type a barcode to add…"
              value={newBarcode}
              onChange={(e) => setNewBarcode(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addBarcode(newBarcode)}
              className="flex-1 h-11 px-3 border border-gray-300 dark:border-gray-600 rounded-xl bg-white dark:bg-gray-700 text-gray-900 dark:text-white font-mono text-sm focus:outline-none focus:ring-2 focus:ring-primary"
            />
            <button
              onClick={() => addBarcode(newBarcode)}
              className="px-4 h-11 rounded-xl bg-gray-200 dark:bg-gray-600 text-gray-700 dark:text-white font-bold"
            >
              Add
            </button>
          </div>
          <button
            onClick={onScanRequested}
            className="mt-2 w-full h-11 rounded-xl border-2 border-dashed border-gray-300 dark:border-gray-600 text-gray-500 dark:text-gray-400 font-bold text-sm flex items-center justify-center gap-2"
          >
            <ScanBarcode className="h-4 w-4" />
            Scan a barcode onto this item
          </button>
        </div>

        <div>
          <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">Order more when down to</label>
          <div className="flex items-center gap-3">
            <button
              onClick={() => setReorderLevel(l => Math.max(0, l - 1))}
              className="w-11 h-11 rounded-xl bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 flex items-center justify-center"
              aria-label="Lower reorder level"
            >
              <Minus className="h-5 w-5" />
            </button>
            <span className="text-2xl font-black text-gray-900 dark:text-white w-12 text-center">{reorderLevel}</span>
            <button
              onClick={() => setReorderLevel(l => Math.min(20, l + 1))}
              className="w-11 h-11 rounded-xl bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 flex items-center justify-center"
              aria-label="Raise reorder level"
            >
              <Plus className="h-5 w-5" />
            </button>
            <p className="text-xs text-gray-500 dark:text-gray-400 flex-1">
              {reorderLevel === 0
                ? 'Goes on the order list when it runs out'
                : `Goes on the order list at ${reorderLevel} or fewer left`}
            </p>
          </div>
          {usage && usage.suggested > reorderLevel && (
            <button
              onClick={() => setReorderLevel(usage.suggested)}
              className="mt-2 text-xs font-bold text-indigo-600 dark:text-indigo-400"
            >
              Used ~{usage.per_week}×/week recently — set minimum to {usage.suggested}?
            </button>
          )}
          {usage && usage.suggested <= reorderLevel && (
            <p className="mt-2 text-xs text-gray-400 dark:text-gray-500">
              Used ~{usage.per_week}×/week recently — current minimum covers it
            </p>
          )}
          <label className="flex items-start gap-3 mt-3 cursor-pointer">
            <input
              type="checkbox"
              checked={orderOnDemand}
              onChange={e => setOrderOnDemand(e.target.checked)}
              className="mt-0.5 h-5 w-5 rounded accent-primary"
            />
            <span className="text-xs text-gray-600 dark:text-gray-300">
              <span className="font-bold block">Order on demand</span>
              Never kept on the shelf — only goes on the order list when a job needs it.
              {orderOnDemand && item.order_needed && (
                <span className="block mt-1 font-bold text-amber-600 dark:text-amber-400">
                  A job needs this — it&apos;s on the order list now.
                </span>
              )}
            </span>
          </label>
        </div>

        <div>
          <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">Notes</label>
          <input
            type="text"
            placeholder="e.g. premium soft OLED, supplier ref…"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full h-12 px-3 border border-gray-300 dark:border-gray-600 rounded-xl bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary"
          />
        </div>

        <button
          onClick={save}
          disabled={saving}
          className="w-full h-12 bg-primary text-white rounded-xl font-bold disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save changes'}
        </button>

        {/* Duplicate (e.g. from a misread barcode)? Fold it into the right item. */}
        <div className="rounded-xl border border-gray-200 dark:border-gray-700 p-3">
          <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">Duplicate? Merge into</label>
          <div className="flex gap-2">
            <select
              value={mergeInto}
              onChange={(e) => setMergeInto(e.target.value)}
              className="flex-1 h-11 px-2 border border-gray-300 dark:border-gray-600 rounded-xl bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm"
            >
              <option value="">Choose item…</option>
              {items.filter(i => i.id !== item.id).map(i => (
                <option key={i.id} value={i.id}>{i.name} ({i.quantity})</option>
              ))}
            </select>
            <button
              onClick={mergeItem}
              disabled={!mergeInto}
              className="px-4 h-11 rounded-xl bg-gray-800 dark:bg-gray-600 text-white font-bold text-sm disabled:opacity-40"
            >
              Merge
            </button>
          </div>
        </div>

        <button
          onClick={deleteItem}
          className="w-full h-12 rounded-xl bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400 font-bold"
        >
          Delete item
        </button>
      </div>
    </SlideUpPanel>
  )
}

/* ------------------------------------------------------------------ */
/*  Stock check — go down the list ticking/correcting, or scan to count */
/* ------------------------------------------------------------------ */

function StockCheckPanel({ items, counted, version, onSetCount, onScanToCount, onSave, onEdit, onDiscard, onClose, pendingCount, submission, saving, error }: {
  items: StockItem[]
  counted: Map<string, StockCount>
  version: number
  onSetCount: (itemId: string, n: number | null) => void
  onScanToCount: () => void
  onSave: (zeroUnchecked?: boolean) => void
  onEdit: (item: StockItem) => void
  onDiscard: () => void
  onClose: () => void
  pendingCount: number
  submission: CheckSubmission | null
  saving: boolean
  error: string
}) {
  const [filter, setFilter] = useState<'all' | 'unchecked' | 'differences'>('all')
  const [search, setSearch] = useState('')
  void version
  const checked = items.filter(i => counted.has(i.id))
  const unchecked = items.filter(i => !counted.has(i.id))
  const uncheckedWithStock = unchecked.filter(i => i.quantity > 0)
  const stale = new Set(checked.filter(i => needsRecount(i, counted.get(i.id)!)).map(i => i.id))
  const missing = [...counted.keys()].filter(id => !items.some(i => i.id === id))
  const review = prepareCheck(items, counted, false)
  const pct = items.length ? Math.round((checked.length / items.length) * 100) : 0
  const discrepancy = (i: StockItem) => stale.has(i.id) || (counted.has(i.id) && counted.get(i.id)!.counted !== i.quantity)
  const sorted = [...items].filter(i =>
    (filter === 'all' || (filter === 'unchecked' ? !counted.has(i.id) : discrepancy(i))) &&
    `${i.name} ${i.barcodes.join(' ')}`.toLowerCase().includes(search.trim().toLowerCase())
  ).sort((a, b) =>
    STOCK_CATEGORIES.indexOf(a.category as any) - STOCK_CATEGORIES.indexOf(b.category as any) || a.name.localeCompare(b.name))

  return (
    <SlideUpPanel isOpen={true} onClose={onClose} title="Stock check" minHeight="85vh">
      <div className="space-y-4">
        {error && <p role="alert" className="rounded-xl bg-amber-50 dark:bg-amber-900/30 p-3 text-sm font-semibold text-amber-800 dark:text-amber-200">{error}</p>}
        {submission ? (
          <div className="space-y-3">
            <p className="text-sm text-gray-700 dark:text-gray-200">Your {submission.full ? 'full' : 'partial'} check of {submission.counts.length} lines is awaiting a confirmed save. Retrying cannot apply the same check twice.</p>
            <button onClick={() => onSave()} disabled={saving || pendingCount>0} className="w-full h-12 bg-primary text-white rounded-xl font-bold disabled:opacity-50">
              {saving ? 'Confirming save…' : 'Retry / confirm save'}
            </button>
          </div>
        ) : <>
        <div>
          <div className="flex items-center justify-between text-sm font-bold text-gray-700 dark:text-gray-200 mb-1">
            <span>{checked.length} of {items.length} counted</span>
            <span>{pct}%</span>
          </div>
          <div className="h-2 rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden">
            <div className="h-full bg-indigo-600 transition-all" style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-2 text-xs font-semibold text-gray-600 dark:text-gray-300">
            {[...counted.values()].reduce((sum, c) => sum+c.counted, 0)} units counted · {review.corrected} corrections · {unchecked.length} uncounted
          </p>
        </div>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          Count available shelf stock only, not parts already allocated to a repair. Scan each box or enter the actual quantity below. Nothing changes in stock until you confirm the reconciliation; new catalogue entries are saved separately at zero.
        </p>
        <div className="flex gap-2">
          <button onClick={onScanToCount} className="flex-1 py-3 rounded-xl bg-indigo-600 text-white font-bold text-sm flex items-center justify-center gap-2">
            <ScanBarcode className="h-4 w-4" /> Scan to count
          </button>
          <button
            onClick={() => {
              if (window.confirm(`Have you physically checked all ${unchecked.length} remaining lines and confirmed their recorded quantities?`)) {
                unchecked.forEach(i => onSetCount(i.id, i.quantity))
              }
            }}
            disabled={!unchecked.length}
            className="flex-1 py-3 rounded-xl bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-white font-bold text-sm disabled:opacity-40"
          >Confirm rest match</button>
        </div>
        <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Find a part or barcode" aria-label="Find a stock line" className="w-full rounded-xl border dark:bg-gray-800 dark:border-gray-700 px-3 py-2 text-sm" />
        <div className="flex gap-2">
          {(['all','unchecked','differences'] as const).map(v => <button key={v} onClick={() => setFilter(v)} className={`flex-1 rounded-lg py-2 text-xs font-bold ${filter===v?'bg-indigo-600 text-white':'bg-gray-100 dark:bg-gray-700'}`}>{v==='all'?'All':v==='unchecked'?'Uncounted':'Differences'}</button>)}
        </div>
        {missing.length > 0 && <div className="rounded-xl bg-amber-50 dark:bg-amber-900/30 p-3 text-sm">
          {missing.length} counted line(s) are no longer in the catalogue.
          <button onClick={() => missing.forEach(id => onSetCount(id, null))} className="ml-2 font-bold underline">Remove obsolete counts</button>
        </div>}
        <div className="space-y-2">
          {sorted.map(i => {
            const observation = counted.get(i.id)
            const value = observation?.counted
            const diff = value === undefined ? 0 : value-i.quantity
            const changed = stale.has(i.id)
            return (
              <div key={i.id} className={`rounded-xl px-3 py-2 border ${!observation?'border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800':changed || diff!==0?'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20':'border-green-200 dark:border-green-800 bg-green-50 dark:bg-green-900/20'}`}>
                <div className="flex items-center gap-2">
                  <button className="flex-1 min-w-0 text-left" onClick={() => onEdit(i)} aria-label={`Edit ${i.name}`}>
                    <p className="font-bold text-sm text-gray-900 dark:text-white truncate">{i.name} <Pencil className="inline h-3 w-3 text-gray-400" /></p>
                    <p className="text-xs text-gray-500 dark:text-gray-400">On record {i.quantity}{!i.barcodes.length ? ' · No barcode' : ''}{observation && diff!==0 && <span className="font-bold text-amber-700 dark:text-amber-400"> · {diff>0?'+':''}{diff}</span>}</p>
                  </button>
                  {changed ? <button onClick={() => onSetCount(i.id,null)} className="rounded-lg px-3 py-2 text-xs font-bold bg-amber-200 text-amber-900">Recount</button> : <>
                  <button onClick={() => onSetCount(i.id,(value ?? 0)-1)} disabled={!value} aria-label={`Fewer ${i.name}`} className="w-9 h-9 rounded-lg bg-gray-100 dark:bg-gray-700 flex items-center justify-center disabled:opacity-40"><Minus className="h-4 w-4" /></button>
                  <input aria-label={`Actual count for ${i.name}`} inputMode="numeric" type="text" value={value ?? ''} placeholder="—" onChange={e => {
                    const raw=e.target.value
                    if (raw==='') onSetCount(i.id,null)
                    else if (/^\d+$/.test(raw) && Number(raw)<=2147483647) onSetCount(i.id,Number(raw))
                  }} className="w-14 h-9 text-center rounded-lg border border-gray-200 dark:border-gray-600 dark:bg-gray-800 font-bold" />
                  <button onClick={() => onSetCount(i.id,(value ?? 0)+1)} aria-label={`More ${i.name}`} className="w-9 h-9 rounded-lg bg-gray-100 dark:bg-gray-700 flex items-center justify-center"><Plus className="h-4 w-4" /></button>
                  <button aria-label={observation?`Clear count for ${i.name}`:`Confirm recorded quantity for ${i.name}`} onClick={() => onSetCount(i.id,observation?null:i.quantity)} className="rounded-lg p-2 bg-gray-100 dark:bg-gray-700">{observation?<X className="h-4 w-4" />:<Check className="h-4 w-4" />}</button>
                  </>}
                </div>
                {changed && <p className="text-xs text-amber-800 dark:text-amber-300 mt-1">Counted {value} · stock changed or draft needs rechecking. Tap Recount and count it again.</p>}
              </div>
            )
          })}
          {!sorted.length && <p className="text-sm text-gray-500 text-center py-4">No matching stock lines.</p>}
        </div>
        {unchecked.length>0 && (
          <button type="button" onClick={() => {
            if (window.confirm(`Confirm ALL ${unchecked.length} remaining lines are physically absent? ${uncheckedWithStock.length} currently show stock, including any uncoded parts. This records zero in the draft for each remaining line.`)) {
              unchecked.forEach(i => onSetCount(i.id, 0))
            }
          }} className="w-full py-3 rounded-xl text-sm font-bold border border-amber-300 text-amber-800 dark:text-amber-200">
            Count all remaining {unchecked.length} lines as zero
            {uncheckedWithStock.length>0 && <span className="block text-xs font-normal mt-1">{uncheckedWithStock.length} currently show stock. Check parts without barcodes first.</span>}
          </button>
        )}
        {pendingCount > 0 && <p role="status" className="text-sm text-amber-700 dark:text-amber-300">Waiting for {pendingCount} pending stock changes to sync before saving.</p>}
        <button onClick={() => onSave()} disabled={saving || pendingCount>0 || review.counts.length===0 || review.conflicts.length>0} className="w-full h-12 bg-primary text-white rounded-xl font-bold disabled:opacity-50">
          Save {review.full?'full':'partial'} check — {review.corrected} correction{review.corrected===1?'':'s'}
        </button>
        <button onClick={onDiscard} className="w-full h-11 rounded-xl bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 font-bold text-sm">Discard unsaved count</button>
        </>}
      </div>
    </SlideUpPanel>
  )
}
