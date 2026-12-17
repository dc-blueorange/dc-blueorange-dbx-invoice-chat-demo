import { CHAT_LIMITS, conversationBytes, describeFilter, limitSnapshots, type Cell, type ChatTurn, type WidgetSnapshot } from './chat.js';
import type { ColumnInfo, Filter, OrderBy, QueryResult, QuerySpec, Scalar } from './types.js';
import { DEFAULT_PAGE_SIZE, tableSpec, type TableConfig } from './viewmodel.js';

/**
 * Data the chat sends beyond the visible page.
 *
 * A paged table shows one page, but answers should not be limited to it: when a question is asked,
 * each paged table supplies its first `pages` pages (same filters and sort as on screen), fetched
 * through the normal query route in chunks and cached, so follow-up questions don't re-query.
 * The /chat route itself still never runs a query.
 */

/** Pages each paged table sends to the chat at first, and how many more each "fetch more" adds. */
export const CHAT_PAGES = 20;
/** Rows per query when fetching chat data (kept under the server's default 1,000-row cap). */
export const CHAT_FETCH_CHUNK = 500;

/** How much of a table's data the chat was given. */
export interface ChatCoverage {
  /** Widget title (or kind) as shown in the chat's note. */
  title: string;
  /** Rows provided to the chat (after any trimming to the request budget). */
  included: number;
  /** Rows that exist with the table's filters, when known. */
  total: number | null;
  /** True when every row was provided. */
  complete: boolean;
  /** True when rows were dropped to fit the request budget (fetching more would not help). */
  trimmed?: boolean;
}

/** What one widget contributes to a chat question. */
export interface ChatData {
  snapshot: WidgetSnapshot;
  /** Set by paged tables. */
  coverage?: ChatCoverage;
}

export type QueryFn = (spec: QuerySpec, opts?: { signal?: AbortSignal }) => Promise<QueryResult>;

export interface TableRows {
  columns: ColumnInfo[];
  rows: Scalar[][];
  /** Rows matching the table's filters, when known. */
  total: number | null;
  /** More rows exist beyond `rows`. */
  hasMore: boolean;
}

/**
 * A table's rows from the top, for the chat: fetched in chunks of `CHAT_FETCH_CHUNK`, kept between
 * questions, and extended (not re-fetched) when more are asked for. A different source, columns,
 * filters or sort starts over.
 */
export class TableRowCache {
  #key: string | undefined;
  #columns: ColumnInfo[] = [];
  #rows: Scalar[][] = [];
  #done = false;
  #total: number | null = null;
  #totalKnown = false;
  /** Calls run one at a time, so overlapping requests (prefetch + question) never interleave appends. */
  #queue: Promise<unknown> = Promise.resolve();

  get(query: QueryFn, cfg: TableConfig, sort: OrderBy | null, count: number, signal?: AbortSignal): Promise<TableRows> {
    const run = this.#queue.catch(() => undefined).then(() => this.#get(query, cfg, sort, count, signal));
    this.#queue = run;
    return run;
  }

