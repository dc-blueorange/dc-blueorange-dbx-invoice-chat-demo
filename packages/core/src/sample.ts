/**
 * Deterministic, fictional sample data used by the proxy's mock mode (and tests).
 * Shapes mirror the default logical sources: invoices, invoice_lines, customers, payments, ar_aging.
 */
import type { ColumnInfo, Scalar } from './types.js';

export interface SampleTable {
  columns: ColumnInfo[];
  rows: Scalar[][];
}

export const SAMPLE_AS_OF = '2026-12-15';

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

  const customers: Scalar[][] = CUSTOMERS.map(([name, region, terms, limit], i) => [
    `C${String(i + 1).padStart(3, '0')}`,
    name,
    region,
    terms,
    limit,
  ]);

  const invoices: Scalar[][] = [];
  const lines: Scalar[][] = [];
  const payments: Scalar[][] = [];
  const balances = new Map<string, number[]>(); // customer → [current, 1-30, 31-60, 61-90, 91+]

  const N = 140;
  for (let i = 0; i < N; i++) {
    const c = customers[Math.floor(rand() * customers.length)] as Scalar[];
    const [customerId, customerName, , terms] = c as [string, string, string, number];
    // Spread invoice dates across the period, newest invoices a few days before as-of.
    const invDay = Math.floor(start + ((asOf - 5 - start) * (i + rand() * 0.9)) / N);
    const dueDay = invDay + terms;
    const id = `INV-${10001 + i}`;

    const lineCount = 1 + Math.floor(rand() * 4);
    let total = 0;
    for (let ln = 1; ln <= lineCount; ln++) {
      const [sku, desc, price] = pick(PRODUCTS);
      const qty = price < 300 ? 8 + Math.floor(rand() * 80) : 1 + Math.floor(rand() * 4);
      const unit = round2(price * (0.9 + rand() * 0.2));
      const amount = round2(unit * qty);
      total = round2(total + amount);
      lines.push([id, ln, sku, desc, qty, unit, amount]);
    }

    const age = asOf - dueDay; // >0 means past due
    const r = rand();
    let paid: number;
    if (age > 60) paid = r < 0.88 ? total : r < 0.95 ? round2(total * 0.5) : 0;
    else if (age > 0) paid = r < 0.55 ? total : r < 0.7 ? round2(total * 0.4) : 0;
    else paid = r < 0.35 ? total : 0;

    const balance = round2(total - paid);
    const status = balance === 0 ? 'PAID' : age > 0 ? 'PAST_DUE' : paid > 0 ? 'PARTIAL' : 'OPEN';
    invoices.push([id, `${2025 + (invDay >= toDays('2026-01-01') ? 1 : 0)}-${String(10001 + i).slice(1)}`, customerId, customerName, toIso(invDay), toIso(invDay).slice(0, 7), toIso(dueDay), total, round2(paid), balance, status, 'USD']);

    if (paid > 0) {
      const payDay = Math.min(asOf - 1, invDay + Math.floor(terms * (0.5 + rand() * 1.1)));
      payments.push([`PMT-${50001 + payments.length}`, id, customerName, toIso(payDay), paid, pick(['ACH', 'Wire', 'Card', 'Check'])]);
    }
    if (balance > 0) {
      const b = balances.get(customerName) ?? [0, 0, 0, 0, 0];
      const bucket = age <= 0 ? 0 : age <= 30 ? 1 : age <= 60 ? 2 : age <= 90 ? 3 : 4;
      b[bucket] = round2((b[bucket] ?? 0) + balance);
      balances.set(customerName, b);
    }
  }

  const BUCKETS = ['Current', '1-30', '31-60', '61-90', '91+'];
  const aging: Scalar[][] = [];
  for (const [name, b] of [...balances.entries()].sort(([a], [z]) => a.localeCompare(z))) {
    b.forEach((amount, i) => {
      if (amount > 0) aging.push([name, BUCKETS[i] as string, i, amount]);
    });
  }

  const D = (name: string) => ({ name, type: 'DECIMAL' });
  const S = (name: string) => ({ name, type: 'STRING' });
  return {
    customers: {
      columns: [S('customer_id'), S('customer_name'), S('region'), { name: 'payment_terms_days', type: 'INT' }, D('credit_limit')],
      rows: customers,
    },
    invoices: {
      columns: [
        S('invoice_id'), S('invoice_number'), S('customer_id'), S('customer_name'),
        { name: 'invoice_date', type: 'DATE' }, S('invoice_month'), { name: 'due_date', type: 'DATE' },
        D('total_amount'), D('amount_paid'), D('balance_due'), S('status'), S('currency'),
      ],
      rows: invoices,
    },
    invoice_lines: {
      columns: [S('invoice_id'), { name: 'line_number', type: 'INT' }, S('sku'), S('description'), { name: 'quantity', type: 'INT' }, D('unit_price'), D('line_amount')],
      rows: lines,
    },
    payments: {
      columns: [S('payment_id'), S('invoice_id'), S('customer_name'), { name: 'payment_date', type: 'DATE' }, D('amount'), S('method')],
      rows: payments,
    },
    ar_aging: {
      columns: [S('customer_name'), S('aging_bucket'), { name: 'bucket_order', type: 'INT' }, D('balance_due')],
      rows: aging,
    },
  };
}

let cached: Record<string, SampleTable> | undefined;

/** Sample tables keyed by the default logical source names. */
export function sampleTables(): Record<string, SampleTable> {
  cached ??= buildSample();
  return cached;
}
