import { ChatValidationError } from './errors.js';
import { formatValue, humanize, type ValueFormat } from './format.js';
import type { ColumnInfo, Filter, HealthInfo, OrderBy, Scalar } from './types.js';
import { columnFormat } from './viewmodel.js';

/**
 * Chat about the data shown on the page. Widgets describe what they have rendered as a
 * `WidgetSnapshot`; the chat component sends those snapshots (never a query) to the proxy, which
 * forwards them to a model that has no tools and no access to the query executor.
 */

export type Cell = string | number | null;

/** What one widget is showing right now, as the user sees it (formatted values). */
export interface WidgetSnapshot {
  /** Widget kind, e.g. "dbx-kpi", "dbx-chart", "dbx-table", "dbx-invoice-list", "dbx-invoice-detail". */
  widget: string;
  title?: string;
  /** Context the rows alone don't carry: paging, sort, filters, empty-state message, trimming. */
  summary?: string;
  columns: string[];
  rows: Cell[][];
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  question: string;
  /** Earlier completed turns: starts with a user turn, alternates, ends with an assistant turn. */
  history: ChatTurn[];
  context: WidgetSnapshot[];
}

export interface ChatResponse {
  answer: string;
  /** The answer is (or includes) the fixed "page data only" reply. */
  pageOnly?: boolean;
  /** The model declined the request. */
  refused?: boolean;
  /** The answer was cut short. */
  truncated?: boolean;
}

/** The fixed reply for requests to run queries or fetch data that is not on the page. */
export const CHAT_PAGE_ONLY_REPLY = "I can only use the data provided on the page, so I can't run new queries or fetch other data.";

export const CHAT_LIMITS = {
  questionChars: 1_000,
  historyTurns: 10,
  turnChars: 4_000,
  /** Hard rejects: far beyond anything the components send. */
  maxWidgets: 100,
  maxRowsPerWidget: 5_000,
  maxColumns: 100,
  /** Trimming targets applied by limitSnapshots. */
  widgets: 30,
  rowsPerWidget: 2_000,
  cellChars: 200,
  textChars: 500,
  /** Budget for the whole request body's question + history + context, in UTF-8 bytes. */
  requestBytes: 500 * 1024,
  contextBytes: 400 * 1024,
} as const;

