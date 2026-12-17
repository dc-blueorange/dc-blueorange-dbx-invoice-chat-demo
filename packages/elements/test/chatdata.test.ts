import type { ChatRequest, ChatResponse, DbxClient, HealthInfo, QuerySpec } from '@dbx-widgets/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DbxChat, DbxPicker } from '../src/index.js';
import '../src/index.js';
import { flush, installFetch, mount, result, shadow } from './helpers.js';

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

/** A fake `invoices` source of `total` rows that honours limit, offset and COUNT(*). */
function invoices(total: number, opts: { failRows?: () => boolean } = {}) {
  return installFetch((spec: QuerySpec) => {
    if (spec.aggregates) return result([['n', 'LONG']], [[total]]);
    if (opts.failRows?.() && (spec.limit ?? 0) > 3) return { status: 500, body: { error: 'boom' } };
    const offset = spec.offset ?? 0;
    const n = Math.max(0, Math.min(spec.limit ?? total, total - offset));
    return result(
      [['invoice_id', 'LONG'], ['invoice_number', 'STRING'], ['customer_name', 'STRING'], ['status', 'STRING']],
      Array.from({ length: n }, (_, k) => [offset + k, `INV-${offset + k}`, 'Acme', 'Open']),
    );
  });
}

function chatClient() {
  const chat = vi.fn(async (_req: ChatRequest): Promise<ChatResponse> => ({ answer: 'ok' }));
  const client: DbxClient = {
    endpoint: '/api/dbx',
    query: vi.fn(),
    sources: vi.fn(),
    health: vi.fn(async (): Promise<HealthInfo> => ({ ok: true, mode: 'databricks', sources: [], chat: { available: true } })),
    chat: (req) => chat(req),
  };
  return { client, chat };
}

async function mountChat(client: DbxClient): Promise<DbxChat> {
  const el = document.createElement('dbx-chat');
  el.client = client;
  document.body.append(el);
  await flush();
  return el;
}

const note = (el: Element) => shadow(el).querySelector('.note')?.textContent ?? '';
const moreButton = (el: Element) => shadow(el).querySelector<HTMLButtonElement>('[data-action="more"]')!;

describe('<dbx-chat> with scrolling lists', () => {
  it('sends the first 20 batches of a list, says how much of it, and fetches 20 more on request', async () => {
    const { specs } = invoices(100);
    await mount('dbx-invoice-list', { heading: 'All invoices', 'page-size': '2' });
    const { client, chat } = chatClient();
    const el = await mountChat(client);
    expect(moreButton(el).hidden).toBe(true);

    await el.ask('how many?');
    const table = chat.mock.calls[0]![0].context.find((s) => s.widget === 'dbx-invoice-list')!;
    expect(table.rows).toHaveLength(40);
    expect(table.summary).toMatch(/^Rows 1–40 of 100 provided/);
    expect(note(el)).toBe('Answers use data from 1 widget on this page. All invoices: 40 of 100 rows.');
    expect(moreButton(el).hidden).toBe(false);
    // The list and the chat share one cache: nothing is re-fetched for the next question.
    const before = specs.length;
    await el.ask('again');
    expect(specs.length).toBe(before);

    await el.fetchMore();
    expect(el.pages).toBe(40);
    expect(note(el)).toBe('Answers use data from 1 widget on this page. All invoices: 80 of 100 rows.');
    await el.fetchMore();
    expect(note(el)).toBe('Answers use data from 1 widget on this page.');
    expect(moreButton(el).hidden).toBe(true);
    await el.ask('all?');
    const all = chat.mock.calls[2]![0].context[0]!;
    expect(all.rows).toHaveLength(100);
    expect(all.summary).toMatch(/^All 100 rows provided\./);
  });

  it('a small table is sent whole, with no fetch-more offer', async () => {
    invoices(7);
    await mount('dbx-invoice-list', { heading: 'Invoices', 'page-size': '2' });
    const { client, chat } = chatClient();
    const el = await mountChat(client);
    await el.ask('q');
    expect(chat.mock.calls[0]![0].context[0]!.rows).toHaveLength(7);
    expect(moreButton(el).hidden).toBe(true);
  });

  it('falls back to the rows on screen when fetching the chat rows fails', async () => {
    let fail = false;
    invoices(100, { failRows: () => fail });
    await mount('dbx-invoice-list', { heading: 'Invoices', 'page-size': '2' });
    fail = true;
    const { client, chat } = chatClient();
    const el = await mountChat(client);
    await el.ask('q');
    const sent = chat.mock.calls[0]![0].context[0]!;
    expect(sent.rows).toHaveLength(2);
    expect(sent.summary).toMatch(/^Rows 1–2 shown/);
  });

  it('focusing the question box prefetches and shows the coverage', async () => {
    invoices(100);
    await mount('dbx-invoice-list', { heading: 'Invoices', 'page-size': '2' });
    const { client } = chatClient();
    const el = await mountChat(client);
    shadow(el).querySelector('textarea')!.dispatchEvent(new FocusEvent('focus'));
    await flush();
    expect(note(el)).toBe('Answers use data from 1 widget on this page. Invoices: 40 of 100 rows.');
  });

  it('Clear goes back to 20 batches', async () => {
    invoices(100);
    await mount('dbx-invoice-list', { 'page-size': '2' });
    const { client } = chatClient();
    const el = await mountChat(client);
    await el.fetchMore();
    expect(el.pages).toBe(40);
    el.clear();
    expect(el.pages).toBe(20);
  });
});

