import { CHAT_LIMITS, conversationBytes, describeFilter, limitSnapshots, type Cell, type ChatTurn, type WidgetSnapshot } from './chat.js';
import type { ColumnInfo, Filter, OrderBy, QueryResult, QuerySpec, Scalar } from './types.js';
import { isIdentifier } from './validate.js';
import { DEFAULT_PAGE_SIZE, tableSpec, type TableConfig } from './viewmodel.js';

/**
 * Data the chat sends beyond the rows on screen.
 *
 * A list loads rows as it scrolls, but answers should not be limited to what was scrolled through:
 * when a question is asked, each list supplies at least its first `pages` batches of rows (same
 * filters and sort as on screen), fetched through the normal query route in chunks and cached, so
 * follow-up questions don't re-query. The list itself shows rows from the same cache, so the rows on
 * screen are normally the first rows provided; `tableChatData` checks, since a reset cache (a new
 * client) can refetch them differently. The /chat route itself still never runs a query.
 */

/** Batches each list sends to the chat at first, and how many more each "fetch more" adds. */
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
  /** True when fetching the rows failed and only the rows on screen were sent ("fetch more" retries). */
  failed?: boolean;
  /** True when the rows came from several queries over an order that isn't unique, so a few may be missing. */
  approximate?: boolean;
}

/** What one widget contributes to a chat question. */
export interface ChatData {
  snapshot: WidgetSnapshot;
  /** Set by lists. */
  coverage?: ChatCoverage;
  /**
   * The summary for when only the first `rows` rows are kept (after trimming to the budget), and
   * whether the `onScreen` entry is sent alongside.
   */
  summaryFor?: (rows: number, onScreenListed: boolean) => string;
  /** The rows scrolled into view, exactly as displayed, for sending as their own entry when needed. */
  onScreen?: WidgetSnapshot;
  /** Rows of `snapshot.rows` needed to cover the rows in view; if trimming keeps fewer, `onScreen` is sent. */
  visibleEnd?: number;
}

export type QueryFn = (spec: QuerySpec, opts?: { signal?: AbortSignal }) => Promise<QueryResult>;

export interface TableRows {
  columns: ColumnInfo[];
  rows: Scalar[][];
  /** Rows matching the table's filters, when known. */
  total: number | null;
  /** More rows exist beyond `rows`. */
  hasMore: boolean;
  /**
   * `rows` span chunk edges over an order that isn't total: rows that tie on every sortable column
   * may have been skipped at an edge.
   */
  approximate?: boolean;
}

/**
 * Column types that sort reliably, so can be tie-breakers. An allowlist: anything else (ARRAY, MAP,
 * STRUCT, BINARY, VARIANT, INTERVAL, GEOGRAPHY, GEOMETRY, types added later) stays out of ORDER BY.
 */
const SORTABLE = /^(TINYINT|SMALLINT|INT|INTEGER|BIGINT|LONG|SHORT|BYTE|FLOAT|DOUBLE|REAL|DECIMAL|DEC|NUMERIC|STRING|VARCHAR|CHAR|BOOLEAN|DATE|TIMESTAMP|TIMESTAMP_NTZ|TIMESTAMP_LTZ)(?![A-Z_])/i;

/** The rows fetched for one query (source, columns, filters and sort) since the last reset. */
interface RowState {
  key: string;
  order: OrderBy[] | undefined;
  columns: ColumnInfo[];
  rows: Scalar[][];
  done: boolean;
  total: number | null;
  totalKnown: boolean;
  /** The order may not be total (a column couldn't be a tie-breaker), so chunk edges can repeat or skip rows. */
  loose: boolean;
  /** Rows after the first chunk (exact up to here even when the order is loose); null before it. */
  firstEdge: number | null;
  /** Calls for this query run one at a time, so overlapping requests never interleave appends. */
  queue: Promise<unknown>;
}

/** Which columns can be tie-breakers, learned from a one-row probe. */
interface ColumnTypes {
  sortable: string[];
  allSortable: boolean;
}

