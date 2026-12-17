import { CHART_ALIAS, CHAT_LIMITS, CHAT_MESSAGES, CHAT_PAGE_ONLY_REPLY, DbxError, KPI_ALIAS, type ChatRequest, type ChatResponse, type DbxClient, type HealthInfo } from '@dbx-widgets/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DbxChat, type DbxChart, type DbxInvoiceDetail, type DbxKpi, type DbxTable } from '../src/index.js';
import { flush, installFetch, mount, result, shadow } from './helpers.js';

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const health = (chat?: HealthInfo['chat']): HealthInfo => ({ ok: true, mode: 'databricks', sources: [], ...(chat ? { chat } : {}) });

function fakeClient(opts: { health?: HealthInfo | Error; chat?: ((req: ChatRequest, signal?: AbortSignal) => Promise<ChatResponse>) | null } = {}) {
  const chat = vi.fn(opts.chat ?? (async () => ({ answer: 'ok' })));
  const client: DbxClient = {
    endpoint: '/api/dbx',
    query: vi.fn(),
    sources: vi.fn(),
    health: vi.fn(async () => {
      const h = opts.health ?? health({ available: true });
      if (h instanceof Error) throw h;
      return h;
    }),
    ...(opts.chat === null ? {} : { chat: (req: ChatRequest, o?: { signal?: AbortSignal }) => chat(req, o?.signal) }),
  };
  return { client, chat };
}

async function mountChat(client: DbxClient, attrs: Record<string, string> = {}): Promise<DbxChat> {
  const el = document.createElement('dbx-chat');
  el.client = client;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  document.body.append(el);
  await flush();
  return el;
}

const chatText = (el: Element) => (shadow(el).querySelector('.card')?.textContent ?? '').replace(/\s+/g, ' ').trim();
const messages = (el: Element) => [...shadow(el).querySelectorAll('.msg')].map((m) => [m.className.replace('msg ', ''), m.textContent]);

// ---------------------------------------------------------------- widget snapshots