describe('review fixes', () => {
  it('a refreshed table re-fetches its chat rows instead of answering from the old ones', async () => {
    const { specs } = invoices(100);
    const list = await mount('dbx-invoice-list', { 'page-size': '2' });
    const { client } = chatClient();
    const el = await mountChat(client);
    await el.ask('q');
    const before = specs.filter((s) => !s.aggregates && (s.limit ?? 0) > 3).length;
    await list.refresh();
    await el.ask('q2');
    expect(specs.filter((s) => !s.aggregates && (s.limit ?? 0) > 3).length).toBe(before + 1);
  });

  it('a list scrolled past the first 20 batches sends every row it has loaded', async () => {
    invoices(100);
    const list = await mount('dbx-invoice-list', { heading: 'Invoices', 'page-size': '2' });
    for (let i = 0; i < 29; i++) await list.loadMore();
    expect(list.snapshot()!.rows).toHaveLength(60);
    const { client, chat } = chatClient();
    const el = await mountChat(client);
    await el.ask('what is on screen?');
    const sent = chat.mock.calls[0]![0].context[0]!;
    expect(sent.rows).toHaveLength(60);
    expect(sent.rows.at(-1)![0]).toBe('INV-59');
    expect(sent.summary).toMatch(/^Rows 1–60 of 100 provided.*The list on screen has loaded rows 1–60\./);
  });

  it('a picker that failed to reload reports no selection, even after `value` changes', async () => {
    let fail = false;
    installFetch((spec) => (fail ? { status: 500, body: { error: 'boom' } } : result([['customer_id', 'LONG'], ['customer_name', 'STRING']], [[1, 'Acme'], [2, 'Globex']].slice(spec.offset ?? 0))));
    const picker = (await mount('dbx-picker', { source: 'customers', 'value-column': 'customer_id', 'label-column': 'customer_name' })) as DbxPicker;
    await flush();
    fail = true;
    picker.setAttribute('filters', '[{"column":"customer_id","op":">","value":0}]');
    await flush();
    picker.value = '1';
    await flush();
    expect(picker.snapshot()).toBeNull();
    expect(picker.selected).toBeNull();
  });
});

describe('second review fixes', () => {
  const chunkQueries = (specs: QuerySpec[]) => specs.filter((s) => !s.aggregates && s.offset !== undefined && (s.limit ?? 0) > 3).length;

  it('scrolling the list keeps the chat rows cached (no re-fetch on the next question)', async () => {
    const { specs } = invoices(100);
    const list = await mount('dbx-invoice-list', { 'page-size': '2' });
    const { client } = chatClient();
    const el = await mountChat(client);
    await el.ask('q');
    const before = chunkQueries(specs);
    await list.loadMore();
    await el.ask('q2');
    expect(chunkQueries(specs)).toBe(before);
  });

  it('a different client on the table reloads the list through it, then re-fetches the chat rows', async () => {
    const { specs, urls } = invoices(100);
    const list = await mount('dbx-invoice-list', { 'page-size': '2' });
    const { client } = chatClient();
    const el = await mountChat(client);
    await el.ask('q');
    const before = chunkQueries(specs);
    const { createClient } = await import('../src/index.js');
    list.client = createClient({ endpoint: '/api/other' });
    const sent = urls.length;
    await el.ask('q2');
    expect(chunkQueries(specs)).toBe(before + 1);
    // The list itself reloaded through the new client (its rows and the chat's come from one place).
    expect(urls.slice(sent).every((u) => u.startsWith('/api/other'))).toBe(true);
    expect(specs.slice(sent).some((x) => !x.aggregates && x.offset === 0 && x.limit === 3)).toBe(true);
  });
});

