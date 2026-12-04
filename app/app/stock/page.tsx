'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase-browser'
import { Search, Home, Bell, Settings, ScanBarcode, Plus, Minus, Trash2, X, Barcode } from 'lucide-react'
import Link from 'next/link'
import StockScanner, { type ScanMode } from '@/components/StockScanner'
import SlideUpPanel from '@/components/SlideUpPanel'
import { STOCK_CATEGORIES, type StockItem } from '@/lib/stock'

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

const PENDING_KEY = 'stock_pending_v1'
const ITEMS_CACHE_KEY = 'stock_items_cache_v1'

export default function StockPage() {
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
  const countSessionRef = useRef<Map<string, number>>(new Map())
  const [showStockCheck, setShowStockCheck] = useState(false)
  const [showAddItem, setShowAddItem] = useState(false)
  const [editItem, setEditItem] = useState<StockItem | null>(null)
  const [toast, setToast] = useState<Toast>(null)

  const supabase = createClient() as any

  const flash = (text: string, kind: 'ok' | 'err' = 'ok') => {
    setToast({ text, kind })
    setTimeout(() => setToast(null), 3500)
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

  const loadItems = async () => {
    try {
      const res = await fetch('/api/stock')
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || `Could not load stock (HTTP ${res.status})`)
      serverItemsRef.current = data.items || []
      try { localStorage.setItem(ITEMS_CACHE_KEY, JSON.stringify(serverItemsRef.current)) } catch { /* ignore */ }
      showItems(serverItemsRef.current)
      setLoadError('')
    } catch (e: any) {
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
                  body: JSON.stringify({ item_id: change.itemId, delta: change.delta, barcode: change.barcode }),
                })
        } catch {
          setSyncOffline(true)
          retryTimer.current = setTimeout(flushQueue, 4000)
          return
        }
        if (res.status >= 500 || res.status === 401) {
          setSyncOffline(true)
          retryTimer.current = setTimeout(flushQueue, 4000)
          return
        }
        // 2xx = saved; other 4xx (e.g. item deleted) can never succeed — drop it.
        const data = await res.json().catch(() => ({} as any))
        if (!res.ok) flash(data.error || 'A change could not be saved', 'err')
        else if (data.warning) flash(data.warning, 'err')
        pendingRef.current = pendingRef.current.filter(p => p.id !== change.id)
        persistPending()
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
  const opId = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`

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
      const cached = JSON.parse(localStorage.getItem(ITEMS_CACHE_KEY) || 'null')
      if (Array.isArray(cached)) {
        serverItemsRef.current = cached
        showItems(cached)
        setLoading(false)
      }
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

  const filtered = useMemo(() => {
    let list = items
    if (category !== 'all') list = list.filter(i => i.category === category)
    if (searchTerm) {
      const tokens = searchTerm.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
      list = list.filter(i => {
        const hay = `${i.name} ${i.device_make || ''} ${i.device_model || ''} ${i.barcodes.join(' ')}`.toLowerCase()
        return tokens.every(t => hay.includes(t))
      })
    }
    return list
  }, [items, category, searchTerm])

  const counts = useMemo(() => ({
    all: items.length,
    screen: items.filter(i => i.category === 'screen').length,
    battery: items.filter(i => i.category === 'battery').length,
    other: items.filter(i => i.category === 'other').length,
  }), [items])

  const outOfStock = items.filter(i => i.quantity === 0).length

  /** "+5 more of the same" from the scanner — one queued change, not five. */
  const handleBulk = (barcode: string, extra: number, mode: ScanMode) => {
    if (attachBarcodeTo) return
    const found = itemsRef.current.find(i => i.barcodes.includes(barcode))
    if (!found) {
      flash('Save the new item first — its form has a quantity', 'err')
      return
    }
    if (mode === 'count') {
      const counted = (countSessionRef.current.get(found.id) ?? 0) + extra
      countSessionRef.current.set(found.id, counted)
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
    if (mode === 'count') {
      const found = itemsRef.current.find(i => i.barcodes.includes(barcode))
      if (!found) {
        if (pendingBarcode) {
          flash('Finish naming the current item first', 'err')
          return
        }
        setPendingBarcode(barcode)
        return
      }
      const counted = (countSessionRef.current.get(found.id) ?? 0) + 1
      countSessionRef.current.set(found.id, counted)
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
              onClick={() => setShowScanner(true)}
              className="flex-1 h-14 bg-primary text-white rounded-xl font-bold text-lg shadow-md flex items-center justify-center gap-2 active:scale-95 transition-transform"
            >
              <ScanBarcode className="h-6 w-6" />
              Scan
            </button>
            <button
              onClick={() => setShowAddItem(true)}
              className="h-14 px-5 bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-white rounded-xl font-bold flex items-center gap-2"
            >
              <Plus className="h-5 w-5" />
              New
            </button>
          </div>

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
            {(['all', ...STOCK_CATEGORIES] as const).map(c => (
              <button
                key={c}
                onClick={() => setCategory(c)}
                className={`px-4 py-2 rounded-full font-bold text-sm whitespace-nowrap ${
                  category === c
                    ? 'bg-primary text-white'
                    : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300'
                }`}
              >
                {c === 'all' ? 'All' : CATEGORY_LABELS[c]} ({counts[c]})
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
        </div>
      </header>

      {/* Item list */}
      <main className="p-4 space-y-3">
        {loadError && (
          <div className="bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-xl p-4 text-red-700 dark:text-red-300 text-sm font-medium">
            {loadError}
          </div>
        )}

        {filtered.length === 0 && !loadError && (
          <div className="text-center py-12">
            <ScanBarcode className="h-12 w-12 text-gray-300 dark:text-gray-600 mx-auto mb-3" />
            <p className="text-gray-500 dark:text-gray-400 font-medium">
              {items.length === 0 ? 'No stock yet — scan your first barcode to add an item' : 'Nothing matches that search'}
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
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                  {CATEGORY_LABELS[item.category] || item.category}
                  {item.device_model ? ` · ${[item.device_make, item.device_model].filter(Boolean).join(' ')}` : ''}
                  {' · '}{item.barcodes.length} barcode{item.barcodes.length === 1 ? '' : 's'}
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
                    : item.quantity === 1
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-gray-900 dark:text-white'
                }`}>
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
          </div>
        ))}
      </main>

      {/* Scanner overlay */}
      {showScanner && (
        <StockScanner
          onClose={() => {
            setShowScanner(false)
            setAttachBarcodeTo(null)
            if (countSessionRef.current.size > 0) setShowStockCheck(true)
          }}
          onScan={handleScan}
          onBulk={handleBulk}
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
            const item = queueCreate(draft)
            setPendingBarcode(null)
            setShowAddItem(false)
            flash(`${item.name} added — qty ${item.quantity}`)
          }}
          onAttach={(target, code) => {
            queueAttach(target.id, code)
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
          onClose={() => setEditItem(null)}
          onSaved={(msg) => { flash(msg); setEditItem(null); loadItems() }}
          onError={(msg) => flash(msg, 'err')}
          onScanRequested={() => {
            // Attach another barcode to this item by scanning it
            setAttachBarcodeTo(editItem.id)
            setShowScanner(true)
          }}
        />
      )}

      {/* Stocktake review — shown after a Count-mode scanning session */}
      {showStockCheck && (
        <StockCheckPanel
          items={items}
          counted={countSessionRef.current}
          beforeApply={(ids) => {
            // Counted figures are the physical truth — unsynced ± changes
            // for those items must not be added on top of them.
            pendingRef.current = pendingRef.current.filter(p => !ids.includes(p.itemId))
            persistPending()
          }}
          onClose={() => {
            setShowStockCheck(false)
            countSessionRef.current = new Map()
          }}
          onApplied={(msg) => {
            flash(msg)
            setShowStockCheck(false)
            countSessionRef.current = new Map()
            loadItems()
          }}
          onError={(msg) => flash(msg, 'err')}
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
  const [category, setCategory] = useState<string>('screen')
  const [deviceModel, setDeviceModel] = useState('')
  const [quantity, setQuantity] = useState(1)
  const [saving, setSaving] = useState(false)
  // Strip a typed "iPhone"/"iPad" prefix — the make is already chosen.
  const cleanModel = deviceModel.trim().replace(new RegExp(`^${make}\\s*`, 'i'), '').trim()
  const isOther = category === 'other'
  const autoName = [make === 'Other' ? '' : make, cleanModel, isOther ? '' : CATEGORY_SINGULAR[category]]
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
    try { localStorage.setItem('stock_last_make', make) } catch { /* ignore */ }
    onCreate({
      name: finalName,
      category,
      device_make: make === 'Other' ? null : make,
      device_model: cleanModel || null,
      quantity,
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
            <button key={m} onClick={() => setMake(m)}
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
            <button key={c} onClick={() => setCategory(c)}
              className={`flex-1 py-2.5 rounded-xl font-bold text-sm ${
                category === c ? 'bg-primary text-white' : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'
              }`}>
              {CATEGORY_SINGULAR[c]}
            </button>
          ))}
        </div>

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
        <div className="flex items-center gap-3 mb-5">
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

function EditItemPanel({ item, onClose, onSaved, onError, onScanRequested }: {
  item: StockItem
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
  const [newBarcode, setNewBarcode] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setName(item.name)
    setCategory(item.category)
    setDeviceMake(item.device_make || '')
    setDeviceModel(item.device_model || '')
    setNotes(item.notes || '')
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
/*  Stocktake review — after Count mode, set counts to what was seen   */
/* ------------------------------------------------------------------ */

function StockCheckPanel({ items, counted, beforeApply, onClose, onApplied, onError }: {
  items: StockItem[]
  counted: Map<string, number>
  beforeApply: (itemIds: string[]) => void
  onClose: () => void
  onApplied: (msg: string) => void
  onError: (msg: string) => void
}) {
  const [zeroUnseen, setZeroUnseen] = useState(false)
  const [saving, setSaving] = useState(false)

  const countedItems = items.filter(i => counted.has(i.id))
  // Anything with stock on record that never got a scan this session.
  const unseen = items.filter(i => !counted.has(i.id) && i.quantity > 0)

  const diffs = countedItems.filter(i => counted.get(i.id) !== i.quantity)

  const apply = async () => {
    setSaving(true)
    const changes: { id: string; name: string; quantity: number }[] = [
      ...diffs.map(i => ({ id: i.id, name: i.name, quantity: counted.get(i.id)! })),
      ...(zeroUnseen ? unseen.map(i => ({ id: i.id, name: i.name, quantity: 0 })) : []),
    ]

    beforeApply(changes.map(c => c.id))
    let applied = 0
    for (const change of changes) {
      try {
        const res = await fetch(`/api/stock/${change.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ quantity: change.quantity }),
        })
        if (!res.ok) {
          onError(`Could not update ${change.name}`)
        } else {
          applied++
        }
      } catch {
        onError(`Could not update ${change.name}`)
      }
    }
    setSaving(false)
    onApplied(applied > 0
      ? `Stock check saved — ${applied} item${applied === 1 ? '' : 's'} updated`
      : 'Stock check done — everything already matched')
  }

  return (
    <SlideUpPanel isOpen={true} onClose={onClose} title="Stock check" minHeight="70vh">
      <div className="space-y-4">
        <p className="text-sm text-gray-500 dark:text-gray-400">
          You scanned {countedItems.length} item{countedItems.length === 1 ? '' : 's'}.
          Counted figures replace what's on record.
        </p>

        {/* Scanned items */}
        <div className="space-y-2">
          {countedItems.map(i => {
            const countedQty = counted.get(i.id)!
            const diff = countedQty - i.quantity
            return (
              <div
                key={i.id}
                className="flex items-center justify-between bg-gray-50 dark:bg-gray-700 rounded-xl px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="font-bold text-gray-900 dark:text-white text-sm truncate">{i.name}</p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    counted {countedQty} · was {i.quantity}
                  </p>
                </div>
                <span className={`ml-3 flex-shrink-0 text-xs font-black px-2 py-1 rounded-lg ${
                  diff === 0
                    ? 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-400'
                    : diff > 0
                      ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-400'
                      : 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-400'
                }`}>
                  {diff === 0 ? 'OK' : diff > 0 ? `+${diff}` : diff}
                </span>
              </div>
            )
          })}
        </div>

        {/* Not seen this session */}
        {unseen.length > 0 && (
          <div className="border border-amber-200 dark:border-amber-800 rounded-xl p-3">
            <p className="text-sm font-bold text-amber-700 dark:text-amber-400 mb-1">
              Not scanned ({unseen.length})
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
              {unseen.slice(0, 6).map(i => `${i.name} (${i.quantity})`).join(', ')}
              {unseen.length > 6 ? ` +${unseen.length - 6} more` : ''}
            </p>
            <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
              <input
                type="checkbox"
                checked={zeroUnseen}
                onChange={(e) => setZeroUnseen(e.target.checked)}
                className="w-5 h-5 rounded"
              />
              These are all gone — set them to 0
            </label>
          </div>
        )}

        <button
          onClick={apply}
          disabled={saving}
          className="w-full h-12 bg-primary text-white rounded-xl font-bold disabled:opacity-50"
        >
          {saving ? 'Saving…' : diffs.length === 0 && !zeroUnseen ? 'Everything matches — done' : `Apply counts (${diffs.length + (zeroUnseen ? unseen.length : 0)} change${diffs.length + (zeroUnseen ? unseen.length : 0) === 1 ? '' : 's'})`}
        </button>

        <button
          onClick={onClose}
          className="w-full h-12 rounded-xl bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 font-bold"
        >
          Discard — change nothing
        </button>
      </div>
    </SlideUpPanel>
  )
}
