'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase-browser'
import { Search, Home, Bell, Settings, ScanBarcode, Plus, Minus, Trash2, X, Barcode, ClipboardCheck, Check, Pencil } from 'lucide-react'
import Link from 'next/link'
import StockScanner, { type ScanMode } from '@/components/StockScanner'
import SlideUpPanel from '@/components/SlideUpPanel'
import { STOCK_CATEGORIES, type StockItem } from '@/lib/stock'
import { observeCount, needsRecount, prepareScopedCheck, isCheckSubmission, isCheckScope, inCheckScope, type CheckScope, type StockCount, type CheckSubmission } from '@/lib/stock-check'
import { suggestStockMatches } from '@/lib/stock-barcode-match'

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

const scopeLabel = (scope: CheckScope) => scope === 'all' ? 'All stock' : CATEGORY_LABELS[scope]

const STOCK_MAKES = ['iPhone', 'iPad', 'Other'] as const

type Toast = { text: string; kind: 'ok' | 'err' } | null

// Queued offline-first operations, synced to the server in order.
// (Entries saved before 'kind' existed are count changes.)
type UnknownResolution = { code: string; count: number; scope: CheckScope }

type PendingChange =
  | { id: string; kind?: 'delta'; itemId: string; delta: number; barcode?: string }
  | { id: string; kind: 'create'; itemId: string; item: StockItem; resolution?: UnknownResolution }
  | { id: string; kind: 'attach'; itemId: string; barcode: string; resolution?: UnknownResolution }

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

