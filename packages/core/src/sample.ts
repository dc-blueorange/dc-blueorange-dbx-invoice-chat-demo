/**
 * Deterministic, fictional sample data used by the proxy's mock mode (and tests).
 * Column names and types mirror the default Databricks sources in dbx_demos.invoices
 * (invoices = v_invoice_detail, invoice_lines, customers, payments, ar_aging = v_ar_aging,
 * monthly_sales = v_monthly_sales), so one page works in mock and live mode. Tables are keyed
 * by logical source name. Only the columns the components and demos use are included.
 */
import type { ColumnInfo, Scalar } from './types.js';

export interface SampleTable {
  columns: ColumnInfo[];
  rows: Scalar[][];
}

export const SAMPLE_AS_OF = '2026-12-15';

/** Status values used by the real invoices table. */
export const SAMPLE_STATUSES = ['Paid', 'Open', 'Partially Paid', 'Overdue', 'Written Off'] as const;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY = 86_400_000;
const toDays = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY;
const toIso = (days: number) => new Date(days * DAY).toISOString().slice(0, 10);
const round2 = (n: number) => Math.round(n * 100) / 100;
const pad = (n: number, w: number) => String(n).padStart(w, '0');
const TAX_RATE = 15;

const CUSTOMERS: [string, string, number, number][] = [
  ['Acme Industrial', 'West', 30, 250_000],
  ['Blue Ridge Foods', 'South', 45, 120_000],
  ['Cedar Point Logistics', 'Midwest', 30, 180_000],
  ['Delta Marine Supply', 'South', 60, 90_000],
  ['Evergreen Health', 'West', 30, 300_000],
  ['Foxglove Retail', 'Northeast', 45, 75_000],
  ['Granite Peak Builders', 'West', 60, 220_000],
  ['Harbor Light Media', 'Northeast', 30, 60_000],
  ['Ironwood Manufacturing', 'Midwest', 45, 400_000],
  ['Juniper Labs', 'West', 30, 150_000],
  ['Keystone Energy', 'Northeast', 60, 350_000],
  ['Lakeside Dental Group', 'Midwest', 30, 50_000],
  ['Meridian Freight', 'South', 45, 200_000],
  ['Northstar Outfitters', 'Northeast', 30, 110_000],
];

const PRODUCTS: [string, string, number][] = [
  ['SVC-ANL', 'Analytics platform subscription (monthly)', 4_800],
  ['SVC-ETL', 'Managed data pipelines (monthly)', 3_200],
  ['SVC-ML', 'ML model hosting (monthly)', 2_750],
  ['PRO-ARCH', 'Solution architecture (hours)', 225],
  ['PRO-ENG', 'Data engineering (hours)', 185],
  ['PRO-TRN', 'Team training workshop', 6_500],
  ['HW-EDGE', 'Edge gateway appliance', 1_450],
  ['LIC-BI', 'BI seat license (annual)', 960],
];