describe('third review fixes', () => {
  it('the rows on screen are the first rows the chat gets, even where rows tie on the sort', async () => {
    // Every invoice shares a date: a query sorted only by it returns them newest-id first, one with
    // tie-breakers by id ascending. The list and the chat both use the tie-broken order.
    installFetch((spec: QuerySpec) => {
      if (spec.aggregates) return result([['n', 'LONG']], [[10]]);
      const ids = Array.from({ length: 10 }, (_, i) => i);
      const ordered = (spec.orderBy?.length ?? 0) > 1 ? ids : [...ids].reverse();
      const offset = spec.offset ?? 0;
      const page = ordered.slice(offset, offset + (spec.limit ?? 10));
      return result([['invoice_id', 'LONG'], ['invoice_number', 'STRING'], ['customer_name', 'STRING'], ['status', 'STRING']], page.map((i) => [i, `INV-${i}`, 'Acme', 'Open']));
    });
    const list = await mount('dbx-invoice-list', { heading: 'Invoices', 'page-size': '2' });
    const { client, chat } = chatClient();
    const el = await mountChat(client);
    await el.ask('what is the first row on screen?');
    const ctx = chat.mock.calls[0]![0].context;
    expect(ctx.map((s) => s.title)).toEqual(['Invoices']);
    expect(ctx[0]!.rows.slice(0, 2)).toEqual(list.snapshot()!.rows);
    expect(ctx[0]!.rows[0]![0]).toBe('INV-0');
  });

  it('a failed fetch shows in the note and Fetch more retries', async () => {
    let fail = false;
    invoices(100, { failRows: () => fail });
    await mount('dbx-invoice-list', { heading: 'Invoices', 'page-size': '2' });
    fail = true;
    const { client } = chatClient();
    const el = await mountChat(client);
    await el.ask('q');
    expect(note(el)).toBe("Answers use data from 1 widget on this page. Invoices: on-screen rows only (couldn't load more).");
    expect(moreButton(el).hidden).toBe(false);
    fail = false;
    await el.fetchMore();
    expect(note(el)).toBe('Answers use data from 1 widget on this page. Invoices: 80 of 100 rows.');
  });
});

describe('fourth review fixes', () => {
  it('a table reports nothing to the chat while it reloads, so old rows never go out under new filters', async () => {
    let release!: () => void;
    let gate: Promise<void> | null = null;
    installFetch(async (spec: QuerySpec) => {
      if (gate) await gate;
      const customer = spec.filters?.find((f) => f.column === 'customer_id')?.value ?? 'A';
      if (spec.aggregates) return result([['n', 'LONG']], [[3]]);
      return result([['payment_id', 'LONG'], ['customer', 'STRING']], [1, 2, 3].slice(spec.offset ?? 0, (spec.offset ?? 0) + (spec.limit ?? 3)).map((i) => [i, `${customer}`]));
    });
    const table = await mount('dbx-table', { heading: 'Payments', source: 'payments', 'page-size': '10', filters: '[{"column":"customer_id","op":"=","value":"A"}]' });
    expect(table.snapshot()?.rows[0]).toEqual(['1', 'A']);
    gate = new Promise((r) => (release = () => r()));
    table.setAttribute('filters', '[{"column":"customer_id","op":"=","value":"B"}]');
    // Pending (scheduled) and then in flight: nothing is reported.
    expect(table.snapshot()).toBeNull();
    await flush();
    expect(table.snapshot()).toBeNull();
    const { client, chat } = chatClient();
    const el = await mountChat(client);
    await el.ask('whose payments?');
    expect(chat.mock.calls[0]![0].context.some((s) => s.title?.startsWith('Payments'))).toBe(false);
    gate = null;
    release();
    await flush();
    expect(table.snapshot()?.rows[0]).toEqual(['1', 'B']);
  });
});

