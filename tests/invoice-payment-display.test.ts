import { describe, expect, it, vi } from 'vitest'
import { PDFDocument, PDFPage } from 'pdf-lib'
import { emptyInvoice, Invoice, invoicePaymentSummary, money } from '@/lib/invoices'
import { invoiceHtml } from '@/lib/invoice-template'
import { invoicePdf } from '@/lib/invoice-pdf'
import { repairInvoiceEmail } from '@/lib/invoice-email'

const mocks = vi.hoisted(() => ({ jobInvoice: vi.fn() }))
vi.mock('@/lib/invoice-service', () => ({
  jobInvoice: mocks.jobInvoice,
  invoiceUrl: () => 'https://example.com/invoice.pdf',
}))

function invoice(paid: number, total = 12345, status: Invoice['status'] = 'issued'): Invoice {
  return {
    id: 'sample',
    number: 'NFDR-000001',
    status,
    payload: {
      ...emptyInvoice(),
      customer_name: 'Sample Customer',
      title: 'Repair invoice',
      issue_date: '2026-12-31',
      due_date: '2026-12-31',
      items: [{ description: 'Repair', quantity: 1, unit_pence: total }],
      payment_instructions: 'Please pay in the shop.',
    },
    job_id: 'job',
    series_id: null,
    occurrence_date: null,
    paid_pence: paid,
    sent_at: null,
    email_error: null,
    created_at: '',
  }
}

const cases = [
  { name: 'paid', paid: 12345, total: 12345, balance: 0, status: 'Paid in full', overpayment: 0 },
  { name: 'partially paid', paid: 2000, total: 12345, balance: 10345, status: 'Partially paid', overpayment: 0 },
  { name: 'unpaid', paid: 0, total: 12345, balance: 12345, status: 'Unpaid', overpayment: 0 },
  { name: 'overpaid', paid: 12500, total: 12345, balance: 0, status: 'Paid in full', overpayment: 155 },
  { name: 'zero cost', paid: 0, total: 0, balance: 0, status: 'No payment due', overpayment: 0 },
  { name: 'voided', paid: 2000, total: 12345, balance: 0, status: 'No payment due', overpayment: 0 },
]

describe('Invoice payment display', () => {
  it('always formats GBP to two decimal places', () => {
    expect([0, 1, 5000, 12345, 123456].map(money)).toEqual([
      '£0.00', '£0.01', '£50.00', '£123.45', '£1,234.56',
    ])
  })

  it.each(cases)('shows correct amounts and independent status in HTML and PDF: $name', async ({
    name, paid, total, balance, status, overpayment,
  }) => {
    const i = invoice(paid, total, name === 'voided' ? 'void' : 'issued')
    expect(invoicePaymentSummary(i)).toEqual({ total, paid, balance, status, overpayment })

    const html = invoiceHtml(i)
    expect(html.match(/class="mail-accent mail-amount"[^>]*>([^<]+)<\/p>/)?.[1]).toBe(money(total))
    expect(html).toContain('>Invoice total</p>')
    expect(html).toContain(`>${status}</p>`)
    const rows = [...html.matchAll(/<tr><td[^>]*>(Invoice total|Payments received|Outstanding balance|Overpayment)<\/td><td[^>]*>([^<]+)<\/td><\/tr>/g)]
      .map((match) => [match[1], match[2]])
    const expected = [
      ['Invoice total', money(total)],
      ['Payments received', money(paid)],
      ['Outstanding balance', money(balance)],
      ...(overpayment ? [['Overpayment', money(overpayment)]] : []),
    ]
    expect(rows).toEqual(expected)
    expect(html.includes('Payment instructions')).toBe(balance > 0)
    expect(html.includes('Please pay in the shop.')).toBe(balance > 0)

    // Capture actual drawing operations by the real PDF generator; status must
    // be on its own line, never paired with a zero balance or other amount.
    const draw = vi.spyOn(PDFPage.prototype, 'drawText')
    try {
      const bytes = await invoicePdf(i)
      expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1)
      for (const [label, amount] of expected) {
        const index = draw.mock.calls.findIndex(([text]) => text === label)
        expect(index).toBeGreaterThanOrEqual(0)
        expect(draw.mock.calls[index + 1]?.[0]).toBe(amount)
        expect(draw.mock.calls[index + 1]?.[1]?.y).toBe(draw.mock.calls[index][1]?.y)
      }
      const statusCall = draw.mock.calls.find(([text]) => text === status)
      expect(statusCall).toBeDefined()
      expect(draw.mock.calls.filter(([, options]) => options?.y === statusCall?.[1]?.y)).toHaveLength(1)
      expect(draw.mock.calls.some(([text]) => text === 'Payment instructions')).toBe(balance > 0)
    } finally {
      draw.mockRestore()
    }
  })

  it.each(cases.filter(({ name }) => name !== 'voided'))(
    'shows correct amounts in repair email and attaches a valid PDF: $name',
    async ({ paid, total, balance, status, overpayment }) => {
      mocks.jobInvoice.mockResolvedValue(invoice(paid, total))
      const result = await repairInvoiceEmail(null as any, { id: 'job', status: 'COLLECTED' }, {
        html: '<body>Repair complete</body>',
        text: 'Repair complete',
      })
      expect(result.template.html).toContain(
        `Invoice total: ${money(total)}<br>Payments received: ${money(paid)}<br>Outstanding balance: ${money(balance)}<br><strong>${status}</strong>`,
      )
      expect(result.template.text).toContain(
        `Payments received: ${money(paid)}. Outstanding balance: ${money(balance)}. Status: ${status}.`,
      )
      if (overpayment) {
        expect(result.template.html).toContain(`Overpayment: ${money(overpayment)}`)
        expect(result.template.text).toContain(`Overpayment: ${money(overpayment)}`)
      }
      expect(result.attachments).toHaveLength(1)
      expect((await PDFDocument.load(result.attachments[0].content)).getPageCount()).toBe(1)
    },
  )
})