/**
 * A table's rows from the top, for a scrolling list and the chat: fetched in chunks of at most
 * `CHAT_FETCH_CHUNK`, kept between calls, and extended (not re-fetched) when more are asked for. A
 * different source, columns, filters or sort, or a `reset()` (the table reloaded), starts over.
 *
 * Chunks are separate LIMIT/OFFSET queries, so the sort is made total: after the table's own sort,
 * every other column is added as a tie-breaker. Otherwise rows that tie on the sort column could be
 * returned in a different order by each query, and chunk edges would repeat or skip rows.
 *
 * When a column can't be a tie-breaker (a type that doesn't sort, or a name the query validator
 * rejects), the order may not be total. Rows then still only ever get appended (rows already shown
 * never move), but rows that tie on every sortable column can be repeated or skipped at a chunk edge
 * (re-querying from the top on every batch would not prevent that either: each result can order
 * ties differently). Such rows are kept as returned, since a repeat can't be told apart from rows
 * that are genuinely identical; the result is marked `approximate` once it spans a chunk edge.
 *
 * Calls for the same query are serialised one chunk at a time: a long fetch (the chat's rows) queues
 * each chunk behind whatever is already waiting, so a list's next batch never waits for all of it.
 * A call for another query (the list re-sorted) starts at once on its own state.
 */
export class TableRowCache {
  #epoch = 0;
  #state: RowState | undefined;
  /** Column types, kept across sorts (same source, columns and epoch). */
  #types = new Map<string, Shared<ColumnTypes>>();
  /** Row counts, kept across sorts (same source, filters and epoch): sorting can't change them. */
  #counts = new Map<string, Shared<number | null>>();

  /** Forget the cached rows and column types (call when the table reloads: refresh, new client or endpoint). */
  reset(): void {
    this.#epoch++;
    this.#types.clear();
    this.#counts.clear();
  }

  get(query: QueryFn, cfg: TableConfig, sort: OrderBy | null, count: number, signal?: AbortSignal): Promise<TableRows> {
    const base = tableSpec(cfg, { sort });
    const key = `${this.#epoch}|${JSON.stringify(base)}`;
    if (this.#state?.key !== key) {
      this.#state = { key, order: undefined, columns: [], rows: [], done: false, total: null, totalKnown: false, loose: false, firstEdge: null, queue: Promise.resolve() };
    }
    const state = this.#state;
    // A failed count is retried once per call, not before every chunk of it.
    const call = { counted: false };
    // One chunk per turn in the queue; a call that needs more rows queues again.
    const step = (): Promise<TableRows> => {
      const run = state.queue.catch(() => undefined).then(() => this.#get(state, query, base, count, call, signal));
      state.queue = run;
      return run.then((got) => got ?? step());
    };
    return step();
  }

  /**
   * The column types for `base` (one probe per source, columns and epoch; a failed probe is retried).
   * Shared by every caller (see `share`).
   */
  #columnTypes(query: QueryFn, base: QuerySpec, signal?: AbortSignal): Promise<ColumnTypes> {
    const key = `${this.#epoch}|${JSON.stringify([base.source, base.select ?? null])}`;
    return share(this.#types, key, signal, (s) =>
      query({ ...base, limit: 1 }, { signal: s }).then((res) => {
        // Only names the query validator accepts (a column like "Amount USD" would fail every chunk).
        const sortable = res.columns.filter((c) => SORTABLE.test(c.type.trim()) && isIdentifier(c.name)).map((c) => c.name);
        return { sortable, allSortable: sortable.length === res.columns.length };
      }),
    );
  }

  /**
   * COUNT(*) for `base`'s source and filters, shared by every sort of them (one per epoch; see
   * `share`). A failed count (null) is forgotten, so a later call retries it.
   */
  #total(query: QueryFn, base: QuerySpec, signal?: AbortSignal): Promise<number | null> {
    const key = `${this.#epoch}|${JSON.stringify([base.source, base.filters ?? null])}`;
    return share(this.#counts, key, signal, (s) => countRows(query, base, s), (n) => n !== null);
  }

