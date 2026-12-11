import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  client: vi.fn(),
  inserted: [] as any[],
  jobUpdates: [] as any[],
}))

vi.mock('@/lib/resilience', () => ({ createServiceClient: mocks.client }))
vi.mock('@/lib/api-auth', () => ({
  requireStaffUser: async () => ({ response: null }),
}))

import { POST } from '@/app/api/jobs/[jobId]/record-payment/route'

describe('manual in-shop payment recording', () => {
  let job: any
  let rows: any[]

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.inserted.length = 0
    mocks.jobUpdates.length = 0
    rows = []
    job = {
      id: 'test-job',
      job_ref: 'TEST-1',
      status: 'READY_TO_COLLECT',
      price_total: 100,
      deposit_required: false,
      deposit_received: false,
      payment_received: false,
      customer_name: 'Test Customer',
    }
    mocks.client.mockReturnValue({
      from: (table: string) => {
        const query: any = {
          select: () => query,
          eq: () => query,
          or: () => query,
          update: (row: any) => {
            if (table === 'jobs') mocks.jobUpdates.push(row)
            return query
          },
          insert: (row: any) => {
            if (table === 'payments') mocks.inserted.push(row)
            return Promise.resolve({ error: null })
          },
          single: async () => ({
            data: table === 'jobs' ? job : null,
            error: null,
          }),
          maybeSingle: async () => ({ data: null, error: null }),
          then: (resolve: any) =>
            Promise.resolve({
              data: table === 'payments' ? rows : [],
              error: null,
            }).then(resolve),
        }
        return query
      },
    })
  })

  const record = (amount: unknown) =>
    POST(
      new NextRequest(
        'https://example.test/api/jobs/test-job/record-payment',
        { method: 'POST', body: JSON.stringify({ amount }) }
      ),
      { params: { jobId: 'test-job' } }
    )

  it('records a part payment against the balance', async () => {
    const res = await record(40)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      paid_pence: 4000,
      balance_pence: 6000,
      fully_paid: false,
    })
    expect(mocks.inserted[0]).toMatchObject({
      kind: 'job_payment',
      job_id: 'test-job',
      amount_pence: 4000,
      status: 'paid',
    })
    expect(mocks.inserted[0].stripe_session_id).toMatch(/^manual_/)
    expect(mocks.jobUpdates).toHaveLength(0)
  })

  it('marks the job paid in full when the part payment covers the balance', async () => {
    rows = [{ kind: 'job_payment', amount_pence: 4000 }]
    const res = await record(60)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ fully_paid: true, balance_pence: 0 })
    expect(mocks.jobUpdates[0]).toMatchObject({ payment_received: true })
  })

  it('rejects more than the remaining balance', async () => {
    rows = [{ kind: 'job_payment', amount_pence: 3000 }]
    const res = await record(80)
    expect(res.status).toBe(409)
    expect(mocks.inserted).toHaveLength(0)
  })

  it('rejects payment when already paid or no price set', async () => {
    job.payment_received = true
    expect((await record(10)).status).toBe(409)
    job.payment_received = false
    job.price_total = 0
    expect((await record(10)).status).toBe(409)
    expect(mocks.inserted).toHaveLength(0)
  })

  it('rejects invalid amounts', async () => {
    for (const amount of [0, -5, 'abc', null]) {
      expect((await record(amount)).status).toBe(400)
    }
    expect(mocks.inserted).toHaveLength(0)
  })
})
