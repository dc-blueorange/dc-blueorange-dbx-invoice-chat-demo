import { describe, expect, it, vi } from 'vitest';
import {
  appendTurns,
  chatAvailability,
  CHAT_MESSAGES,
  CHAT_LIMITS,
  ChatValidationError,
  chartSnapshot,
  conversationBytes,
  createClient,
  DbxError,
  emptySnapshot,
  invoiceSnapshot,
  kpiSnapshot,
  limitSnapshots,
  tableSnapshot,
  utf8Bytes,
  validateChatRequest,
  type WidgetSnapshot,
} from '../src/index.js';

const snap = (rows: number, cell = 'x'): WidgetSnapshot => ({
  widget: 'dbx-table',
  title: 'T',
  columns: ['a', 'b'],
  rows: Array.from({ length: rows }, (_, i) => [`${cell}${i}`, i]),
});

describe('validateChatRequest', () => {
  const ok = { question: 'What is open AR?', history: [], context: [snap(2)] };

  it('accepts a valid request and defaults history/context', () => {
    expect(validateChatRequest(ok)).toEqual(ok);
    expect(validateChatRequest({ question: 'hi' })).toEqual({ question: 'hi', history: [], context: [] });
  });

  it('accepts alternating history that starts with user and ends with assistant', () => {
    const history = [
      { role: 'user', content: 'q1' },
      { role: 'assistant', content: 'a1' },
    ];
    expect(validateChatRequest({ ...ok, history }).history).toEqual(history);
  });

  it.each([
    ['non-object', 'nope'],
    ['array', []],
    ['unknown field', { ...ok, sql: 'SELECT 1' }],
    ['empty question', { ...ok, question: '  ' }],
    ['long question', { ...ok, question: 'x'.repeat(CHAT_LIMITS.questionChars + 1) }],
    ['history not array', { ...ok, history: {} }],
    ['history ending on user', { ...ok, history: [{ role: 'user', content: 'q' }] }],
    ['history starting with assistant', { ...ok, history: [{ role: 'assistant', content: 'a' }, { role: 'user', content: 'q' }] }],
    ['bad role', { ...ok, history: [{ role: 'system', content: 'x' }, { role: 'assistant', content: 'a' }] }],
    ['long turn', { ...ok, history: [{ role: 'user', content: 'x'.repeat(CHAT_LIMITS.turnChars + 1) }, { role: 'assistant', content: 'a' }] }],
    ['too many turns', { ...ok, history: Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'x' })) }],
    ['context not array', { ...ok, context: 'x' }],
    ['widget missing', { ...ok, context: [{ columns: [], rows: [] }] }],
    ['columns not strings', { ...ok, context: [{ widget: 'w', columns: [1], rows: [] }] }],
    ['row with object cell', { ...ok, context: [{ widget: 'w', columns: ['a'], rows: [[{ a: 1 }]] }] }],
    ['row with boolean cell', { ...ok, context: [{ widget: 'w', columns: ['a'], rows: [[true]] }] }],
    ['too many rows', { ...ok, context: [snap(CHAT_LIMITS.maxRowsPerWidget + 1)] }],
    ['too many widgets', { ...ok, context: Array.from({ length: CHAT_LIMITS.maxWidgets + 1 }, () => snap(1)) }],
  ])('rejects %s', (_name, body) => {
    expect(() => validateChatRequest(body)).toThrow(ChatValidationError);
  });
});

describe('limitSnapshots', () => {
  it('leaves small snapshots alone', () => {
    const s = [snap(3)];
    expect(limitSnapshots(s)).toEqual(s);
  });

  it('caps rows per widget and says so', () => {
    const [out] = limitSnapshots([snap(2500)]);
    expect(out!.rows).toHaveLength(CHAT_LIMITS.rowsPerWidget);
    expect(out!.summary).toMatch(/trimmed to 2000 of 2500 rows/);
  });

  it('caps widget count and cell length', () => {
    const out = limitSnapshots(Array.from({ length: 40 }, () => snap(1, 'y'.repeat(1000))));
    expect(out).toHaveLength(CHAT_LIMITS.widgets);
    expect((out[0]!.rows[0]![0] as string).length).toBe(CHAT_LIMITS.cellChars);
  });

  it('fits a 30 × 500 page within the byte budget, trimming the largest first', () => {
    const big = Array.from({ length: 30 }, () => snap(500, 'customer name '.repeat(8)));
    const out = limitSnapshots(big);
    expect(utf8Bytes(JSON.stringify(out))).toBeLessThanOrEqual(CHAT_LIMITS.contextBytes);
    expect(out.length).toBe(30);
    for (const s of out) expect(s.summary).toMatch(/trimmed to \d+ of 500 rows/);
  });

  it('counts multi-byte text in bytes and reserves room for the conversation', () => {
    const out = limitSnapshots([snap(200, '€'.repeat(150))], 150 * 1024);
    expect(utf8Bytes(JSON.stringify(out))).toBeLessThanOrEqual(CHAT_LIMITS.requestBytes - 150 * 1024);
  });
});