describe('widget snapshots', () => {
  it('kpi reports its label and formatted value', async () => {
    installFetch(() => result([[KPI_ALIAS, 'DECIMAL']], [[7194669.22]]));
    const el = (await mount('dbx-kpi', { source: 'invoices', agg: 'sum', column: 'balance_due', label: 'Open AR', format: 'currency' })) as DbxKpi;
    expect(el.snapshot()).toEqual({ widget: 'dbx-kpi', title: 'Open AR', columns: ['Open AR'], rows: [['$7,194,669.22']] });
  });

  it('chart reports its points; an emptied chart reports the empty message', async () => {
    let rows: [string, number][] = [['Acme', 1200], ['Globex', 800]];
    installFetch(() => result([['customer', 'STRING'], [CHART_ALIAS, 'DOUBLE']], rows));
    const el = (await mount('dbx-chart', { source: 'invoices', x: 'customer', y: 'balance_due', agg: 'sum', heading: 'Overdue by customer', format: 'currency' })) as DbxChart;
    expect(el.snapshot()).toMatchObject({ widget: 'dbx-chart', title: 'Overdue by customer', columns: ['Customer', 'sum of balance_due'], rows: [['Acme', '$1,200.00'], ['Globex', '$800.00']] });
    rows = [];
    el.setAttribute('filters', '[{"column":"status","op":"=","value":"Nope"}]');
    await flush();
    expect(el.snapshot()).toEqual({ widget: 'dbx-chart', title: 'Overdue by customer', summary: 'No data', columns: [], rows: [] });
  });

  it('table reports the rows loaded with labels, sort and filters; then empty; then null on error', async () => {
    let mode: 'data' | 'empty' | 'error' = 'data';
    installFetch((spec) =>
      mode === 'error'
        ? { status: 500, body: { error: 'boom' } }
        : result([['invoice_number', 'STRING'], ['total_amount', 'DECIMAL']], mode === 'empty' ? [] : Array.from({ length: (spec.limit ?? 1) }, (_, i) => [`INV-${i}`, i * 10])),
    );
    const el = (await mount('dbx-table', {
      source: 'invoices',
      heading: 'Invoices',
      'page-size': '2',
      formats: 'total_amount:currency',
      'order-by': 'total_amount desc',
      filters: '[{"column":"status","op":"=","value":"Overdue"}]',
    })) as DbxTable;
    expect(el.snapshot()).toEqual({
      widget: 'dbx-table',
      title: 'Invoices',
      summary: 'Rows 1–2 shown; more rows load as the list scrolls. Sorted by Total amount descending. Filtered: Status = Overdue.',
      columns: ['Invoice number', 'Total amount'],
      rows: [['INV-0', '$0.00'], ['INV-1', '$10.00']],
    });
    mode = 'empty';
    el.setAttribute('filters', '[{"column":"status","op":"=","value":"Paid"}]');
    await flush(8);
    expect(el.snapshot()).toEqual({ widget: 'dbx-table', title: 'Invoices', summary: 'No data', columns: [], rows: [] });
    mode = 'error';
    await el.refresh();
    expect(el.snapshot()).toBeNull();
  });

  it('invoice list reports labelled columns as dbx-invoice-list', async () => {
    installFetch(() => result([['invoice_id', 'LONG'], ['invoice_number', 'STRING'], ['customer_name', 'STRING'], ['status', 'STRING']], [[1, 'INV-000001', 'Acme', 'Overdue']]));
    const el = await mount('dbx-invoice-list', { 'page-size': '5' });
    const snap = (el as DbxTable).snapshot()!;
    expect(snap.widget).toBe('dbx-invoice-list');
    expect(snap.rows[0]).toContain('Overdue');
    expect(snap.rows[0]).toContain('Acme');
  });

  it('invoice detail reports header fields and lines; with nothing selected, its prompt', async () => {
    installFetch((spec) =>
      spec.source === 'invoices'
        ? result([['invoice_id', 'LONG'], ['invoice_number', 'STRING'], ['customer_name', 'STRING'], ['status', 'STRING'], ['total_amount', 'DECIMAL'], ['balance_due', 'DECIMAL']], [[7, 'INV-000007', 'Acme', 'Open', 120, 120]])
        : result([['invoice_line_id', 'LONG'], ['description', 'STRING'], ['quantity', 'INT'], ['line_total', 'DECIMAL']], [[999999, 'Widget', 2, 120]]),
    );
    const el = (await mount('dbx-invoice-detail', {})) as DbxInvoiceDetail;
    expect(el.snapshot()).toEqual({ widget: 'dbx-invoice-detail', summary: 'Select an invoice to see its details', columns: [], rows: [] });
    el.setAttribute('invoice-id', '7');
    await flush();
    const snap = el.snapshot()!;
    expect(snap.title).toBe('Invoice INV-000007');
    expect(snap.summary).toContain('Invoice: INV-000007; Status: Open; Customer: Acme');
    expect(snap.summary).toContain('Total: $120.00');
    expect(snap.columns).not.toContain('Line ID');
    expect(snap.rows).toEqual([['Widget', '2', '$120.00']]);
  });
});

// ---------------------------------------------------------------- <dbx-chat>