describe('<dbx-picker>', () => {
  const customers = (n: number) =>
    installFetch((spec) => {
      const offset = spec.offset ?? 0;
      const count = Math.max(0, Math.min(spec.limit ?? n, n - offset));
      // Two customers share a name, to check they stay distinguishable.
      return result([['customer_id', 'LONG'], ['customer_name', 'STRING']], Array.from({ length: count }, (_, k) => [offset + k + 1, offset + k < 2 ? 'Same Name' : `Customer ${String(offset + k).padStart(4, '0')}`]));
    });

  it('loads every option in chunks, sorted by label, and disambiguates duplicate labels', async () => {
    const { specs } = customers(663);
    const el = (await mount('dbx-picker', { heading: 'Customer', source: 'customers', 'value-column': 'customer_id', 'label-column': 'customer_name' })) as DbxPicker;
    await flush();
    expect(el.options).toHaveLength(663);
    expect(specs[0]).toMatchObject({ source: 'customers', select: ['customer_id', 'customer_name'], orderBy: [{ column: 'customer_name', dir: 'asc' }, { column: 'customer_id', dir: 'asc' }], offset: 0 });
    expect(specs.map((s) => s.offset)).toEqual([0, 500]);
    expect(el.options.slice(0, 2).map((o) => o.label)).toEqual(['Same Name (1)', 'Same Name (2)']);
    expect(shadow(el).querySelectorAll('option')).toHaveLength(664);
  });

  it('search narrows the list; choosing sets value and emits dbx-change; the chat sees the selection', async () => {
    customers(30);
    const el = (await mount('dbx-picker', { heading: 'Customer', source: 'customers', 'value-column': 'customer_id', 'label-column': 'customer_name' })) as DbxPicker;
    await flush();
    const search = shadow(el).querySelector('input')!;
    search.value = 'customer 0012';
    search.dispatchEvent(new Event('input'));
    const select = shadow(el).querySelector('select')!;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Choose…', 'Customer 0012']);
    const changes: unknown[] = [];
    el.addEventListener('dbx-change', (e) => changes.push((e as CustomEvent).detail));
    select.value = '13';
    select.dispatchEvent(new Event('change'));
    expect(changes).toEqual([{ value: 13, label: 'Customer 0012' }]);
    expect(el.value).toBe('13');
    expect(el.snapshot()).toEqual({ widget: 'dbx-picker', title: 'Customer', summary: 'Selected: Customer 0012.', columns: [], rows: [] });
  });

  it('setting value selects without emitting or re-querying', async () => {
    const { specs } = customers(5);
    const el = (await mount('dbx-picker', { source: 'customers', 'value-column': 'customer_id', 'label-column': 'customer_name' })) as DbxPicker;
    await flush();
    const n = specs.length;
    const changes: unknown[] = [];
    el.addEventListener('dbx-change', (e) => changes.push(e));
    el.value = '4';
    await flush();
    expect(shadow(el).querySelector('select')!.value).toBe('4');
    expect(el.selected?.label).toBe('Customer 0003');
    expect(changes).toEqual([]);
    expect(specs.length).toBe(n);
  });
});