function buildSample(): Record<string, SampleTable> {
  const rand = mulberry32(20261215);
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)] as T;
  const asOf = toDays(SAMPLE_AS_OF);
  const start = toDays('2025-01-06');

  // Customers 1..N; the last two are stores whose invoices are paid by customer 1 (bill-to head office).
  const customers = CUSTOMERS.map(([name, region, terms, limit], i) => {
    const id = i + 1;
    const billTo = i >= CUSTOMERS.length - 2 ? 1 : id;
    return { id, name, region, terms, limit, billTo };
  });
  const byId = new Map(customers.map((c) => [c.id, c]));

  const invoices: Scalar[][] = [];
  const lines: Scalar[][] = [];
  const payments: Scalar[][] = [];
  const monthly = new Map<string, { n: number; excl: number; incl: number; profit: number }>();
  const open = new Map<number, { amounts: number[]; overdue: number; oldest: number }>(); // bill-to → aging

  const N = 140;
  for (let i = 0; i < N; i++) {
    const c = customers[Math.floor(rand() * customers.length)]!;
    const billTo = byId.get(c.billTo)!;
    const invoiceId = i + 1;
    const invDay = Math.floor(start + ((asOf - 5 - start) * (i + rand() * 0.9)) / N);
    const dueDay = invDay + billTo.terms;

    const lineCount = 1 + Math.floor(rand() * 4);
    let subtotal = 0;
    let tax = 0;
    for (let ln = 0; ln < lineCount; ln++) {
      const productIdx = Math.floor(rand() * PRODUCTS.length);
      const [, desc, price] = PRODUCTS[productIdx]!;
      const qty = price < 300 ? 8 + Math.floor(rand() * 80) : 1 + Math.floor(rand() * 4);
      const unit = round2(price * (0.9 + rand() * 0.2));
      const amount = round2(unit * qty);
      const lineTax = round2((amount * TAX_RATE) / 100);
      subtotal = round2(subtotal + amount);
      tax = round2(tax + lineTax);
      lines.push([lines.length + 1, invoiceId, productIdx + 1, desc, qty, unit, TAX_RATE, amount, lineTax, round2(amount + lineTax)]);
    }
    const total = round2(subtotal + tax);

    const age = asOf - dueDay; // > 0 means past due
    const r = rand();
    let paid: number;
    if (age > 60) paid = r < 0.86 ? total : r < 0.93 ? round2(total * 0.5) : 0;
    else if (age > 0) paid = r < 0.55 ? total : r < 0.7 ? round2(total * 0.4) : 0;
    else paid = r < 0.3 ? total : r < 0.6 ? round2(total * 0.3) : 0;
    const writtenOff = age > 150 && paid === 0 ? total : 0;
    const balance = round2(total - paid - writtenOff);
    const status =
      writtenOff > 0 ? 'Written Off' : balance === 0 ? 'Paid' : age > 0 ? 'Overdue' : paid > 0 ? 'Partially Paid' : 'Open';
    const daysPastDue = balance > 0 && age > 0 ? age : 0;
    const bucket = balance === 0 ? null : age <= 0 ? 'Current' : age <= 30 ? '1-30' : age <= 60 ? '31-60' : age <= 90 ? '61-90' : '90+';
    const payDay = paid > 0 ? Math.min(asOf - 1, invDay + Math.floor(billTo.terms * (0.5 + rand() * 1.1))) : null;

    invoices.push([
      invoiceId, `INV-${pad(invoiceId, 6)}`, c.id, billTo.id, toIso(invDay), toIso(dueDay), billTo.terms, lineCount,
      subtotal, tax, total, round2(total), paid, writtenOff, balance, status, bucket, daysPastDue,
      balance === 0 && payDay !== null ? toIso(payDay) : null, c.name, billTo.name,
    ]);

    if (payDay !== null) {
      const id = payments.length + 1;
      payments.push([id, `PMT-${pad(id, 6)}`, invoiceId, c.id, billTo.id, toIso(payDay), paid, pick(['EFT', 'Check', 'Credit Card', 'Wire'])]);
    }

    const month = toIso(invDay).slice(0, 7);
    const m = monthly.get(month) ?? { n: 0, excl: 0, incl: 0, profit: 0 };
    m.n++;
    m.excl = round2(m.excl + subtotal);
    m.incl = round2(m.incl + total);
    m.profit = round2(m.profit + subtotal * (0.25 + rand() * 0.1));
    monthly.set(month, m);

    if (balance > 0) {
      const a = open.get(billTo.id) ?? { amounts: [0, 0, 0, 0, 0], overdue: 0, oldest: 0 };
      const b = age <= 0 ? 0 : age <= 30 ? 1 : age <= 60 ? 2 : age <= 90 ? 3 : 4;
      a.amounts[b] = round2(a.amounts[b]! + balance);
      if (age > 0) {
        a.overdue++;
        a.oldest = Math.max(a.oldest, age);
      }
      open.set(billTo.id, a);
    }
  }

  const aging: Scalar[][] = [...open.entries()]
    .sort(([a], [b]) => a - b)
    .map(([id, a]) => {
      const c = byId.get(id)!;
      const totalOpen = round2(a.amounts.reduce((s, v) => s + v, 0));
      return [id, c.name, c.terms, c.limit, totalOpen, ...a.amounts, a.overdue, a.oldest];
    });

  const monthlyRows: Scalar[][] = [...monthly.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, m]) => [`${month}-01T00:00:00.000Z`, m.n, m.excl, m.incl, 0, m.profit]);

  const L = (name: string) => ({ name, type: 'LONG' });
  const D = (name: string) => ({ name, type: 'DECIMAL' });
  const S = (name: string) => ({ name, type: 'STRING' });
  const DT = (name: string) => ({ name, type: 'DATE' });
  return {
    customers: {
      columns: [L('customer_id'), S('customer_name'), L('bill_to_customer_id'), S('sales_territory'), L('payment_terms_days'), D('credit_limit')],
      rows: customers.map((c) => [c.id, c.name, c.billTo, c.region, c.terms, c.limit]),
    },
    invoices: {
      columns: [
        L('invoice_id'), S('invoice_number'), L('customer_id'), L('bill_to_customer_id'), DT('invoice_date'), DT('due_date'),
        L('payment_terms_days'), L('line_count'), D('subtotal'), D('tax_amount'), D('total_amount'), D('net_amount'),
        D('amount_paid'), D('written_off_amount'), D('balance_due'), S('status'), S('aging_bucket'), L('days_past_due'),
        DT('paid_date'), S('customer_name'), S('bill_to_customer_name'),
      ],
      rows: invoices,
    },
    invoice_lines: {
      columns: [
        L('invoice_line_id'), L('invoice_id'), L('product_id'), S('description'), L('quantity'), D('unit_price'),
        D('tax_rate_pct'), D('line_amount'), D('tax_amount'), D('line_total'),
      ],
      rows: lines,
    },
    payments: {
      columns: [L('payment_id'), S('payment_reference'), L('invoice_id'), L('customer_id'), L('bill_to_customer_id'), DT('payment_date'), D('amount'), S('payment_method')],
      rows: payments,
    },
    ar_aging: {
      columns: [
        L('bill_to_customer_id'), S('bill_to_customer_name'), L('payment_terms_days'), D('credit_limit'), D('total_open'),
        D('current_amt'), D('past_due_1_30'), D('past_due_31_60'), D('past_due_61_90'), D('past_due_90_plus'),
        L('overdue_invoice_count'), L('oldest_days_past_due'),
      ],
      rows: aging,
    },
    monthly_sales: {
      columns: [{ name: 'month', type: 'TIMESTAMP' }, L('invoices'), D('sales_excl_tax'), D('sales_incl_tax'), D('credits'), D('gross_profit')],
      rows: monthlyRows,
    },
  };
}

let cached: Record<string, SampleTable> | undefined;

/** Sample tables keyed by the default logical source names. */
export function sampleTables(): Record<string, SampleTable> {
  cached ??= buildSample();
  return cached;
}