describe('<dbx-chat>', () => {
  async function pageWithKpi() {
    installFetch(() => result([[KPI_ALIAS, 'DECIMAL']], [[42]]));
    await mount('dbx-kpi', { source: 'invoices', label: 'Invoices' });
  }

  it('fires a cancelable dbx-chat-ask first; when the page cancels, nothing is sent and the question stays', async () => {
    await pageWithKpi();
    const { client, chat } = fakeClient();
    const el = await mountChat(client);
    let allow = false;
    const seen: string[] = [];
    el.addEventListener('dbx-chat-ask', (e) => {
      seen.push((e as CustomEvent<{ question: string }>).detail.question);
      if (!allow) e.preventDefault();
    });
    const input = shadow(el).querySelector('textarea')!;
    input.value = 'Held back?';
    shadow(el).querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(seen).toEqual(['Held back?']);
    expect(chat).not.toHaveBeenCalled();
    expect(messages(el)).toEqual([]);
    expect(input.value).toBe('Held back?');
    allow = true;
    await el.ask(input.value);
    expect(chat).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('');
  });

  it('sends the page snapshots with the question and shows the answer as text', async () => {
    await pageWithKpi();
    const { client, chat } = fakeClient({ chat: async () => ({ answer: '<b>42</b> invoices' }) });
    const el = await mountChat(client, { heading: 'Ask' });
    expect(chatText(el)).toContain('Answers use data from 1 widget on this page.');
    await el.ask('How many invoices?');
    const [req] = chat.mock.calls[0]!;
    expect(req).toEqual({ question: 'How many invoices?', history: [], context: [{ widget: 'dbx-kpi', title: 'Invoices', columns: ['Invoices'], rows: [['42']] }] });
    expect(messages(el)).toEqual([
      ['user', 'How many invoices?'],
      ['assistant', '<b>42</b> invoices'],
    ]);
    expect(shadow(el).querySelector('.msg b')).toBeNull();
    expect(el.history).toEqual([
      { role: 'user', content: 'How many invoices?' },
      { role: 'assistant', content: '<b>42</b> invoices' },
    ]);
  });

  it('sends follow-ups with history, never including itself as a widget', async () => {
    const { client, chat } = fakeClient({ chat: async (req) => ({ answer: `a${req.history.length}` }) });
    const el = await mountChat(client);
    await el.ask('q1');
    await el.ask('q2');
    expect(chat.mock.calls[1]![0]).toMatchObject({ question: 'q2', history: [{ role: 'user', content: 'q1' }, { role: 'assistant', content: 'a0' }], context: [] });
  });

  it('keeps history valid after a very long answer, and caps it at 10 turns', async () => {
    const { client, chat } = fakeClient({ chat: async () => ({ answer: 'x'.repeat(9_000), truncated: true }) });
    const el = await mountChat(client);
    for (let i = 0; i < 7; i++) await el.ask(`q${i}`);
    expect(el.history).toHaveLength(10);
    expect(el.history[0]).toEqual({ role: 'user', content: 'q2' });
    expect(Math.max(...el.history.map((t) => t.content.length))).toBeLessThanOrEqual(4_000);
    expect(chat).toHaveBeenCalledTimes(7);
  });

  it('shows the fixed page-only reply verbatim', async () => {
    const { client } = fakeClient({ chat: async () => ({ answer: CHAT_PAGE_ONLY_REPLY, pageOnly: true }) });
    const el = await mountChat(client);
    await el.ask('Run a query for 2022 invoices');
    expect(messages(el).at(-1)).toEqual(['assistant', CHAT_PAGE_ONLY_REPLY]);
  });

  it('blocks a second send while pending; Cancel aborts and leaves history unchanged', async () => {
    let signal: AbortSignal | undefined;
    const { client, chat } = fakeClient({
      chat: (_req, s) =>
        new Promise((_r, reject) => {
          signal = s;
          s?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    });
    const el = await mountChat(client);
    const first = el.ask('slow');
    await flush(1);
    const input = shadow(el).querySelector('textarea')!;
    expect(input.disabled).toBe(true);
    await el.ask('second');
    expect(chat).toHaveBeenCalledTimes(1);
    const cancel = shadow(el).querySelector<HTMLButtonElement>('[data-action="cancel"]')!;
    expect(cancel.hidden).toBe(false);
    cancel.click();
    await first;
    expect(signal?.aborted).toBe(true);
    expect(messages(el).at(-1)).toEqual(['note', 'Cancelled.']);
    expect(el.history).toEqual([]);
    expect(input.disabled).toBe(false);
  });

  it('Clear during a pending request aborts it and leaves the conversation empty', async () => {
    let signal: AbortSignal | undefined;
    const { client } = fakeClient({
      chat: (_req, s) => new Promise((_r, reject) => ((signal = s), s?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))),
    });
    const el = await mountChat(client);
    const first = el.ask('slow');
    await flush(1);
    el.clear();
    await first;
    expect(signal?.aborted).toBe(true);
    expect(messages(el)).toEqual([]);
    expect(el.history).toEqual([]);
    expect(shadow(el).querySelector('textarea')!.disabled).toBe(false);
  });

  it('changing endpoint aborts a pending request', async () => {
    let signal: AbortSignal | undefined;
    const { client } = fakeClient({
      chat: (_req, s) => new Promise((_r, reject) => ((signal = s), s?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))),
    });
    const el = await mountChat(client);
    const first = el.ask('slow');
    await flush(1);
    el.setAttribute('endpoint', '/other');
    await first;
    await flush();
    expect(signal?.aborted).toBe(true);
    expect(shadow(el).querySelector('textarea')!.disabled).toBe(false);
  });

  it('drops a stale availability result when the client changes mid-check', async () => {
    let release!: () => void;
    const slow: DbxClient = {
      endpoint: '/slow',
      query: vi.fn(),
      sources: vi.fn(),
      health: vi.fn(() => new Promise<HealthInfo>((r) => (release = () => r(health({ available: true }))))),
      chat: vi.fn(async () => ({ answer: 'ok' })),
    };
    const { client: noChat } = fakeClient({ chat: null });
    const el = await mountChat(slow);
    expect(shadow(el).querySelector('textarea')).toBeNull();
    el.client = noChat;
    await flush();
    expect(shadow(el).querySelector('textarea')).toBeNull();
    release();
    await flush();
    // The slow client's "available" answer arrives last but belongs to the old client.
    expect(shadow(el).querySelector('textarea')).toBeNull();
    expect(slow.chat).not.toHaveBeenCalled();
  });

  it('re-checks availability when `client` is assigned after connecting', async () => {
    const { client: noChat } = fakeClient({ chat: null });
    const el = await mountChat(noChat);
    expect(shadow(el).querySelector('textarea')).toBeNull();
    const { client, chat } = fakeClient();
    el.client = client;
    await flush();
    expect(shadow(el).querySelector('textarea')).not.toBeNull();
    await el.ask('hello');
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it('aborts a pending request when removed from the page', async () => {
    let signal: AbortSignal | undefined;
    const { client } = fakeClient({ chat: (_req, s) => new Promise((_r, reject) => ((signal = s), s?.addEventListener('abort', () => reject(new DOMException('a', 'AbortError'))))) });
    const el = await mountChat(client);
    const p = el.ask('q');
    await flush(1);
    el.remove();
    await p;
    expect(signal?.aborted).toBe(true);
  });

  it('shows errors inline and does not record the failed turn', async () => {
    const { client } = fakeClient({ chat: async () => Promise.reject(new DbxError('The chat model is busy; try again shortly', 429, 'RATE_LIMITED')) });
    const el = await mountChat(client);
    await el.ask('q');
    expect(messages(el).at(-1)).toEqual(['error', 'The chat model is busy; try again shortly']);
    expect(el.history).toEqual([]);
  });

  it('does not record refused turns', async () => {
    const { client } = fakeClient({ chat: async () => ({ answer: "I can't help with that request.", refused: true }) });
    const el = await mountChat(client);
    await el.ask('q');
    expect(el.history).toEqual([]);
  });

  it('Clear empties the conversation', async () => {
    const { client } = fakeClient();
    const el = await mountChat(client);
    await el.ask('q');
    shadow(el).querySelector<HTMLButtonElement>('[data-action="clear"]')!.click();
    expect(el.history).toEqual([]);
    expect(messages(el)).toEqual([]);
  });

  it('reads widgets only inside `scope`', async () => {
    installFetch(() => result([[KPI_ALIAS, 'DECIMAL']], [[1]]));
    const box = document.createElement('section');
    box.id = 'scoped';
    document.body.append(box);
    const inside = document.createElement('dbx-kpi');
    inside.setAttribute('source', 'invoices');
    inside.setAttribute('label', 'Inside');
    box.append(inside);
    await mount('dbx-kpi', { source: 'invoices', label: 'Outside' });
    const { client } = fakeClient();
    const el = await mountChat(client, { scope: '#scoped' });
    expect(el.collectSnapshots().map((s) => s.title)).toEqual(['Inside']);
  });

  it('an invalid `scope` selector falls back to the whole document instead of breaking', async () => {
    installFetch(() => result([[KPI_ALIAS, 'DECIMAL']], [[1]]));
    await mount('dbx-kpi', { source: 'invoices', label: 'Anywhere' });
    const { client, chat } = fakeClient();
    const el = await mountChat(client, { scope: '#1bad' });
    expect(el.collectSnapshots().map((s) => s.title)).toEqual(['Anywhere']);
    await el.ask('hi');
    expect(chat).toHaveBeenCalledTimes(1);
    expect(messages(el).at(-1)).toEqual(['assistant', 'ok']);
  });

  it('trims a large page before sending', async () => {
    const { client, chat } = fakeClient();
    const el = await mountChat(client);
    vi.spyOn(el, 'collectChatData').mockResolvedValue(
      Array.from({ length: 30 }, () => ({ snapshot: { widget: 'dbx-table', columns: ['a'], rows: Array.from({ length: 2000 }, (_, i) => [`customer name ${i} `.repeat(6)]) } })),
    );
    await el.ask('q');
    const body = JSON.stringify(chat.mock.calls[0]![0]);
    expect(new TextEncoder().encode(body).length).toBeLessThan(CHAT_LIMITS.requestBytes);
    expect(new TextEncoder().encode(body).length).toBeGreaterThan(CHAT_LIMITS.contextBytes / 2);
  });

  it.each([
    ['mock mode', { health: health({ available: false, reason: 'mock' }) }, CHAT_MESSAGES.mock],
    ['turned off', { health: health({ available: false, reason: 'disabled' }) }, CHAT_MESSAGES.disabled],
    ['no reason', { health: health({ available: false }) }, CHAT_MESSAGES.server],
    ['older server', { health: health() }, CHAT_MESSAGES.server],
    ['client without chat', { chat: null }, CHAT_MESSAGES.client],
  ] as const)('is unavailable: %s', async (_name, opts, message) => {
    const { client, chat } = fakeClient(opts as Parameters<typeof fakeClient>[0]);
    const el = await mountChat(client);
    expect(chatText(el)).toContain(message);
    expect(shadow(el).querySelector('textarea')).toBeNull();
    await el.ask('q');
    expect(chat).not.toHaveBeenCalled();
  });

  it('offers Retry when the health check fails, and recovers', async () => {
    const h = { current: new Error('offline') as HealthInfo | Error };
    const client: DbxClient = { endpoint: '/x', query: vi.fn(), sources: vi.fn(), health: vi.fn(async () => { if (h.current instanceof Error) throw h.current; return h.current; }), chat: vi.fn(async () => ({ answer: 'ok' })) };
    const el = await mountChat(client);
    expect(chatText(el)).toContain(CHAT_MESSAGES.unreachable);
    h.current = health({ available: true });
    shadow(el).querySelector<HTMLButtonElement>('[data-action="retry"]')!.click();
    await flush();
    expect(shadow(el).querySelector('textarea')).not.toBeNull();
  });

  it('Enter submits, Shift+Enter does not', async () => {
    const { client, chat } = fakeClient();
    const el = await mountChat(client);
    const input = shadow(el).querySelector('textarea')!;
    input.value = 'line one';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true }));
    await flush();
    expect(chat).not.toHaveBeenCalled();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await flush();
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it('is exported and registered', () => {
    expect(customElements.get('dbx-chat')).toBe(DbxChat);
  });
});