describe('fifth review fixes', () => {
  it('sorting while the chat rows load describes the list now on screen, not the one sorted away from', async () => {
    let release!: () => void;
    let gate: Promise<void> | null = null;
    installFetch(async (spec: QuerySpec) => {
      if (spec.aggregates) return result([['n', 'LONG']], [[100]]);
      // Hold the chat fetch (the list asks for a batch plus one row).
      if (gate && (spec.limit ?? 0) > 3) await gate;
      const offset = spec.offset ?? 0;
      const n = Math.max(0, Math.min(spec.limit ?? 100, 100 - offset));
      return result(
        [['invoice_id', 'LONG'], ['invoice_number', 'STRING'], ['customer_name', 'STRING'], ['status', 'STRING']],
        Array.from({ length: n }, (_, k) => [offset + k, `INV-${offset + k}`, 'Acme', 'Open']),
      );
    });
    const list = await mount('dbx-invoice-list', { heading: 'Invoices', 'page-size': '2' });
    gate = new Promise((r) => (release = () => r()));
    const pending = list.chatData(20);
    await flush();
    shadow(list).querySelector<HTMLButtonElement>('th button[data-column="invoice_number"]')!.click();
    await flush(8);
    expect(list.tableState.sort).toEqual({ column: 'invoice_number', dir: 'asc' });
    gate = null;
    release();
    const d = (await pending)!;
    expect(d.snapshot.rows).toHaveLength(40);
    expect(d.snapshot.summary).toContain('The list on screen has loaded rows 1–2.');
    expect(d.snapshot.summary).toMatch(/Sorted by Invoice #? ?\w* ?ascending\./);
  });
});

describe('sixth review fixes', () => {
  it('a value not among the loaded options is still selected, listed, and told to the chat', async () => {
    installFetch((spec) => {
      const offset = spec.offset ?? 0;
      const count = Math.max(0, Math.min(spec.limit ?? 5, 5 - offset));
      return result([['customer_id', 'LONG'], ['customer_name', 'STRING']], Array.from({ length: count }, (_, k) => [offset + k + 1, `Customer ${offset + k + 1}`]));
    });
    const el = (await mount('dbx-picker', { heading: 'Customer', source: 'customers', 'value-column': 'customer_id', 'label-column': 'customer_name', value: '6001' })) as DbxPicker;
    await flush();
    expect(el.selected).toEqual({ value: '6001', label: '6001 (not in the list)' });
    const select = shadow(el).querySelector('select')!;
    expect(select.value).toBe('6001');
    expect([...select.options].map((o) => o.textContent)).toEqual(['Choose…', '6001 (not in the list)', 'Customer 1', 'Customer 2', 'Customer 3', 'Customer 4', 'Customer 5']);
    expect(el.snapshot()?.summary).toBe('Selected: 6001 (not in the list).');
    // A listed value still uses its label.
    el.value = '2';
    await flush();
    expect(el.snapshot()?.summary).toBe('Selected: Customer 2.');
    expect([...select.options]).toHaveLength(6);
  });
});

describe('seventh review fixes', () => {
  it('Clear resets the note: it described the old conversation\'s data', async () => {
    invoices(100);
    await mount('dbx-invoice-list', { heading: 'Invoices', 'page-size': '2' });
    const { client } = chatClient();
    const el = await mountChat(client);
    await el.ask('q');
    expect(note(el)).toBe('Answers use data from 1 widget on this page. Invoices: 40 of 100 rows.');
    el.clear();
    expect(note(el)).toBe('Answers use data from 1 widget on this page.');
  });

  it('a chat fetch that fails after the list sorted falls back to the rows on screen now', async () => {
    let release!: () => void;
    let gate: Promise<void> | null = null;
    installFetch(async (spec: QuerySpec) => {
      if (spec.aggregates) return result([['n', 'LONG']], [[100]]);
      if (gate && (spec.limit ?? 0) > 3) {
        await gate;
        return { status: 500, body: { error: 'boom' } };
      }
      const offset = spec.offset ?? 0;
      const n = Math.max(0, Math.min(spec.limit ?? 100, 100 - offset));
      const ids = Array.from({ length: n }, (_, k) => offset + k);
      // Sorted by invoice number descending, the list starts from the other end.
      const desc = spec.orderBy?.[0]?.column === 'invoice_number' && spec.orderBy[0].dir === 'desc';
      return result(
        [['invoice_id', 'LONG'], ['invoice_number', 'STRING'], ['customer_name', 'STRING'], ['status', 'STRING']],
        ids.map((i) => (desc ? 99 - i : i)).map((i) => [i, `INV-${i}`, 'Acme', 'Open']),
      );
    });
    const list = await mount('dbx-invoice-list', { heading: 'Invoices', 'page-size': '2' });
    gate = new Promise((r) => (release = () => r()));
    const pending = list.chatData(20);
    await flush();
    gate = null;
    const header = () => shadow(list).querySelector<HTMLButtonElement>('th button[data-column="invoice_number"]')!;
    header().click();
    await flush(8);
    header().click();
    await flush(8);
    expect(list.snapshot()?.rows.map((r) => r[0])).toEqual(['INV-99', 'INV-98']);
    gate = new Promise((r) => r()); // the held chat fetch now fails
    release();
    const d = (await pending)!;
    expect(d.coverage?.failed).toBe(true);
    expect(d.snapshot.rows.map((r) => r[0])).toEqual(['INV-99', 'INV-98']);
  });

  it('a chart with exactly its limit of categories is not described as partial', async () => {
    const cats = (n: number) => result([['status', 'STRING'], ['dbx_value', 'DECIMAL']], Array.from({ length: n }, (_, i) => [`S${i}`, 10 - i]));
    let n = 5;
    installFetch((spec: QuerySpec) => {
      const all = cats(n);
      return { ...all, rows: all.rows.slice(0, spec.limit) };
    });
    const chart = await mount('dbx-chart', { heading: 'By status', source: 's', type: 'bar', x: 'status', y: 'amt', agg: 'sum', limit: '5' });
    expect(chart.snapshot()?.rows).toHaveLength(5);
    expect(chart.snapshot()?.summary).not.toContain('Shows only');
    n = 7;
    await chart.refresh();
    await flush();
    expect(chart.snapshot()?.rows).toHaveLength(5);
    expect(chart.snapshot()?.summary).toContain('Shows only the top 5 by value');
  });
});
