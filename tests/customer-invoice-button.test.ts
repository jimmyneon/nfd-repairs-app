import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, it, expect, vi } from 'vitest'
import CustomerInvoice from '@/components/CustomerInvoice'
let root: TestRenderer.ReactTestRenderer
let clicked: any
const blobUrl = 'blob:invoice-test'
afterEach(() => {
  if (root) act(() => root.unmount())
  vi.unstubAllGlobals()
})
describe('simple customer invoice download', () => {
  it('shows only a download button and retains PDF delivery', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          invoice: {
            number: 'INV-PRIVATE-NUMBER',
            paid_pence: 12000,
            payload: { items: [{ quantity: 1, unit_pence: 12000 }] },
            status: 'issued',
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        headers: new Headers({ 'Content-Type': 'application/pdf' }),
        blob: async () => new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
      })
    vi.stubGlobal('fetch', fetcher)
    vi.stubGlobal('document', {
      createElement: () =>
        (clicked = { click: vi.fn(), download: '', href: '' }),
    })
    vi.stubGlobal('URL', {
      createObjectURL: () => blobUrl,
      revokeObjectURL: vi.fn(),
    })
    await act(async () => {
      root = TestRenderer.create(
        React.createElement(CustomerInvoice, { token: 'long-token' }),
      )
    })
    const html = JSON.stringify(root.toJSON())
    expect(html).toContain('Download invoice')
    expect(html).not.toMatch(/INV-PRIVATE-NUMBER|120|Paid in full|due/)
    await act(async () => root.root.findByType('button').props.onClick())
    expect(fetcher.mock.calls[1][0]).toBe(
      '/api/tracking/long-token/invoice?format=pdf',
    )
    expect(clicked.click).toHaveBeenCalledOnce()
    expect(clicked.href).toBe(blobUrl)
  })
  it('does not add an empty invoice row when there is no invoice', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue({ ok: true, json: async () => ({ invoice: null }) }),
    )
    await act(async () => {
      root = TestRenderer.create(
        React.createElement(CustomerInvoice, { token: 'long-token' }),
      )
    })
    expect(root.toJSON()).toBeNull()
  })
})