const encoder = new TextEncoder();
export function utf8Bytes(text: string): number {
  return encoder.encode(text).length;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function clipCell(cell: Cell): Cell {
  return typeof cell === 'string' ? clip(cell, CHAT_LIMITS.cellChars) : cell;
}

function note(summary: string | undefined, extra: string): string {
  return summary ? `${summary} ${extra}` : extra;
}

/**
 * Trim snapshots to the chat budget: at most 30 widgets, 2,000 rows each, 200-char cells, and a
 * total size that leaves room for `reservedBytes` (question + history) within the request budget.
 * Beyond that, rows are dropped from the largest widget first, then whole widgets from the end.
 * Every widget that lost data says so in its summary.
 */
export function limitSnapshots(snapshots: WidgetSnapshot[], reservedBytes = 0): WidgetSnapshot[] {
  const budget = Math.max(0, Math.min(CHAT_LIMITS.contextBytes, CHAT_LIMITS.requestBytes - reservedBytes));
  const out: WidgetSnapshot[] = snapshots.slice(0, CHAT_LIMITS.widgets).map((s) => {
    const rows = s.rows.slice(0, CHAT_LIMITS.rowsPerWidget).map((r) => r.slice(0, CHAT_LIMITS.maxColumns).map(clipCell));
    const snap: WidgetSnapshot = {
      widget: clip(s.widget, 64),
      columns: s.columns.slice(0, CHAT_LIMITS.maxColumns).map((c) => clip(c, CHAT_LIMITS.cellChars)),
      rows,
    };
    if (s.title) snap.title = clip(s.title, CHAT_LIMITS.textChars);
    if (s.summary) snap.summary = clip(s.summary, CHAT_LIMITS.textChars);
    if (s.rows.length > rows.length) snap.summary = note(snap.summary, `(trimmed to ${rows.length} of ${s.rows.length} rows)`);
    return snap;
  });

  const original = new Map(out.map((s, i) => [s, snapshots[i]!.rows.length]));
  const size = (s: WidgetSnapshot) => utf8Bytes(JSON.stringify(s));
  let total = utf8Bytes(JSON.stringify(out));
  while (total > budget && out.length) {
    // Halve the rows of the widget with the most data; drop the last widget once nothing is left to halve.
    let largest = -1;
    for (let i = 0; i < out.length; i++) if (out[i]!.rows.length > 1 && (largest < 0 || size(out[i]!) > size(out[largest]!))) largest = i;
    if (largest < 0) {
      out.pop();
    } else {
      const s = out[largest]!;
      const of = original.get(s) ?? s.rows.length;
      const kept = s.rows.slice(0, Math.floor(s.rows.length / 2));
      const summary = (s.summary ?? '').replace(/\s*\(trimmed to \d+ of \d+ rows\)$/, '');
      const next: WidgetSnapshot = { ...s, rows: kept, summary: note(summary || undefined, `(trimmed to ${kept.length} of ${of} rows)`) };
      original.set(next, of);
      out[largest] = next;
    }
    total = utf8Bytes(JSON.stringify(out));
  }
  return out;
}

/**
 * Add a completed question/answer pair to the history: each stored turn is clipped to the
 * per-turn limit and only the last 10 turns (5 pairs) are kept, so a long answer can never make
 * a later request invalid.
 */
export function appendTurns(history: ChatTurn[], question: string, answer: string): ChatTurn[] {
  const next: ChatTurn[] = [
    ...history,
    { role: 'user', content: clip(question, CHAT_LIMITS.turnChars) },
    { role: 'assistant', content: clip(answer, CHAT_LIMITS.turnChars) },
  ];
  return next.slice(Math.max(0, next.length - CHAT_LIMITS.historyTurns));
}

/** Bytes the question and history take, to reserve when trimming the context. */
export function conversationBytes(question: string, history: ChatTurn[]): number {
  return utf8Bytes(question) + history.reduce((n, t) => n + utf8Bytes(t.content) + 32, 0);
}

function fail(message: string): never {
  throw new ChatValidationError(message);
}

function isCell(v: unknown): v is Cell {
  return v === null || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));
}