describe('appendTurns', () => {
  it('clips long answers so the next request still validates', () => {
    const history = appendTurns([], 'q', 'a'.repeat(9_000));
    expect(history[1]!.content.length).toBe(CHAT_LIMITS.turnChars);
    expect(() => validateChatRequest({ question: 'next', history, context: [] })).not.toThrow();
  });

  it('keeps only the last 10 turns, starting with a user turn', () => {
    let h = appendTurns([], 'q0', 'a0');
    for (let i = 1; i < 8; i++) h = appendTurns(h, `q${i}`, `a${i}`);
    expect(h).toHaveLength(10);
    expect(h[0]).toEqual({ role: 'user', content: 'q3' });
    expect(() => validateChatRequest({ question: 'next', history: h, context: [] })).not.toThrow();
  });

  it('measures conversation bytes', () => {
    expect(conversationBytes('ab', [{ role: 'user', content: '€' }])).toBe(2 + 3 + 32);
  });
});

describe('snapshot builders', () => {
  it('kpi uses the label as title and column', () => {
    expect(kpiSnapshot({ label: 'Open AR', title: 'Heading', text: '$7.19M' })).toEqual({ widget: 'dbx-kpi', title: 'Open AR', columns: ['Open AR'], rows: [['$7.19M']] });
    expect(kpiSnapshot({ title: 'Heading', text: '1' }).title).toBe('Heading');
  });

  it('chart lists points', () => {
    const s = chartSnapshot({ title: 'Top', type: 'bar', xLabel: 'Customer', yLabel: 'Balance', points: [{ label: 'A', text: '$1' }] });
    expect(s).toMatchObject({ widget: 'dbx-chart', title: 'Top', columns: ['Customer', 'Balance'], rows: [['A', '$1']] });
    expect(s.summary).toBe('bar chart, 1 point.');
  });

  it('table describes the rows loaded, sort and filters with labels', () => {
    const s = tableSnapshot({
      title: 'Invoices',
      columns: ['Status'],
      rows: [['Open'], ['Overdue']],
      hasMore: true,
      total: 40,
      sort: { column: 'status', dir: 'desc' },
      filters: [{ column: 'status', op: 'in', value: ['Open', 'Overdue'] }, { column: 'due', op: 'is_null' }],
      label: (c) => (c === 'status' ? 'Status' : c),
    });
    expect(s.summary).toBe(
      'Rows 1–2 shown; 38 more of 40 load as the list scrolls. Sorted by Status descending. Filtered: Status in (Open, Overdue); due is empty.',
    );
    expect(tableSnapshot({ columns: [], rows: [['x']], hasMore: true }).summary).toBe('Rows 1–1 shown; more rows load as the list scrolls.');
    // At the list's row limit the other rows still exist, though scrolling won't load them.
    expect(tableSnapshot({ columns: [], rows: [['x'], ['y']], hasMore: false, limited: true, total: 70_510 }).summary).toBe('Rows 1–2 shown; 70,508 more of 70,510 match but are not shown (the list stops at 2 rows).');
    expect(tableSnapshot({ columns: [], rows: [], hasMore: false }).summary).toBe('No rows shown.');
  });

  it('invoice detail summarizes the header', () => {
    const s = invoiceSnapshot({ title: 'Invoice INV-1', fields: [['Customer', 'Acme'], ['Total', '$5']], lineColumns: ['Item'], lines: [['Widget']] });
    expect(s.summary).toBe('Customer: Acme; Total: $5. 1 line item below.');
  });

  it('empty snapshot carries the message the user sees', () => {
    expect(emptySnapshot('dbx-chart', 'T', 'No data')).toEqual({ widget: 'dbx-chart', title: 'T', summary: 'No data', columns: [], rows: [] });
  });
});

describe('client.chat', () => {
  it('posts the request to /chat', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ answer: 'ok' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const client = createClient({ endpoint: '/api/dbx', fetch });
    const req = { question: 'q', history: [], context: [] };
    await expect(client.chat!(req)).resolves.toEqual({ answer: 'ok' });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/dbx/chat');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual(req);
  });

  it('maps server errors to DbxError', async () => {
    const client = createClient({ fetch: async () => new Response(JSON.stringify({ error: 'Chat unavailable', code: 'CHAT_UNAVAILABLE' }), { status: 503 }) });
    const err = await client.chat!({ question: 'q', history: [], context: [] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DbxError);
    expect(err).toMatchObject({ status: 503, code: 'CHAT_UNAVAILABLE' });
  });
});

describe('chatAvailability', () => {
  const health = (chat?: object) => ({ ok: true, mode: 'databricks' as const, sources: [], ...(chat ? { chat } : {}) });
  it.each([
    ['available', health({ available: true }), true, { available: true }],
    ['mock', health({ available: false, reason: 'mock' }), true, { available: false, message: CHAT_MESSAGES.mock, retry: false }],
    ['disabled', health({ available: false, reason: 'disabled' }), true, { available: false, message: CHAT_MESSAGES.disabled, retry: false }],
    ['no reason', health({ available: false }), true, { available: false, message: CHAT_MESSAGES.server, retry: false }],
    ['old server', health(), true, { available: false, message: CHAT_MESSAGES.server, retry: false }],
    ['health failed', null, true, { available: false, message: CHAT_MESSAGES.unreachable, retry: true }],
    ['client without chat', health({ available: true }), false, { available: false, message: CHAT_MESSAGES.client, retry: false }],
  ])('%s', (_n, h, hasChat, expected) => {
    expect(chatAvailability(h as never, hasChat as boolean)).toEqual(expected);
  });
});