  /** Fetch at most one chunk toward `count` rows; null when another chunk is needed. */
  async #get(st: RowState, query: QueryFn, base: QuerySpec, count: number, call: { counted: boolean }, signal?: AbortSignal): Promise<TableRows | null> {
    signal?.throwIfAborted();
    // Started first so it runs alongside the probe and the rows query.
    const totalPromise = st.totalKnown || call.counted ? null : this.#total(query, base, signal);
    call.counted = true;
    totalPromise?.catch(() => undefined); // awaited below; don't report it unhandled if a row fetch throws first
    if (!st.order && !st.done && st.rows.length <= count) {
      // Learn the column types to build the tie-breakers: unsortable types (MAP, VARIANT, …) must stay
      // out of ORDER BY whether or not the table lists its columns.
      const types = await this.#columnTypes(query, base, signal);
      signal?.throwIfAborted();
      const sorted = base.orderBy ?? [];
      const ties = types.sortable.filter((n) => !sorted.some((o) => o.column === n)).map((column) => ({ column, dir: 'asc' as const }));
      st.order = [...sorted, ...ties].slice(0, 100);
      // A column left out of the tie-breakers may be all that tells two rows apart.
      st.loose = !types.allSortable || sorted.length + ties.length > 100;
    }
    const orderBy = st.order?.length ? { orderBy: st.order } : {};
    if (!st.done && st.rows.length <= count) {
      // One row beyond `count` tells whether more exist.
      const limit = Math.min(CHAT_FETCH_CHUNK, count + 1 - st.rows.length);
      const res = await query({ ...base, ...orderBy, limit, offset: st.rows.length }, { signal });
      signal?.throwIfAborted();
      st.columns = res.columns;
      st.rows.push(...res.rows);
      st.firstEdge ??= st.rows.length;
      if (res.rows.length === 0 || (res.rows.length < limit && !res.truncated)) st.done = true;
    }
    if (totalPromise) {
      st.total = await totalPromise;
      // A failed count (null) is retried on the next call rather than leaving the total unknown.
      st.totalKnown = st.total !== null;
    }
    if (!st.done && st.rows.length <= count) return null;
    if (st.done) st.total = st.rows.length;
    const rows = st.rows.slice(0, count);
    return {
      columns: st.columns,
      rows,
      total: st.total,
      hasMore: st.rows.length > count,
      ...(st.loose && rows.length > (st.firstEdge ?? Infinity) ? { approximate: true } : {}),
    };
  }
}

/** A query several callers wait on, cancelled once all of them have given up. */
interface Shared<T> {
  promise: Promise<T>;
  controller: AbortController;
  waiters: number;
  settled: boolean;
}

/**
 * Join (or start) the shared query `key` in `map`. It runs with its own signal, so one caller
 * aborting never fails the others: that caller alone gets an AbortError. When every caller has
 * aborted before it finishes, the query is aborted too (and forgotten). A caller without a signal
 * never gives up. A result `keep` rejects, or a failure, is forgotten so the next caller retries.
 */