/** Validate an untrusted chat request body. Throws ChatValidationError. */
export function validateChatRequest(body: unknown): ChatRequest {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) fail('Chat request must be an object');
  const b = body as Record<string, unknown>;
  for (const key of Object.keys(b)) if (!['question', 'history', 'context'].includes(key)) fail(`Unknown field '${key}'`);

  if (typeof b.question !== 'string' || !b.question.trim()) fail('question must be a non-empty string');
  if (b.question.length > CHAT_LIMITS.questionChars) fail(`question must be at most ${CHAT_LIMITS.questionChars} characters`);

  const history = b.history ?? [];
  if (!Array.isArray(history)) fail('history must be an array');
  if (history.length > CHAT_LIMITS.historyTurns) fail(`history must have at most ${CHAT_LIMITS.historyTurns} turns`);
  if (history.length % 2 !== 0) fail('history must end with an assistant turn');
  const turns: ChatTurn[] = history.map((t: unknown, i: number) => {
    if (typeof t !== 'object' || t === null) fail(`history[${i}] must be an object`);
    const { role, content } = t as Record<string, unknown>;
    const expected = i % 2 === 0 ? 'user' : 'assistant';
    if (role !== expected) fail(`history[${i}].role must be '${expected}' (turns alternate, starting with 'user')`);
    if (typeof content !== 'string') fail(`history[${i}].content must be a string`);
    if (content.length > CHAT_LIMITS.turnChars) fail(`history[${i}].content must be at most ${CHAT_LIMITS.turnChars} characters`);
    return { role: expected, content };
  });

  const context = b.context ?? [];
  if (!Array.isArray(context)) fail('context must be an array');
  if (context.length > CHAT_LIMITS.maxWidgets) fail(`context must have at most ${CHAT_LIMITS.maxWidgets} widgets`);
  const snapshots: WidgetSnapshot[] = context.map((s: unknown, i: number) => {
    if (typeof s !== 'object' || s === null || Array.isArray(s)) fail(`context[${i}] must be an object`);
    const { widget, title, summary, columns, rows } = s as Record<string, unknown>;
    if (typeof widget !== 'string' || !widget) fail(`context[${i}].widget must be a non-empty string`);
    if (title !== undefined && typeof title !== 'string') fail(`context[${i}].title must be a string`);
    if (summary !== undefined && typeof summary !== 'string') fail(`context[${i}].summary must be a string`);
    if (!Array.isArray(columns) || columns.some((c) => typeof c !== 'string')) fail(`context[${i}].columns must be an array of strings`);
    if (columns.length > CHAT_LIMITS.maxColumns) fail(`context[${i}].columns must have at most ${CHAT_LIMITS.maxColumns} entries`);
    if (!Array.isArray(rows)) fail(`context[${i}].rows must be an array`);
    if (rows.length > CHAT_LIMITS.maxRowsPerWidget) fail(`context[${i}].rows must have at most ${CHAT_LIMITS.maxRowsPerWidget} rows`);
    for (const [r, row] of rows.entries()) {
      if (!Array.isArray(row) || row.length > CHAT_LIMITS.maxColumns || !row.every(isCell)) fail(`context[${i}].rows[${r}] must be an array of strings, numbers or nulls`);
    }
    const snap: WidgetSnapshot = { widget, columns: columns as string[], rows: rows as Cell[][] };
    if (title !== undefined) snap.title = title as string;
    if (summary !== undefined) snap.summary = summary as string;
    return snap;
  });

  return { question: b.question, history: turns, context: snapshots };
}

// ---------------------------------------------------------------- snapshot builders

/**
 * A table's visible columns and cells as text, exactly as the table components display them
 * (same hidden columns, labels and formats).
 */
export function tableCells(o: {
  columns: ColumnInfo[];
  rows: Scalar[][];
  formats?: Record<string, ValueFormat>;
  labels?: Record<string, string>;
  hidden?: Set<string>;
  locale?: string;
  currency?: string;
}): { columns: string[]; rows: string[][] } {
  const visible = o.columns.map((c, i) => ({ c, i })).filter(({ c }) => !o.hidden?.has(c.name));
  const fmtOpts = { locale: o.locale, currency: o.currency };
  return {
    columns: visible.map(({ c }) => o.labels?.[c.name] ?? humanize(c.name)),
    rows: o.rows.map((row) => visible.map(({ c, i }) => formatValue(row[i] ?? null, columnFormat(c, o.formats), fmtOpts))),
  };
}
// Shared by the Web Components and React packages so both describe a widget identically.
// Inputs are display-ready (already formatted the way the widget renders them).

export function kpiSnapshot(opts: { label?: string; title?: string; text: string }): WidgetSnapshot {
  const label = opts.label || opts.title || 'Value';
  return { widget: 'dbx-kpi', title: label, columns: [label], rows: [[opts.text]] };
}

export function chartSnapshot(opts: {
  title?: string;
  type: string;
  xLabel: string;
  yLabel: string;
  points: { label: string; text: string }[];
  /** Set when the chart may not show every category: from chartLimitNote. */
  limitNote?: string;
}): WidgetSnapshot {
  const n = opts.points.length;
  return {
    widget: 'dbx-chart',
    ...(opts.title ? { title: opts.title } : {}),
    summary: `${opts.type} chart, ${n} point${n === 1 ? '' : 's'}.${opts.limitNote ? ` ${opts.limitNote}` : ''}`,
    columns: [opts.xLabel, opts.yLabel],
    rows: opts.points.map((p) => [p.label, p.text]),
  };
}

