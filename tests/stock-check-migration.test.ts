import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'

const sql = readFileSync('supabase/migrations/20261228113000_atomic_stock_check.sql', 'utf8')
const categorySql = readFileSync('supabase/migrations/20261228130000_category_stock_checks.sql', 'utf8')
const a = '00000000-0000-4000-8000-000000000001'
const b = '00000000-0000-4000-8000-000000000002'
const check = '00000000-0000-4000-8000-000000000003'
const at = '2026-12-28T10:00:00Z'

let db: PGlite
const line = (id: string, counted: number, expected: number, version=at) => ({ item_id:id, counted, expected, version })
async function reconcile(lines: ReturnType<typeof line>[], full: boolean) {
  const response = await db.query<{ result: any }>('select public.reconcile_stock_check($1,$2::jsonb,$3) as result', [check, JSON.stringify(lines), full])
  return response.rows[0].result
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table public.stock_items (
      id uuid primary key, quantity int not null check(quantity>=0),
      updated_at timestamptz not null, on_order bool, order_needed bool, category text not null
    );
    create table public.stock_barcodes (barcode text primary key, item_id uuid references public.stock_items(id));
    create table public.stock_scans (
      id bigserial primary key, item_id uuid references public.stock_items(id),
      barcode text, delta integer not null, action text not null, created_at timestamptz not null default now()
    );
  `)
  await db.exec(sql)
  await db.exec(categorySql)
}, 30000)
beforeEach(async () => {
  await db.exec(`truncate public.stock_scans, public.stock_barcodes, public.stock_items;
    insert into public.stock_items values ('${a}',3,'${at}',true,true,'screen'), ('${b}',80,'${at}',false,false,'battery');
    insert into public.stock_barcodes values ('ABC','${a}');`)
})
afterAll(async () => { await db?.close() })

describe('atomic stocktake migration', () => {
  it('reconciles large differences, logs adjustments not in/out, and preserves ordering flags', async () => {
    const result = await reconcile([line(a, 5, 3), line(b, 0, 80)], true)
    expect(result).toMatchObject({ check_id: check, corrected: 2, full: true })
    expect((await db.query('select quantity,on_order,order_needed from stock_items order by id')).rows).toEqual([
      { quantity: 5, on_order: true, order_needed: true },
      { quantity: 0, on_order: false, order_needed: false },
    ])
    expect((await db.query('select delta,action from stock_scans order by id')).rows).toEqual([
      { delta: 2, action: 'adjust' }, { delta: -80, action: 'adjust' }, { delta: 0, action: 'check' },
    ])
    expect(await reconcile([line(a, 5, 3), line(b, 0, 80)], true)).toEqual(result)
    expect((await db.query('select id from stock_scans')).rows).toHaveLength(3)
  })
  it('refuses stale or incomplete full checks without changing any quantities or stamping success', async () => {
    expect(await reconcile([line(a, 2, 2), line(b, 0, 80)], true)).toMatchObject({ conflict: true, conflicts: [a] })
    expect(await reconcile([line(a, 2, 3)], true)).toMatchObject({ conflict: true, conflicts: [b] })
    expect((await db.query('select quantity from stock_items order by id')).rows).toEqual([{ quantity: 3 }, { quantity: 80 }])
    expect((await db.query('select id from stock_scans')).rows).toHaveLength(0)
  })
  it('records partial checks separately and leaves uncounted lines alone', async () => {
    expect(await reconcile([line(a, 3, 3)], false)).toMatchObject({ corrected: 0, full: false })
    expect((await db.query('select delta,action from stock_scans')).rows).toEqual([{ delta: 0, action: 'check_partial' }])
    expect((await db.query('select quantity from stock_items where id=$1', [b])).rows).toEqual([{ quantity: 80 }])
  })
  it('rejects duplicate input lines', async () => {
    await expect(reconcile([line(a, 2, 3), line(a, 2, 3)], false)).rejects.toThrow(/duplicate/i)
    expect((await db.query('select id from stock_scans')).rows).toHaveLength(0)
  })
  it('deduplicates ordinary scans, rejects a mismatched barcode, and keeps quantities nonnegative', async () => {
    const move = async (op: string, delta: number, barcode: string) =>
      (await db.query<{ result: any }>('select public.apply_stock_scan($1,$2,$3,$4) as result', [op, a, delta, barcode])).rows[0].result
    expect(await move('operation-1', 2, 'ABC')).toMatchObject({ quantity: 5 })
    expect(await move('operation-1', 2, 'ABC')).toMatchObject({ quantity: 5, duplicate: true })
    expect(await move('operation-2', 1, 'WRONG')).toHaveProperty('error')
    expect(await move('operation-3', -10, 'ABC')).toMatchObject({ quantity: 0 })
    expect((await db.query('select delta, action from stock_scans order by id')).rows).toEqual([{ delta: 2, action: 'in' }, { delta: -5, action: 'out' }])
  })
  it('does not expose the RPCs to ordinary authenticated or anonymous clients', async () => {
    const result = (await db.query<{ can_check: boolean, can_scan: boolean }>(`select
      has_function_privilege('authenticated','public.reconcile_stock_check(uuid,jsonb,boolean)','EXECUTE') can_check,
      has_function_privilege('anon','public.apply_stock_scan(text,uuid,integer,text)','EXECUTE') can_scan`)).rows[0]
    expect(result).toEqual({ can_check: false, can_scan: false })
  })
})

describe('category stocktake reconciliation',()=>{
  const reconcileCategory=async(lines:ReturnType<typeof line>[],full:boolean,category='screen')=>
    (await db.query<{result:any}>('select public.reconcile_stock_category($1,$2::jsonb,$3,$4) as result',[check,JSON.stringify(lines),full,category])).rows[0].result
  it('updates only screens, records their own completion marker, and safely retries',async()=>{
    const result=await reconcileCategory([line(a,8,3)],true)
    expect(result).toMatchObject({full:true,category:'screen',corrected:1})
    expect(await reconcileCategory([line(a,8,3)],true)).toEqual(result)
    expect((await db.query('select quantity from stock_items order by id')).rows).toEqual([{quantity:8},{quantity:80}])
    expect((await db.query("select check_category,action from stock_scans where operation_id like 'check:%'")).rows).toEqual([{check_category:'screen',action:'check_category'}])
  })
  it('rejects mixed scopes and missing lines without changing any inventory',async()=>{
    expect(await reconcileCategory([line(a,2,3),line(b,1,80)],true)).toMatchObject({conflict:true,conflicts:[b]})
    expect(await reconcileCategory([line(b,1,80)],true,'screen')).toMatchObject({conflict:true})
    expect((await db.query('select quantity from stock_items order by id')).rows).toEqual([{quantity:3},{quantity:80}])
  })
  it('restricts the new function to the service role',async()=>{
    expect((await db.query("select has_function_privilege('anon','public.reconcile_stock_category(uuid,jsonb,boolean,text)','EXECUTE') as allowed")).rows).toEqual([{allowed:false}])
  })
})
