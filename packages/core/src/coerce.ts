import type { ColumnInfo, Scalar } from './types.js';

const NUMERIC_TYPES = new Set([
  'BYTE', 'TINYINT', 'SHORT', 'SMALLINT', 'INT', 'INTEGER', 'LONG', 'BIGINT',
  'FLOAT', 'REAL', 'DOUBLE', 'DECIMAL', 'NUMERIC', 'DEC',
]);

/** Normalize a Databricks type name/text: "decimal(18,2)" → "DECIMAL". */
export function baseType(type: string | undefined): string {
  return (type ?? '').trim().toUpperCase().replace(/[(<].*$/, '').trim();
}

export function isNumericType(type: string | undefined): boolean {
  return NUMERIC_TYPES.has(baseType(type));
}

export function isTemporalType(type: string | undefined): boolean {
  const t = baseType(type);
  return t === 'DATE' || t.startsWith('TIMESTAMP');
}

function coerceValue(value: unknown, type: string): Scalar {
  if (value === null || value === undefined) return null;
  if (isNumericType(type)) {
    if (typeof value === 'number') return value;
    const n = Number(value);
    return typeof value === 'string' && value.trim() !== '' && Number.isFinite(n) ? n : String(value);
  }
  if (baseType(type) === 'BOOLEAN') {
    if (typeof value === 'boolean') return value;
    if (value === 'true') return true;
    if (value === 'false') return false;
    return String(value);
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  // ARRAY/MAP/STRUCT arrive as JSON strings in JSON_ARRAY format; anything else is stringified defensively.
  return JSON.stringify(value);
}

/**
 * Databricks' JSON_ARRAY result format returns every value as a string (or null).
 * Convert values to JS types according to the column manifest.
 */
export function coerceRows(columns: ColumnInfo[], rows: unknown[][]): Scalar[][] {
  return rows.map((row) => columns.map((col, i) => coerceValue(row[i], col.type)));
}