function share<T>(map: Map<string, Shared<T>>, key: string, signal: AbortSignal | undefined, start: (signal: AbortSignal) => Promise<T>, keep: (v: T) => boolean = () => true): Promise<T> {
  let entry = map.get(key);
  if (!entry) {
    const controller = new AbortController();
    const e: Shared<T> = { promise: start(controller.signal), controller, waiters: 0, settled: false };
    e.promise.then(
      (v) => {
        e.settled = true;
        if (!keep(v) && map.get(key) === e) map.delete(key);
      },
      () => {
        e.settled = true;
        if (map.get(key) === e) map.delete(key);
      },
    );
    map.set(key, e);
    entry = e;
  }
  const e = entry;
  e.waiters++;
  if (!signal) return e.promise;
  if (signal.aborted) {
    leave(map, key, e);
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      leave(map, key, e);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    e.promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function leave<T>(map: Map<string, Shared<T>>, key: string, e: Shared<T>): void {
  if (--e.waiters > 0 || e.settled) return;
  e.controller.abort();
  if (map.get(key) === e) map.delete(key);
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

/** A list's chat snapshot: the rows provided from the top, and what the list has on screen. */
export function tableChatData(opts: {
  widget: string;
  title?: string;
  columns: string[];
  rows: Cell[][];
  total: number | null;
  hasMore: boolean;
  /** TableRows.approximate: a few rows may be missing. */
  approximate?: boolean;
  /** Rows the list has loaded on screen (normally rows 1..loaded of `rows`, in the same order). */
  loaded: number;
  /**
   * The rows scrolled into view, formatted as displayed (same columns), and the 0-based index of the
   * first. Sent as their own entry when trimming or the row cap leaves them out of `rows`, or when
   * they aren't the rows at that position in `rows`.
   */
  inView?: { first: number; rows: Cell[][] };
  sort?: OrderBy | null;
  filters?: Filter[];
  label?: (column: string) => string;
}): ChatData {
  const label = opts.label ?? ((c: string) => c);
  const all = opts.rows.length;
  const title = opts.title || opts.widget;
  const view = opts.inView?.rows.length ? opts.inView : undefined;
  // The rows in view should be `rows` from `first` on; if not (rows fetched again after the list
  // loaded), positions can't be cited and the rows in view are always sent as their own entry.
  // (Rows in view past the provided rows, beyond the row cap, are only checked where they overlap.)
  const overlap = view ? opts.rows.slice(view.first, view.first + view.rows.length) : [];
  const matches = !view || JSON.stringify(overlap) === JSON.stringify(view.rows.slice(0, overlap.length));
  const range = view ? `rows ${fmtInt(view.first + 1)}–${fmtInt(view.first + view.rows.length)}` : '';
  const onScreenTitle = `${title} (in view)`;
  const summaryFor = (n: number, onScreenListed: boolean): string => {
    const more = opts.hasMore || n < all;
    const total = opts.hasMore ? opts.total : all;
    const parts: string[] = [];
    if (!n) parts.push(all ? 'No rows provided.' : 'No rows.');
    else if (!more) parts.push(`All ${fmtInt(n)} row${n === 1 ? '' : 's'} provided.`);
    else
      parts.push(
        total !== null
          ? `Rows 1–${fmtInt(n)} of ${fmtInt(total)} provided, in the sort order below; the other ${fmtInt(Math.max(0, total - n))} rows were not provided.`
          : `Rows 1–${fmtInt(n)} provided, in the sort order below; more rows exist that were not provided.`,
      );
    if (opts.loaded > 0 && !matches) {
      const listed = onScreenListed ? `; the rows in view are listed separately as "${onScreenTitle}"` : '';
      parts.push(`The list on screen has loaded ${fmtInt(opts.loaded)} rows, which may not match the rows provided${listed}.`);
    } else if (opts.loaded > 0) {
      const partly = more && n && opts.loaded > n ? ', not all of which were provided' : '';
      const inView = view ? (onScreenListed ? `; the ${range} in view are listed separately as "${onScreenTitle}"` : `; ${range} are in view`) : '';
      parts.push(`The list on screen has loaded rows 1–${fmtInt(opts.loaded)}${partly}${inView}.`);
    }
    if (opts.approximate && n) parts.push('The rows were fetched in parts over an order that is not unique, so a few rows may be missing.');
    if (opts.sort) parts.push(`Sorted by ${label(opts.sort.column)} ${opts.sort.dir === 'desc' ? 'descending' : 'ascending'}.`);
    if (opts.filters?.length) parts.push(`Filtered: ${opts.filters.map((f) => describeFilter(f, label)).join('; ')}.`);
    return parts.join(' ');
  };
  return {
    snapshot: { widget: opts.widget, ...(opts.title ? { title: opts.title } : {}), summary: summaryFor(all, false), columns: opts.columns, rows: opts.rows },
    coverage: { title, included: all, total: opts.hasMore ? opts.total : all, complete: !opts.hasMore && !opts.approximate, ...(opts.approximate ? { approximate: true } : {}) },
    summaryFor,
    ...(view
      ? {
          onScreen: {
            widget: opts.widget,
            title: onScreenTitle,
            summary: `The ${fmtInt(view.rows.length)} row${view.rows.length === 1 ? '' : 's'} in view in the list now (${matches ? `${range} in the sort order of "${title}"` : `as loaded on screen, in the sort order of "${title}"`}), in the order displayed.`,
            columns: opts.columns,
            rows: view.rows,
          },
          // Not the provided rows at that position: always needed.
          visibleEnd: matches ? view.first + view.rows.length : Infinity,
        }
      : {}),
  };
}

/** A list whose rows couldn't be fetched: only the rows on screen are sent, and the note says so. */
export function fallbackChatData(snapshot: WidgetSnapshot): ChatData {
  const note = 'Only the rows on screen were provided: loading more rows for the chat failed.';
  return {
    snapshot: { ...snapshot, summary: snapshot.summary ? `${snapshot.summary} ${note}` : note },
    coverage: { title: snapshot.title || snapshot.widget, included: snapshot.rows.length, total: null, complete: false, failed: true },
  };
}

/** Rows a list fetches for the chat: `pages` batches, and at least the rows loaded on screen. */
export function chatRowCount(pages: number, pageSize: number | undefined, loaded = 0): number {
  return Math.min(CHAT_LIMITS.rowsPerWidget, Math.max(Math.max(1, pages) * (pageSize ?? DEFAULT_PAGE_SIZE), loaded));
}

/**
 * The request context for a question, trimmed to budget, with coverage updated to what was kept.
 * `widgets` counts widgets (a list's separate in-view entry is not another widget).
 *
 * A list's in-view entry is sent when trimming or the row cap left the provided rows short of the
 * rows in view, and only while the widget cap leaves room after every widget's own entry.
 */
export function chatContext(items: ChatData[], question: string, history: ChatTurn[]): { context: WidgetSnapshot[]; coverage: ChatCoverage[]; widgets: number } {
  const reserved = conversationBytes(question, history);
  const listed = items.map(() => false);
  // In-view entries never take a widget's place under the entry cap.
  let room = Math.max(0, CHAT_LIMITS.widgets - items.length);

  let at: number[] = [];
  let context: WidgetSnapshot[] = [];
  const kept = (i: number) => (at[i]! < context.length ? context[at[i]!]!.rows.length : 0);
  // Adding an on-screen entry can trim others further, so repeat until nothing more is added.
  for (;;) {
    const flat: WidgetSnapshot[] = [];
    at = [];
    items.forEach((d, i) => {
      at.push(flat.length);
      flat.push(d.snapshot);
      if (listed[i]) flat.push(d.onScreen!);
    });
    context = limitSnapshots(flat, reserved);
    let added = false;
    items.forEach((d, i) => {
      if (listed[i] || !d.onScreen || room <= 0 || at[i]! >= context.length) return;
      if (kept(i) < (d.visibleEnd ?? 0)) {
        listed[i] = true;
        room--;
        added = true;
      }
    });
    if (!added) break;
  }

  const coverage: ChatCoverage[] = [];
  let widgets = 0;
  items.forEach((d, i) => {
    const idx = at[i]!;
    const sent = idx < context.length;
    if (sent) widgets++;
    if (!d.coverage) return;
    const n = kept(i);
    const trimmed = n < d.coverage.included;
    const screen = listed[i]! && idx + 1 < context.length;
    // Restate which rows were provided (so the model never cites more rows than it was given) and
    // where the rows in view are.
    if (sent && d.summaryFor && (trimmed || screen)) {
      const summary = d.summaryFor(n, screen) + (trimmed ? ' (Trimmed to fit the request size.)' : '');
      context[idx] = { ...context[idx]!, summary: summary.slice(0, CHAT_LIMITS.textChars) };
    }
    coverage.push({ ...d.coverage, included: n, complete: d.coverage.complete && !trimmed, ...(trimmed ? { trimmed } : {}) });
  });
  return { context, coverage, widgets };
}

/** The chat's note under the conversation, and whether "fetch more" can add data. */
export function coverageNote(widgets: number, coverage: ChatCoverage[]): { text: string; canFetchMore: boolean } {
  let text = `Answers use data from ${widgets} widget${widgets === 1 ? '' : 's'} on this page.`;
  const partial = coverage.filter((c) => !c.complete);
  if (partial.length) {
    const each = partial.map((c) =>
      c.failed
        ? `${c.title}: on-screen rows only (couldn't load more)`
        : `${c.title}: ${fmtInt(c.included)}${c.total !== null ? ` of ${fmtInt(c.total)}` : '+'} rows${c.trimmed ? ' (trimmed to fit)' : c.approximate ? ' (a few may be missing)' : ''}`,
    );
    text += ` ${each.join('; ')}.`;
  }
  // Nothing more fits once a table was trimmed to the budget or reached the per-widget row cap. A
  // failed fetch can be retried.
  return { text, canFetchMore: partial.some((c) => c.failed || (!c.trimmed && c.included < CHAT_LIMITS.rowsPerWidget && (c.total === null || c.included < c.total))) };
}

