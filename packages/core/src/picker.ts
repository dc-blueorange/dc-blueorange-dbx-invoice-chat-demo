import type { WidgetSnapshot } from './chat.js';
import { CHAT_FETCH_CHUNK, type QueryFn } from './chatdata.js';
import type { Filter, Scalar } from './types.js';

/** Name of the per-option row count the grouped query returns (unused, but required by groupBy). */
const PICKER_COUNT_ALIAS = 'dbx_picker_rows';

/** A picker loads at most this many options. */
export const PICKER_MAX_OPTIONS = 5_000;

export interface PickerConfig {
  source: string;
  /** Column whose value is selected (e.g. customer_id). */
  valueColumn: string;
  /** Column shown to the user (e.g. customer_name). Defaults to valueColumn. */
  labelColumn?: string;
  filters?: Filter[];
}

export interface PickerOption {
  value: Scalar;
  /** Label as shown; duplicates get the value appended so every option is distinguishable. */
  label: string;
}

/** Every option (up to PICKER_MAX_OPTIONS), sorted by label, fetched in chunks under the server row cap. */
export async function loadPickerOptions(query: QueryFn, cfg: PickerConfig, signal?: AbortSignal): Promise<{ options: PickerOption[]; truncated: boolean }> {
  const label = cfg.labelColumn ?? cfg.valueColumn;
  const select = [...new Set([cfg.valueColumn, label])];
  const rows: Scalar[][] = [];
  let done = false;
  // `<=` so the loop fetches one row past the cap, which tells whether options were left out.
  while (!done && rows.length <= PICKER_MAX_OPTIONS) {
    const limit = Math.min(CHAT_FETCH_CHUNK, PICKER_MAX_OPTIONS + 1 - rows.length);
    const res = await query(
      {
        // Grouped, so a source with repeated values (e.g. customers on invoices) lists each once.
        source: cfg.source,
        select,
        groupBy: select,
        aggregates: [{ fn: 'count', as: PICKER_COUNT_ALIAS }],
        ...(cfg.filters?.length ? { filters: cfg.filters } : {}),
        orderBy: [{ column: label, dir: 'asc' }, ...(label !== cfg.valueColumn ? [{ column: cfg.valueColumn, dir: 'asc' as const }] : [])],
        limit,
        offset: rows.length,
      },
      { signal },
    );
    signal?.throwIfAborted();
    const vi = res.columns.findIndex((c) => c.name === cfg.valueColumn);
    const li = res.columns.findIndex((c) => c.name === label);
    rows.push(...res.rows.map((r) => [r[vi] ?? null, r[li] ?? null]));
    if (res.rows.length === 0 || (res.rows.length < limit && !res.truncated)) done = true;
  }
  const truncated = rows.length > PICKER_MAX_OPTIONS;
  // One option per value, even if a value appears with two labels.
  const seen = new Set<string>();
  const kept = rows.slice(0, PICKER_MAX_OPTIONS).filter(([v]) => {
    if (v === null || seen.has(String(v))) return false;
    seen.add(String(v));
    return true;
  });
  const counts = new Map<string, number>();
  for (const [, l] of kept) counts.set(String(l ?? ''), (counts.get(String(l ?? '')) ?? 0) + 1);
  const options = kept.map(([value, l]) => {
    const text = l === null || l === '' ? String(value) : String(l);
    return { value: value as Scalar, label: (counts.get(String(l ?? '')) ?? 0) > 1 ? `${text} (${String(value)})` : text };
  });
  return { options, truncated };
}

/** Options whose label contains every word of `search` (case-insensitive). */
export function filterOptions(options: PickerOption[], search: string): PickerOption[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return options;
  return options.filter((o) => {
    const label = o.label.toLowerCase();
    return words.every((w) => label.includes(w));
  });
}

/**
 * The option for the selected `value` ("" = none), once options are loaded. A value not among them
 * (beyond the option cap, or not in the source) is still the selection: the page is filtered by it,
 * so it is listed as its own option rather than shown, and told to the chat, as "nothing selected".
 */
export function pickerSelection(options: PickerOption[], value: string): PickerOption | null {
  if (!value || !options.length) return null;
  return options.find((o) => String(o.value) === value) ?? { value, label: `${value} (not in the list)` };
}

/** What a picker tells the chat: which value is selected (the page's other widgets are filtered by it). */
export function pickerSnapshot(opts: { title?: string; selected: PickerOption | null }): WidgetSnapshot {
  return {
    widget: 'dbx-picker',
    ...(opts.title ? { title: opts.title } : {}),
    summary: opts.selected ? `Selected: ${opts.selected.label}.` : 'Nothing selected.',
    columns: [],
    rows: [],
  };
}