type RecentScan = { at: string; delta: number; action: string; scanned: boolean; item: string | null; category?: string | null }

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
const CHECK_KEY = 'stock_check_v1' // legacy observations
const CHECK_DRAFT_KEY = 'stock_check_draft_v2'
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
  const checkScopeRef = useRef<CheckScope | null>(null)
  const [checkScope, setCheckScope] = useState<CheckScope | null>(null)
  const baselineRef = useRef<Map<string, StockCount>>(new Map())
  const unknownRef = useRef<Map<string, number>>(new Map())
  const [matchingStocktake, setMatchingStocktake] = useState(false)
  const [showNewFromCode, setShowNewFromCode] = useState(false)
  const [lastCategoryChecks, setLastCategoryChecks] = useState<Record<string, string | null>>({})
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
      // Store scope, observations, and unrecognised codes together.
      if (checkScopeRef.current) {
        localStorage.setItem(CHECK_DRAFT_KEY, JSON.stringify({
          scope: checkScopeRef.current, counts: [...countSessionRef.current],
          baseline: [...baselineRef.current], unknown: [...unknownRef.current],
        }))
      } else localStorage.removeItem(CHECK_DRAFT_KEY)
      localStorage.removeItem(CHECK_KEY)
      return true
    } catch {
      setCheckError('This device could not save the draft locally. Keep this page open.')
      return false
    }
  }
  const setScope = (scope: CheckScope | null) => {
    checkScopeRef.current = scope
    setCheckScope(scope)
  }
  const changeUnknown = (code: string, quantity: number) => {
    if (quantity > 0) unknownRef.current.set(code, quantity)
    else unknownRef.current.delete(code)
    persistCheck()
    setCountVersion(v => v + 1)
  }
  const clearCheck = () => {
    countSessionRef.current = new Map()
    baselineRef.current = new Map()
    unknownRef.current = new Map()
    setScope(null)
    persistCheck()
    setCountVersion(v => v + 1)
  }
  const updateCount = (id: string, quantity: number | null) => {
    if (submissionRef.current) return
    if (quantity === null) countSessionRef.current.delete(id)
    else {
      const item = itemsRef.current.find(i => i.id === id)
      if (!item || !checkScopeRef.current || !inCheckScope(item, checkScopeRef.current)) return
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
      if (checkScopeRef.current && !baselineRef.current.size && countSessionRef.current.size) {
        baselineRef.current = new Map(serverItemsRef.current.filter(i=>inCheckScope(i,checkScopeRef.current!)).map(i=>[i.id,observeCount(i,0)]))
        persistCheck()
      }
      setSameDay(data.sameDay === true)
      setHeld(data.held ?? null)
      setLastCheckAt(data.last_check_at ?? null)
      setLastCategoryChecks(data.last_category_checks || {})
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
          if (change.kind === 'attach' || change.kind === 'create') {
            const resolution = change.resolution
            if (resolution && checkScopeRef.current === resolution.scope) {
              changeUnknown(resolution.code, (unknownRef.current.get(resolution.code) ?? 0) + resolution.count)
            }
            if (countSessionRef.current.has(change.itemId)) {
              updateCount(change.itemId, null)
              setCheckError(message + ' — recount the affected item before saving.')
            }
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
  const queueCreate = (draft: Omit<StockItem, 'id'>, resolution?: UnknownResolution) => {
    const item: StockItem = { ...draft, id: crypto.randomUUID() }
    enqueue({ id: opId(), kind: 'create', itemId: item.id, item, resolution })
    return item
  }

  /** Attach a barcode to an item locally now, server behind the scenes. */
  const queueAttach = (itemId: string, barcode: string, resolution?: UnknownResolution) =>
    enqueue({ id: opId(), kind: 'attach', itemId, barcode, resolution })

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
      const draft = JSON.parse(localStorage.getItem(CHECK_DRAFT_KEY) || 'null')
      const savedCheck = JSON.parse(localStorage.getItem(CHECK_KEY) || '[]')
      if (draft && isCheckScope(draft.scope) && Array.isArray(draft.counts)) {
        setScope(draft.scope)
        countSessionRef.current = new Map(draft.counts)
        baselineRef.current = new Map(Array.isArray(draft.baseline) ? draft.baseline : [])
        unknownRef.current = new Map(Array.isArray(draft.unknown) ? draft.unknown : [])
        setCountVersion(v => v + 1)
      } else if (Array.isArray(savedCheck) && savedCheck.length) {
        // Preserve old observations as an All stock draft. Older missing
        // observations will require physical confirmation before saving.
        setScope('all')
        countSessionRef.current = new Map(savedCheck.map(([id, value]) => [
          id, typeof value === 'number' ? { counted: value, expected: null, version: null } : value,
        ]))
        setCountVersion(v => v + 1)
      }
      const savedSubmission = JSON.parse(localStorage.getItem(CHECK_SUBMISSION_KEY) || 'null')
      if (isCheckSubmission(savedSubmission)) {
        submissionRef.current = savedSubmission
        setSubmission(savedSubmission)
        setScope(savedSubmission.category || 'all')
        setShowStockCheck(true)
      }
      const cached = JSON.parse(localStorage.getItem(ITEMS_CACHE_KEY) || 'null')
      if (Array.isArray(cached)) {
        serverItemsRef.current = cached
        showItems(cached)
        if (checkScopeRef.current && !baselineRef.current.size) {
          baselineRef.current = new Map(cached.filter(i => inCheckScope(i, checkScopeRef.current!)).map(i => [i.id, observeCount(i, 0)]))
          persistCheck()
        }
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

  const checkInProgress = Boolean(submission) || Boolean(checkScope)
  const scannedUnits = [...countSessionRef.current.values()].reduce((sum,c)=>sum+c.counted,0)
  const unmatchedUnits = [...unknownRef.current.values()].reduce((sum,n)=>sum+n,0)
  const startStockCheck = () => setShowStockCheck(true)
  const openCountScanner = () => {
    setShowStockCheck(false)
    setScannerMode('count')
    setShowScanner(true)
  }
  const beginCheck = (scope: CheckScope) => {
    if (checkScopeRef.current || submissionRef.current) return
    setScope(scope)
    baselineRef.current = new Map(itemsRef.current.filter(i=>inCheckScope(i,scope)).map(i=>[i.id,observeCount(i,0)]))
    persistCheck()
    setCheckError('')
    openCountScanner()
  }

  const finishStockCheck = async (complete = false) => {
    if (submittingRef.current) return
    if (pendingRef.current.length || flushingRef.current) {
      setCheckError('Wait for pending stock changes to sync before saving the check.')
      return
    }
    let request = submissionRef.current
    if (!request) {
      const scope = checkScopeRef.current
      if (!scope || unknownRef.current.size) {
        setCheckError('Match or remove the unrecognised scans before saving.')
        return
      }
      const scoped = itemsRef.current.filter(i=>inCheckScope(i,scope))
      const review = prepareScopedCheck(itemsRef.current, countSessionRef.current, scope, complete, baselineRef.current)
      if (review.conflicts.length || !review.counts.length) {
        setCheckError('Stock changed while counting. Enter the actual count for the highlighted lines, then retry.')
        return
      }
      const missing = scoped.filter(i=>!countSessionRef.current.has(i.id)&&i.quantity>0)
      const missingUnits = missing.reduce((n,i)=>n+i.quantity,0)
      const scopeText = scopeLabel(scope)
      const warning = complete && missing.length
        ? `\n\n${missing.length} unscanned lines (${missingUnits} recorded units, including any uncoded items) will be set to zero. Confirm you've physically checked for them.`
        : complete ? '' : '\n\nUnscanned parts will not be changed.'
      if (!window.confirm(`Save ${review.full ? scopeText : scopeText+' partial'} stocktake?\n${review.corrected} quantities to correct.${warning}`)) return
      request = { check_id: crypto.randomUUID(), full: review.full, counts: review.counts, ...(scope==='all'?{}:{category:scope}) }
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
          (request.category && data.category !== request.category) ||
          typeof data.corrected !== 'number' || typeof data.full !== 'boolean') {
        throw new Error(data.error || 'No confirmed save receipt. Retry to check whether it was saved.')
      }
      // An acknowledged receipt is the only way a submitted draft is cleared.
      if (!setPendingSubmission(null)) throw new Error('Saved on server, but this device could not clear the receipt. Retry to confirm.')
      clearCheck()
      if (data.full && request.category) setLastCategoryChecks(previous=>({...previous,[request.category!]:data.checked_at}))
      else if (data.full) setLastCheckAt(data.checked_at)
      setShowStockCheck(false)
      flash(`${scopeLabel(request.category||'all')} ${data.full?'':'partial '}check saved — ${data.corrected} corrected`)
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
    if (mode === 'count' && checkScopeRef.current && !submissionRef.current) {
      if (!found) {
        changeUnknown(barcode,(unknownRef.current.get(barcode)??0)+extra)
        return
      }
      if (!inCheckScope(found,checkScopeRef.current)) { flash(`${found.name} is outside this stocktake`,'err'); return }
      const counted = (countSessionRef.current.get(found.id)?.counted ?? 0) + extra
      updateCount(found.id, counted)
      flash(`${found.name}: counted ${counted}`)
      return
    }
    if (!found || mode === 'count') return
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
      const scope = checkScopeRef.current
      if (submissionRef.current || !scope) return
      const found = itemsRef.current.find(i => i.barcodes.includes(barcode))
      if (!found) {
        // Keep scanning. Resolve unfamiliar QR codes in the results rather
        // than opening a form over the camera for every box.
        changeUnknown(barcode, (unknownRef.current.get(barcode) ?? 0) + 1)
        return
      }
      if (!inCheckScope(found,scope)) { flash(`${found.name} is outside this stocktake`,'err'); return }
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
      setMatchingStocktake(false)
      setShowNewFromCode(false)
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

  const closeCodeMatch = () => { setPendingBarcode(null); setShowNewFromCode(false); setMatchingStocktake(false) }
  const resolveUnknown = (code: string) => {
    setMatchingStocktake(true)
    setShowNewFromCode(false)
    setPendingBarcode(code)
  }
  const linkCode = (target: StockItem, code: string) => {
    const actualOwner = itemsRef.current.find(i=>i.barcodes.includes(code))
    if (actualOwner && actualOwner.id !== target.id) { flash('This code is already linked to another part','err'); return }
    if (matchingStocktake) {
      const scope = checkScopeRef.current
      const count = unknownRef.current.get(code) ?? 0
      if (!scope || !count || !inCheckScope(target,scope)) return
      const resolution = {code,count,scope}
      if (!actualOwner) queueAttach(target.id,code,resolution)
      updateCount(target.id,(countSessionRef.current.get(target.id)?.counted??0)+count)
      changeUnknown(code,0)
      flash(`${target.name}: ${count} matched`)
    } else {
      if (!actualOwner) queueAttach(target.id,code)
      if (scannerMode==='out' && target.quantity===0) flash('Barcode linked — no stock available to remove','err')
      else queueChange(target.id,scannerMode==='out'?-1:1,code)
    }
    closeCodeMatch()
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
            <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
              Screens checked: {describeCheck(lastCategoryChecks.screen ?? lastCheckAt)} · Batteries: {describeCheck(lastCategoryChecks.battery ?? lastCheckAt)}
            </p>
          )}

          {checkInProgress && !showStockCheck && (
            <button
              onClick={startStockCheck}
              className="w-full mb-3 py-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 font-bold text-sm"
            >
              {submission ? 'Stock check awaiting save confirmation' : `${scopeLabel(checkScope || 'all')}: ${scannedUnits+unmatchedUnits} scanned`} · Resume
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
                      {['check','check_partial','check_category'].includes(r.action) ? (
                        <span className="font-semibold">{r.category ? CATEGORY_LABELS[r.category] || r.category : 'All stock'}{r.action==='check_partial'?' partial':''} check completed</span>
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
            if (!attachBarcodeTo && scannerMode === 'count') setShowStockCheck(true)
          }}
          onScan={handleScan}
          onBulk={attachBarcodeTo ? undefined : handleBulk}
          initialMode={scannerMode}
          modeLocked={Boolean(attachBarcodeTo) || scannerMode === 'count'}
          onModeChange={setScannerMode}
          allowCountMode={false}
          countTitle={checkScope ? `${scopeLabel(checkScope)} stocktake` : undefined}
          countSummary={scannerMode==='count'?{units:scannedUnits+unmatchedUnits,unmatched:unmatchedUnits}:undefined}
          describeCode={(code, mode) => {
            const item = itemsRef.current.find(i => i.barcodes.includes(code))
            if (!item) return mode==='count'?`Unmatched code · ${unknownRef.current.get(code)??0} scanned`:undefined
            if (mode==='count'&&checkScope&&!inCheckScope(item,checkScope)) return `${item.name} — not in this stocktake`
            return mode === 'count' ? `${item.name}: counted ${countSessionRef.current.get(item.id)?.counted ?? 0}` : `${item.name}: ${item.quantity} in stock`
          }}
          paused={Boolean(pendingBarcode) || showStockCheck}
          zIndex={attachBarcodeTo ? 'z-[60]' : 'z-50'}
        />
      )}

      {pendingBarcode && !showNewFromCode && (
        <CodeMatchPanel key={pendingBarcode} code={pendingBarcode} items={items}
          scope={matchingStocktake?checkScope||'all':'all'}
          quantity={matchingStocktake?unknownRef.current.get(pendingBarcode)??1:1}
          onMatch={target=>linkCode(target,pendingBarcode)}
          onNew={matchingStocktake||scannerMode!=='out'?()=>setShowNewFromCode(true):undefined}
          onClose={closeCodeMatch}
          onIgnore={matchingStocktake?()=>{
            if (window.confirm('Remove this unrecognised scan from the count?')) {
              changeUnknown(pendingBarcode,0); closeCodeMatch()
            }
          }:undefined}
        />
      )}
      {((pendingBarcode && showNewFromCode) || showAddItem) && (
        <NewItemForm
          barcode={pendingBarcode}
          items={items}
          forcedCategory={matchingStocktake && checkScope && checkScope!=='all'?checkScope:undefined}
          initialQuantity={matchingStocktake&&pendingBarcode?unknownRef.current.get(pendingBarcode)??1:1}
          onClose={() => { if (pendingBarcode) setShowNewFromCode(false); else setShowAddItem(false) }}
          onCreate={(draft) => {
            const counting = matchingStocktake && pendingBarcode && checkScopeRef.current
            const resolution = counting?{code:pendingBarcode!,count:unknownRef.current.get(pendingBarcode!)??draft.quantity,scope:counting}:undefined
            const item = queueCreate(counting ? { ...draft, quantity: 0 } : draft,resolution)
            if (counting) {
              updateCount(item.id,draft.quantity)
              changeUnknown(pendingBarcode!,0)
            }
            closeCodeMatch(); setShowAddItem(false)
            flash(counting ? `${item.name}: counted ${draft.quantity}` : `${item.name} added — qty ${item.quantity}`)
          }}
          onAttach={linkCode}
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

      {showStockCheck && !checkScope && (
        <SlideUpPanel isOpen onClose={()=>setShowStockCheck(false)} title="What are you counting?" minHeight="auto">
          <div className="space-y-3">
            {(['screen','battery','other','all'] as CheckScope[]).filter(scope=>scope!=='other'||items.some(i=>i.category==='other')).map(scope=>{
              const rows=items.filter(i=>inCheckScope(i,scope))
              return <button key={scope} onClick={()=>beginCheck(scope)} disabled={!rows.length} className="w-full flex items-center justify-between p-4 rounded-xl bg-gray-100 dark:bg-gray-700 text-left disabled:opacity-40">
                <span><span className="block font-bold text-lg">{scopeLabel(scope)}</span><span className="text-xs text-gray-500 dark:text-gray-400">{rows.reduce((n,i)=>n+i.quantity,0)} units on record{scope!=='all'?` · Last check ${describeCheck(lastCategoryChecks[scope]??lastCheckAt)}`:''}</span></span>
                <ScanBarcode className="h-6 w-6 text-primary"/>
              </button>
            })}
            <p className="text-xs text-gray-500 dark:text-gray-400">Choose a category to start scanning.</p>
          </div>
        </SlideUpPanel>
      )}
      {showStockCheck && checkScope && (
        <StockCheckPanel
          items={items}
          scope={checkScope}
          counted={countSessionRef.current}
          baseline={baselineRef.current}
          unknown={unknownRef.current}
          version={countVersion}
          onSetCount={updateCount}
          onResolve={resolveUnknown}
          pendingCount={pendingCount}
          submission={submission}
          saving={savingCheck}
          error={checkError}
          onScanToCount={openCountScanner}
          onSave={finishStockCheck}
          onDiscard={() => {
            if (submissionRef.current || pendingRef.current.length || !window.confirm('Discard this stocktake? Already linked catalogue codes are kept.')) return
            clearCheck()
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

function NewItemForm({ barcode, items, onClose, onCreate, onAttach, onError, forcedCategory, initialQuantity=1 }: {
  barcode: string | null
  items: StockItem[]
  onClose: () => void
  onCreate: (draft: Omit<StockItem, 'id'>) => void
  onAttach: (target: StockItem, barcode: string) => void
  onError: (msg: string) => void
  forcedCategory?: string
  initialQuantity?: number
}) {
  const [name, setName] = useState('')
  // Remember the last make so a run of iPad stock doesn't need re-picking.
  const [make, setMake] = useState<string>(() =>
    (typeof window !== 'undefined' && localStorage.getItem('stock_last_make')) || 'iPhone'
  )
  // Remember the part type too — a batch of batteries shouldn't need
  // "Battery" tapped on every single one.
  const [category, setCategory] = useState<string>(() =>
    forcedCategory || (typeof window !== 'undefined' && localStorage.getItem('stock_last_category')) || 'screen'
  )
  const [deviceModel, setDeviceModel] = useState('')
  const [quantity, setQuantity] = useState(initialQuantity)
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
  const attachableItems = matchingItems.filter(i=>!forcedCategory||i.category===forcedCategory)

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
      <div className="bg-white dark:bg-gray-800 rounded-2xl w-full max-w-md max-h-[90dvh] overflow-y-auto p-5 shadow-2xl">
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
              {attachableItems.length === 0 && (
                <p className="text-sm text-gray-500 dark:text-gray-400 py-3 text-center">No items match</p>
              )}
              {attachableItems.map(i => (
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
          {STOCK_CATEGORIES.filter(c=>!forcedCategory||c===forcedCategory).map(c => (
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

function CodeMatchPanel({ code, items, scope, quantity, onMatch, onNew, onClose, onIgnore }: {
  code: string; items: StockItem[]; scope: CheckScope; quantity: number
  onMatch: (item: StockItem) => void; onNew: (() => void) | undefined; onClose: () => void; onIgnore?: () => void
}) {
  const [search,setSearch] = useState('')
  const suggestions = suggestStockMatches(code,items,scope)
  const terms = search.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const matches = items.filter(i=>inCheckScope(i,scope) && terms.every(t=>`${i.name} ${i.device_model||''} ${i.barcodes.join(' ')}`.toLowerCase().includes(t)))
  const candidates = search.trim() ? matches : suggestions.map(s=>s.item)
  return <div className="fixed inset-0 z-[65] flex items-end justify-center bg-black/60">
    <section role="dialog" aria-modal="true" aria-label="Match supplier code" className="w-full max-w-2xl rounded-t-3xl bg-white dark:bg-gray-800 max-h-[90dvh] flex flex-col">
      <div className="p-4 border-b dark:border-gray-700 flex justify-between items-start">
        <div className="min-w-0"><h2 className="text-lg font-bold">Match supplier code</h2>
          <p className="text-xs text-gray-500 break-all mt-1">{code}</p>
          <p className="text-sm font-semibold mt-1">{quantity} scanned · choose the existing part</p></div>
        <button onClick={onClose} aria-label="Close match" className="p-2"><X className="h-5 w-5"/></button>
      </div>
      <div className="p-4"><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search e.g. iPhone 13 Pro OLED" className="w-full rounded-xl border dark:border-gray-600 dark:bg-gray-900 px-3 py-3 text-sm"/></div>
      <div className="px-4 pb-3 min-h-0 overflow-y-auto flex-1 space-y-2">
        {!search.trim() && <p className="text-sm font-semibold text-gray-500">{suggestions.length?'Suggested matches — check the model and type':'No reliable suggestion. Search by model, or select an existing part below.'}</p>}
        {(candidates.length?candidates:search.trim()?[]:matches).map(item=><button key={item.id} onClick={()=>onMatch(item)} className="w-full rounded-xl border dark:border-gray-600 px-3 py-3 text-left flex justify-between gap-2 items-center">
          <span className="min-w-0"><span className="block font-semibold text-sm">{item.name}</span><span className="text-xs text-gray-500">{suggestions.find(s=>s.item.id===item.id)?.reason||CATEGORY_LABELS[item.category]||item.category}</span></span>
          <span className="text-xs shrink-0 font-semibold text-gray-500">{item.quantity} in stock</span>
        </button>)}
        {search.trim()&&!matches.length&&<p className="text-sm text-gray-500">No matching parts.</p>}
      </div>
      <div className="p-4 border-t dark:border-gray-700 space-y-2">
        {onNew&&<button onClick={onNew} className="w-full rounded-xl bg-primary text-white font-semibold py-3">Create a new part</button>}
        {onIgnore&&<button onClick={onIgnore} className="w-full text-sm font-semibold text-red-600 dark:text-red-400 py-2">Ignore this scan</button>}
      </div>
    </section>
  </div>
}

function StockCheckPanel({items,scope,counted,baseline,unknown,version,onSetCount,onResolve,pendingCount,submission,saving,error,onScanToCount,onSave,onDiscard,onClose}: {
  items: StockItem[]; scope: CheckScope; counted: Map<string,StockCount>; baseline: Map<string,StockCount>; unknown: Map<string,number>; version: number
  onSetCount: (id:string,n:number|null)=>void; onResolve: (code:string)=>void
  pendingCount: number; submission: CheckSubmission|null; saving: boolean; error: string
  onScanToCount:()=>void; onSave:(complete?:boolean)=>void; onDiscard:()=>void; onClose:()=>void
}) {
  const [filter,setFilter]=useState<'differences'|'scanned'|'all'>(counted.size?'scanned':'differences')
  const [search,setSearch]=useState('')
  void version
  const scoped=items.filter(i=>inCheckScope(i,scope))
  const full=prepareScopedCheck(items,counted,scope,true,baseline)
  const partial=prepareScopedCheck(items,counted,scope,false,baseline)
  const conflicts=new Set(full.conflicts)
  const missing=[...counted.keys()].filter(id=>!scoped.some(i=>i.id===id))
  const diff=(i:StockItem)=>(counted.get(i.id)?.counted??0)-i.quantity
  const recorded=scoped.reduce((sum,i)=>sum+i.quantity,0)
  const scans=[...counted.values()].reduce((sum,c)=>sum+c.counted,0)
  const unmatched=[...unknown.values()].reduce((sum,n)=>sum+n,0)
  const differences=scoped.filter(i=>diff(i)!==0||conflicts.has(i.id)).length
  const rows=scoped.filter(i=>(search.trim()||filter==='all'||(filter==='scanned'?counted.has(i.id):diff(i)!==0||conflicts.has(i.id))) &&
    search.toLowerCase().trim().split(/\s+/).every(t=>`${i.name} ${i.barcodes.join(' ')}`.toLowerCase().includes(t)))
    .sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}))
  const blocked=Boolean(pendingCount||unmatched||saving)
  return <SlideUpPanel isOpen={true} onClose={onClose} title={`${scopeLabel(scope)} stocktake`} minHeight="85vh">
    <div className="space-y-4">
      {error&&<p role="alert" className="rounded-xl bg-amber-50 dark:bg-amber-900/30 p-3 text-sm font-semibold text-amber-800 dark:text-amber-200">{error}</p>}
      {submission?<div className="space-y-3">
        <p className="text-sm">This stocktake is awaiting confirmation. Retrying will not apply it twice.</p>
        <button onClick={()=>onSave()} disabled={saving||pendingCount>0} className="w-full h-12 bg-primary text-white rounded-xl font-bold disabled:opacity-50">{saving?'Confirming save…':'Retry / confirm save'}</button>
      </div>:<>
        <div className="grid grid-cols-3 gap-2 text-center">
          {[[scans+unmatched,'Scanned'],[recorded,'Recorded'],[differences,'Differences']].map(([n,label])=><div key={label} className="rounded-xl bg-gray-100 dark:bg-gray-700 p-3"><div className="text-2xl font-black tabular-nums">{n}</div><div className="text-xs font-semibold text-gray-500 dark:text-gray-300">{label}</div></div>)}
        </div>
        <div className="flex gap-2">
          <button onClick={onScanToCount} disabled={saving} className="flex-1 flex gap-2 items-center justify-center border border-primary text-primary dark:text-blue-300 font-bold rounded-xl py-3"><ScanBarcode className="h-5 w-5"/> Scan more</button>
          <button onClick={()=>onSave(true)} disabled={blocked||conflicts.size>0||!counted.size} className="flex-1 bg-primary text-white font-bold rounded-xl py-3 disabled:opacity-45">Reconcile</button>
        </div>
        {pendingCount>0&&<p className="text-xs text-amber-600">Waiting for linked parts to sync before saving.</p>}
        {unknown.size>0&&<div className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-900/20 p-3 space-y-2">
          <h3 className="font-bold text-sm text-amber-800 dark:text-amber-200">{unmatched} unmatched scan{unmatched===1?'':'s'} · {unknown.size} code{unknown.size===1?'':'s'}</h3>
          {[...unknown].map(([code,n])=><button key={code} onClick={()=>onResolve(code)} className="w-full flex items-center gap-2 text-left rounded-lg bg-white dark:bg-gray-800 px-3 py-2">
            <span className="text-xs break-all flex-1">{code}</span><span className="font-bold shrink-0">×{n}</span><span className="text-primary dark:text-blue-300 font-bold text-sm shrink-0">Match</span>
          </button>)}
        </div>}
        {conflicts.size>0&&<p className="text-xs text-amber-700 dark:text-amber-300">Stock changed during the count. Enter a fresh physical count on highlighted rows before reconciling.</p>}
        {missing.map(id=><button key={id} onClick={()=>onSetCount(id,null)} className="w-full text-left text-sm p-2 rounded-lg bg-amber-50 dark:bg-amber-900/30">Part removed or moved to another category — remove old count</button>)}
        <div className="flex gap-1 rounded-xl bg-gray-100 dark:bg-gray-700 p-1">
          {(['differences','scanned','all'] as const).map(f=><button key={f} onClick={()=>{setFilter(f);setSearch('')}} className={`flex-1 rounded-lg px-2 py-2 text-sm font-semibold capitalize ${filter===f?'bg-white dark:bg-gray-900 shadow-sm':'text-gray-500 dark:text-gray-300'}`}>{f}</button>)}
        </div>
        <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Find a part to count manually…" className="w-full px-3 py-2.5 rounded-xl border dark:border-gray-600 dark:bg-gray-900 text-sm"/>
        <div className="overflow-hidden rounded-xl border dark:border-gray-700">
          <div className="grid grid-cols-[minmax(0,1fr)_54px_66px_44px] items-center gap-1 text-[11px] font-bold text-gray-500 bg-gray-50 dark:bg-gray-900 px-2 py-2 text-center"><span className="text-left">Part</span><span>Recorded</span><span>Counted</span><span>Diff</span></div>
          {rows.map(i=>{
            const obs=counted.get(i.id)
            const changed=conflicts.has(i.id)
            return <div key={i.id} className={`grid grid-cols-[minmax(0,1fr)_54px_66px_44px] gap-1 items-center border-t dark:border-gray-700 px-2 py-2.5 ${changed?'bg-amber-50 dark:bg-amber-900/20':''}`}>
              <div className="min-w-0"><p className="text-sm font-semibold break-words leading-tight">{i.name}</p><p className="text-[11px] text-gray-500">{changed?'Recount needed':!obs?'Not scanned':!i.barcodes.length?'No barcode':''}</p></div>
              <span className="text-sm text-center tabular-nums">{i.quantity}</span>
              <input aria-label={`Counted ${i.name}`} inputMode="numeric" type="number" min={0} value={obs?.counted??''} placeholder="—" onChange={e=>{
                if(e.target.value==='') onSetCount(i.id,null)
                else {const n=Number(e.target.value); if(Number.isInteger(n)&&n>=0){if(changed)onSetCount(i.id,null);onSetCount(i.id,n)}}
              }} className="w-full min-w-0 text-center rounded-lg border border-gray-300 dark:border-gray-600 dark:bg-gray-900 text-sm font-bold py-2 tabular-nums"/>
              <span className={`text-center text-sm font-bold tabular-nums ${diff(i)<0?'text-red-600':diff(i)>0?'text-green-600':'text-gray-400'}`}>{diff(i)>0?'+':''}{diff(i)}</span>
            </div>
          })}
          {!rows.length&&<p className="p-4 text-center text-sm text-gray-500">{filter==='differences'?'No differences to show.':filter==='scanned'?'Nothing counted yet.':'No matching parts.'}</p>}
        </div>
        <p className="text-xs text-gray-500">Unscanned parts only become zero if you confirm a full reconciliation. You can type a physical count directly.</p>
        <button onClick={()=>onSave(false)} disabled={blocked||partial.conflicts.length>0||!partial.counts.length} className="w-full h-11 rounded-xl border dark:border-gray-600 font-semibold text-sm disabled:opacity-40">Save counted parts only</button>
        <button onClick={onDiscard} disabled={pendingCount>0||saving} className="w-full text-sm font-semibold py-2 text-gray-500">Discard stocktake</button>
      </>}
    </div>
  </SlideUpPanel>
}