/** A filter as readable text, with columns shown by their labels. */
export function describeFilter(f: Filter, label: (c: string) => string): string {
  const col = label(f.column);
  if (f.op === 'is_null') return `${col} is empty`;
  if (f.op === 'not_null') return `${col} is not empty`;
  const value = Array.isArray(f.value) ? `(${f.value.map(String).join(', ')})` : String(f.value);
  return `${col} ${f.op} ${value}`;
}

export function tableSnapshot(opts: {
  widget?: string;
  title?: string;
  columns: string[];
  /** Rows the list has loaded so far, from the top. */
  rows: Cell[][];
  /** More rows exist beyond those loaded. */
  hasMore: boolean;
  /** The list reached its row limit with more rows left (they exist, but scrolling won't load them). */
  limited?: boolean;
  /** Rows matching the filters, when known. */
  total?: number | null;
  sort?: OrderBy | null;
  filters?: Filter[];
  /** Map a column name to its displayed label (for sort/filter descriptions). */
  label?: (column: string) => string;
}): WidgetSnapshot {
  const label = opts.label ?? ((c: string) => c);
  const n = opts.rows.length;
  const fmt = (x: number) => x.toLocaleString('en-US');
  const others = opts.total != null ? `${fmt(Math.max(0, opts.total - n))} more of ${fmt(opts.total)}` : 'more rows';
  const more = opts.limited
    ? `; ${others} match but are not shown (the list stops at ${fmt(n)} rows)`
    : opts.hasMore
      ? `; ${others} load as the list scrolls`
      : '';
  const parts = [n ? `Rows 1–${fmt(n)} shown${more}.` : 'No rows shown.'];
  if (opts.sort) parts.push(`Sorted by ${label(opts.sort.column)} ${opts.sort.dir === 'desc' ? 'descending' : 'ascending'}.`);
  if (opts.filters?.length) parts.push(`Filtered: ${opts.filters.map((f) => describeFilter(f, label)).join('; ')}.`);
  return {
    widget: opts.widget ?? 'dbx-table',
    ...(opts.title ? { title: opts.title } : {}),
    summary: parts.join(' '),
    columns: opts.columns,
    rows: opts.rows,
  };
}

export function invoiceSnapshot(opts: {
  title?: string;
  fields: [label: string, text: string][];
  lineColumns: string[];
  lines: Cell[][];
}): WidgetSnapshot {
  const header = opts.fields.map(([l, t]) => `${l}: ${t}`).join('; ');
  return {
    widget: 'dbx-invoice-detail',
    title: opts.title || 'Invoice',
    summary: `${header}. ${opts.lines.length} line item${opts.lines.length === 1 ? '' : 's'} below.`,
    columns: opts.lineColumns,
    rows: opts.lines,
  };
}

/** A widget showing an empty-state message instead of data. */
export function emptySnapshot(widget: string, title: string | undefined, message: string): WidgetSnapshot {
  return { widget, ...(title ? { title } : {}), summary: message, columns: [], rows: [] };
}

// ---------------------------------------------------------------- availability (shared UI wording)

export const CHAT_MESSAGES = {
  mock: 'Chat needs a Databricks model endpoint; it is not available in mock mode.',
  disabled: 'Chat is turned off on this server.',
  server: "Chat isn't available on this server.",
  client: "Chat isn't available with this client.",
  unreachable: 'Chat is unavailable right now.',
} as const;

/**
 * Whether the chat can be used, and if not the message to show, from the proxy's /health response.
 * `health` null means the health check itself failed.
 */
export function chatAvailability(health: HealthInfo | null, clientHasChat: boolean): { available: true } | { available: false; message: string; retry: boolean } {
  if (!clientHasChat) return { available: false, message: CHAT_MESSAGES.client, retry: false };
  if (!health) return { available: false, message: CHAT_MESSAGES.unreachable, retry: true };
  if (health.chat?.available) return { available: true };
  const reason = health.chat?.reason;
  return { available: false, message: reason === 'mock' ? CHAT_MESSAGES.mock : reason === 'disabled' ? CHAT_MESSAGES.disabled : CHAT_MESSAGES.server, retry: false };
}