  async #get(query: QueryFn, cfg: TableConfig, sort: OrderBy | null, count: number, signal?: AbortSignal): Promise<TableRows> {
    signal?.throwIfAborted();
    const base = tableSpec(cfg, { sort, page: 0 });
    delete base.limit;
    delete base.offset;
    const key = JSON.stringify(base);
    if (key !== this.#key) {
      this.#key = key;
      this.#columns = [];
      this.#rows = [];
      this.#done = false;
      this.#total = null;
      this.#totalKnown = false;
    }
    const totalPromise = this.#totalKnown ? null : countRows(query, base, signal);
    totalPromise?.catch(() => undefined); // awaited below; don't report it unhandled if a row fetch throws first
    while (!this.#done && this.#rows.length <= count) {
      // One row beyond `count` tells whether more exist.
      const limit = Math.min(CHAT_FETCH_CHUNK, count + 1 - this.#rows.length);
      const res = await query({ ...base, limit, offset: this.#rows.length }, { signal });
      signal?.throwIfAborted();
      this.#columns = res.columns;
      this.#rows.push(...res.rows);
      if (res.rows.length === 0 || (res.rows.length < limit && !res.truncated)) this.#done = true;
    }
    if (totalPromise) {
      this.#total = await totalPromise;
      this.#totalKnown = true;
    }
    if (this.#done) this.#total = this.#rows.length;
    return {
      columns: this.#columns,
      rows: this.#rows.slice(0, count),
      total: this.#total,
      hasMore: this.#rows.length > count,
    };
  }
}

/** COUNT(*) with the table's filters; null if the count query fails (coverage then shows no total). */
async function countRows(query: QueryFn, base: QuerySpec, signal?: AbortSignal): Promise<number | null> {
  try {
    const res = await query({ source: base.source, ...(base.filters ? { filters: base.filters } : {}), aggregates: [{ fn: 'count', as: 'n' }] }, { signal });
    const n = res.rows[0]?.[0];
    return typeof n === 'number' ? n : typeof n === 'string' && /^\d+$/.test(n) ? Number(n) : null;
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

const fmtInt = (n: number) => n.toLocaleString('en-US');

/** A paged table's chat snapshot: the rows provided from the top, plus what is on screen. */
export function tableChatData(opts: {
  widget: string;
  title?: string;
  columns: string[];
  rows: Cell[][];
  total: number | null;
  hasMore: boolean;
  /** Visible page (0-based) and page size, to tell the model what the user is looking at. */
  page: number;
  pageSize?: number;
  sort?: OrderBy | null;
  filters?: Filter[];
  label?: (column: string) => string;
}): ChatData {
  const label = opts.label ?? ((c: string) => c);
  const pageSize = opts.pageSize ?? DEFAULT_PAGE_SIZE;
  const n = opts.rows.length;
  const parts: string[] = [];
  if (!n) parts.push('No rows.');
  else if (!opts.hasMore) parts.push(`All ${fmtInt(n)} row${n === 1 ? '' : 's'} provided.`);
  else
    parts.push(
      opts.total !== null
        ? `Rows 1–${fmtInt(n)} of ${fmtInt(opts.total)} provided, in the sort order below; the other ${fmtInt(Math.max(0, opts.total - n))} rows were not provided.`
        : `Rows 1–${fmtInt(n)} provided, in the sort order below; more rows exist that were not provided.`,
    );
  if (n) {
    const first = opts.page * pageSize + 1;
    parts.push(`On screen: page ${opts.page + 1} (rows ${fmtInt(first)}–${fmtInt(first + pageSize - 1)}).`);
  }
  if (opts.sort) parts.push(`Sorted by ${label(opts.sort.column)} ${opts.sort.dir === 'desc' ? 'descending' : 'ascending'}.`);
  if (opts.filters?.length) parts.push(`Filtered: ${opts.filters.map((f) => describeFilter(f, label)).join('; ')}.`);
  const title = opts.title || opts.widget;
  return {
    snapshot: { widget: opts.widget, ...(opts.title ? { title: opts.title } : {}), summary: parts.join(' '), columns: opts.columns, rows: opts.rows },
    coverage: { title, included: n, total: opts.hasMore ? opts.total : n, complete: !opts.hasMore },
  };
}

/** The request context for a question, trimmed to budget, with coverage updated to what was kept. */
export function chatContext(items: ChatData[], question: string, history: ChatTurn[]): { context: WidgetSnapshot[]; coverage: ChatCoverage[] } {
  const context = limitSnapshots(
    items.map((d) => d.snapshot),
    conversationBytes(question, history),
  );
  const coverage: ChatCoverage[] = [];
  items.forEach((d, i) => {
    if (!d.coverage) return;
    const kept = i < context.length ? context[i]!.rows.length : 0;
    const trimmed = kept < d.coverage.included;
    coverage.push({ ...d.coverage, included: kept, complete: d.coverage.complete && !trimmed, ...(trimmed ? { trimmed } : {}) });
  });
  return { context, coverage };
}

/** The chat's note under the conversation, and whether "fetch more" can add data. */
export function coverageNote(widgets: number, coverage: ChatCoverage[]): { text: string; canFetchMore: boolean } {
  let text = `Answers use data from ${widgets} widget${widgets === 1 ? '' : 's'} on this page.`;
  const partial = coverage.filter((c) => !c.complete);
  if (partial.length) {
    const each = partial.map((c) => `${c.title}: ${fmtInt(c.included)}${c.total !== null ? ` of ${fmtInt(c.total)}` : '+'} rows${c.trimmed ? ' (trimmed to fit)' : ''}`);
    text += ` ${each.join('; ')}.`;
  }
  // Nothing more fits once a table was trimmed to the budget or reached the per-widget row cap.
  return { text, canFetchMore: partial.some((c) => !c.trimmed && c.included < CHAT_LIMITS.rowsPerWidget) };
}

/** Rows a paged table sends for `pages` pages, capped at the per-widget row limit. */
export function chatRowCount(pages: number, pageSize: number | undefined): number {
  return Math.min(CHAT_LIMITS.rowsPerWidget, Math.max(1, pages) * (pageSize ?? DEFAULT_PAGE_SIZE));
}
