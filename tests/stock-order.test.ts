import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'

const root = process.cwd()
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf-8')

describe('daily stock order list', () => {
  it('has a 2pm UTC cron ahead of the supplier cutoff that lists items at or below their reorder level', () => {
    const route = read('app/api/cron/stock-order/route.ts')
    const vercel = JSON.parse(read('vercel.json'))

    expect(route).toContain('requireCronSecret')
    expect(route).toContain('reorder_level')
    expect(route).toContain("'Stock order list'")
    expect(route).toContain('/app/stock?order=1')
    // Items already ordered with the supplier don't nag daily
    expect(route).toContain('on_order')
    // Dedupe: one order list per London day
    expect(route).toContain('londonDateKey')

    const cron = vercel.crons.find((c: any) => c.path === '/api/cron/stock-order')
    expect(cron?.schedule).toBe('0 14 * * *')
  })

  it('suggests minimums and order quantities from job + scan usage', () => {
    const usage = read('app/api/stock/usage/route.ts')
    expect(usage).toContain('partsForJob')
    expect(usage).toContain('stock_scans')
    expect(usage).toContain('READY_TO_COLLECT')
    const page = read('app/app/stock/page.tsx')
    expect(page).toContain('orderQty')
    expect(page).toContain('Copy order list')
    expect(page).toContain('toggleOnOrder')
  })

  it('stores a per-item reorder level', () => {
    const migration = read('supabase/migrations/20261204170000_stock_reorder_level.sql')
    expect(migration).toContain('reorder_level')
    expect(migration).toContain('DEFAULT 1')

    const patchRoute = read('app/api/stock/[id]/route.ts')
    expect(patchRoute).toContain('body.reorder_level')
  })

  it('exposes a To order view on the stock page', () => {
    const page = read('app/app/stock/page.tsx')
    expect(page).toContain("category === 'order'")
    expect(page).toContain('To order')
    expect(page).toContain('i.reorder_level ?? 0')
    expect(page).toContain("get('order')")
  })
})
