import type { Scalar } from './types.js';

export type ValueFormat = 'auto' | 'number' | 'integer' | 'currency' | 'percent' | 'date' | 'text';

export const FORMATS: readonly ValueFormat[] = ['auto', 'number', 'integer', 'currency', 'percent', 'date', 'text'];

export interface FormatOptions {
  locale?: string;
  currency?: string;
}

export const EMPTY_VALUE = '—';

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isFormat(value: unknown): value is ValueFormat {
  return typeof value === 'string' && (FORMATS as readonly string[]).includes(value);
}

/** Parse "YYYY-MM-DD" as a local date (no UTC shift) or any ISO timestamp. */
export function parseDate(value: Scalar): Date | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'string') {
    const m = DATE_ONLY.exec(value);
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toNumber(value: Scalar): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Format a cell value for display. `percent` expects a fraction (0.25 → "25%").
 * Null/undefined render as an em dash.
 */
export function formatValue(value: Scalar | undefined, format: ValueFormat = 'auto', opts: FormatOptions = {}): string {
  if (value === null || value === undefined || value === '') return EMPTY_VALUE;
  const { locale, currency = 'USD' } = opts;
  switch (format) {
    case 'text':
      return String(value);
    case 'number':
    case 'integer':
    case 'currency':
    case 'percent': {
      const n = toNumber(value);
      if (n === null) return String(value);
      if (format === 'integer') return n.toLocaleString(locale, { maximumFractionDigits: 0 });
      if (format === 'currency') return n.toLocaleString(locale, { style: 'currency', currency });
      if (format === 'percent') return n.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 });
      return n.toLocaleString(locale, { maximumFractionDigits: 2 });
    }
    case 'date': {
      const d = parseDate(value);
      return d ? d.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' }) : String(value);
    }
    default:
      if (typeof value === 'boolean') return value ? 'Yes' : 'No';
      if (typeof value === 'number') return value.toLocaleString(locale, { maximumFractionDigits: 2 });
      return String(value);
  }
}

/** Short axis label: 1234567 → "1.2M". */
export function formatCompact(value: number, opts: FormatOptions & { currency?: string; asCurrency?: boolean } = {}): string {
  return value.toLocaleString(opts.locale, {
    notation: 'compact',
    maximumFractionDigits: 1,
    ...(opts.asCurrency ? { style: 'currency', currency: opts.currency ?? 'USD' } : {}),
  });
}

/** Turn a column name into a header label: "due_date" → "Due date". */
export function humanize(column: string): string {
  const s = column.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}
