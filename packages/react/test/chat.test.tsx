import {
  CHART_ALIAS,
  CHAT_LIMITS,
  CHAT_MESSAGES,
  CHAT_PAGE_ONLY_REPLY,
  DbxError,
  KPI_ALIAS,
  type ChatRequest,
  type ChatResponse,
  type DbxClient,
  type HealthInfo,
  type QueryResult,
  type QuerySpec,
  type WidgetSnapshot,
} from '@dbx-widgets/core';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DbxChart, DbxChat, DbxInvoiceDetail, DbxInvoiceList, DbxKpi, DbxProvider, DbxTable, useDbxSnapshots } from '../src/index.js';

afterEach(() => cleanup());

const result = (columns: [string, string][], rows: QueryResult['rows']): QueryResult => ({ columns: columns.map(([name, type]) => ({ name, type })), rows, truncated: false });
const health = (chat?: HealthInfo['chat']): HealthInfo => ({ ok: true, mode: 'databricks', sources: [], ...(chat ? { chat } : {}) });

function makeClient(opts: {
  query?: (spec: QuerySpec) => QueryResult | Promise<QueryResult>;
  health?: () => Promise<HealthInfo>;
  chat?: ((req: ChatRequest, signal?: AbortSignal) => Promise<ChatResponse>) | null;
} = {}) {
  const chat = vi.fn<(req: ChatRequest, signal?: AbortSignal) => Promise<ChatResponse>>(opts.chat ?? (async () => ({ answer: "ok" })));
  const client: DbxClient = {
    endpoint: '/api/dbx',
    query: vi.fn(async (spec: QuerySpec) => (opts.query ? opts.query(spec) : result([[KPI_ALIAS, 'LONG']], [[1]]))),
    sources: vi.fn(),
    health: vi.fn(opts.health ?? (async () => health({ available: true }))),
    ...(opts.chat === null ? {} : { chat: (req: ChatRequest, o?: { signal?: AbortSignal }) => chat(req, o?.signal) }),
  };
  return { client, chat };
}

const hist = (chat: ReturnType<typeof makeClient>["chat"], i: number) => chat.mock.calls[i]![0].history ?? [];

/** Exposes the provider's current snapshots to the test. */
let readSnapshots: () => WidgetSnapshot[] = () => [];
function Probe() {
  readSnapshots = useDbxSnapshots();
  return null;
}

async function ask(text: string) {
  const box = await screen.findByRole('textbox', { name: 'Question about the data on this page' });
  fireEvent.change(box, { target: { value: text } });
  await act(async () => {
    fireEvent.submit(box.closest('form')!);
  });
}

describe('component snapshots', () => {
  it('kpi, chart, table, invoice list and detail register what they display', async () => {
    const { client } = makeClient({
      query: (spec) => {
        if (spec.aggregates && !spec.groupBy) return result([[KPI_ALIAS, 'DECIMAL']], [[1234.5]]);
        if (spec.groupBy) return result([['customer', 'STRING'], [CHART_ALIAS, 'DOUBLE']], [['Acme', 10]]);
        if (spec.source === 'invoice_lines') return result([['invoice_line_id', 'LONG'], ['description', 'STRING'], ['line_total', 'DECIMAL']], [[99, 'Widget', 5]]);
        if (spec.source === 'invoices' && spec.filters?.some((f) => f.column === 'invoice_id'))
          return result([['invoice_id', 'LONG'], ['invoice_number', 'STRING'], ['customer_name', 'STRING'], ['status', 'STRING'], ['total_amount', 'DECIMAL']], [[7, 'INV-7', 'Acme', 'Open', 5]]);
        return result([['invoice_id', 'LONG'], ['invoice_number', 'STRING'], ['customer_name', 'STRING'], ['status', 'STRING']], [[7, 'INV-7', 'Acme', 'Open']]);
      },
    });
    render(
      <DbxProvider client={client}>
        <Probe />
        <DbxKpi source="invoices" agg="sum" column="balance_due" label="Open AR" format="currency" />
        <DbxChart source="invoices" x="customer" y="balance_due" agg="sum" heading="By customer" format="currency" />
        <DbxTable source="payments" heading="Payments" pageSize={5} />
        <DbxInvoiceList heading="Invoices" />
        <DbxInvoiceDetail invoiceId={7} />
      </DbxProvider>,
    );
    await waitFor(() => expect(readSnapshots()).toHaveLength(5));
    const byWidget = Object.fromEntries(readSnapshots().map((s) => [s.widget, s]));
    expect(byWidget['dbx-kpi']).toEqual({ widget: 'dbx-kpi', title: 'Open AR', columns: ['Open AR'], rows: [['$1,234.50']] });
    expect(byWidget['dbx-chart']).toMatchObject({ title: 'By customer', columns: ['Customer', 'sum of balance_due'], rows: [['Acme', '$10.00']] });
    expect(byWidget['dbx-table']).toMatchObject({ title: 'Payments', summary: 'Rows 1–1 shown.' });
    expect(byWidget['dbx-invoice-list']!.rows[0]).toContain('Acme');
    expect(byWidget['dbx-invoice-detail']).toMatchObject({ title: 'Invoice INV-7', rows: [['Widget', '$5.00']] });
    expect(byWidget['dbx-invoice-detail']!.summary).toContain('Status: Open; Customer: Acme');
  });

  it('an emptied widget reports its empty message; an errored one unregisters; unmount unregisters', async () => {
    let mode: 'data' | 'empty' | 'error' = 'data';
    const { client } = makeClient({
      query: () => {
        if (mode === 'error') throw new DbxError('boom', 500);
        return result([['a', 'STRING']], mode === 'empty' ? [] : [['x']]);
      },
    });
    function Page() {
      const [filter, setFilter] = useState('one');
      const [shown, setShown] = useState(true);
      return (
        <DbxProvider client={client}>
          <Probe />
          <button onClick={() => setFilter((f) => f + '!')}>refilter</button>
          <button onClick={() => setShown(false)}>hide</button>
          {shown ? <DbxTable source="t" heading="T" filters={[{ column: 'a', op: '=', value: filter }]} /> : null}
        </DbxProvider>
      );
    }
    render(<Page />);
    await waitFor(() => expect(readSnapshots()[0]?.rows).toEqual([['x']]));
    mode = 'empty';
    fireEvent.click(screen.getByText('refilter'));
    await waitFor(() => expect(readSnapshots()).toEqual([{ widget: 'dbx-table', title: 'T', summary: 'No data', columns: [], rows: [] }]));
    mode = 'error';
    fireEvent.click(screen.getByText('refilter'));
    await waitFor(() => expect(readSnapshots()).toEqual([]));
    mode = 'data';
    fireEvent.click(screen.getByText('refilter'));
    await waitFor(() => expect(readSnapshots()).toHaveLength(1));
    fireEvent.click(screen.getByText('hide'));
    await waitFor(() => expect(readSnapshots()).toEqual([]));
  });
  it('reports nothing while a reload is in flight, so old rows are never paired with the new sort', async () => {
    let gate: Promise<void> | null = null;
    let open!: () => void;
    const { client } = makeClient({
      query: async (spec) => {
        if (gate) await gate;
        const start = spec.offset ?? 0;
        return result([['n', 'LONG']], [[start + 1], [start + 2], [start + 3]]);
      },
    });
    render(
      <DbxProvider client={client}>
        <Probe />
        <DbxTable source="t" heading="T" pageSize={2} />
      </DbxProvider>,
    );
    await waitFor(() => expect(readSnapshots()[0]?.rows).toEqual([['1'], ['2']]));
    gate = new Promise((r) => (open = r));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^N/ }));
    });
    // The old rows are still on screen, but the table now has a new sort: no snapshot until it loads.
    await waitFor(() => expect(readSnapshots()).toEqual([]));
    await act(async () => open());
    await waitFor(() => expect(readSnapshots()[0]?.summary).toContain('Sorted by N ascending'));
    expect(readSnapshots()[0]?.rows).toEqual([['1'], ['2']]);
  });
});

describe('DbxChat', () => {
  it('onBeforeAsk returning false holds the question back: nothing is sent and it stays in the box', async () => {
    const { client, chat } = makeClient({ query: () => result([[KPI_ALIAS, 'LONG']], [[42]]) });
    let allow = false;
    const before = vi.fn(() => allow);
    render(
      <DbxProvider client={client}>
        <DbxKpi source="invoices" label="Invoices" />
        <DbxChat heading="Ask" onBeforeAsk={before} />
      </DbxProvider>,
    );
    await screen.findByText('42');
    await ask('Held back?');
    expect(before).toHaveBeenCalledWith('Held back?');
    expect(chat).not.toHaveBeenCalled();
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Question about the data on this page' });
    expect(box.value).toBe('Held back?');
    allow = true;
    await act(async () => {
      fireEvent.submit(box.closest('form')!);
    });
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    expect(box.value).toBe('');
  });

  it('posts the provider snapshots and renders the answer as plain text', async () => {
    const { client, chat } = makeClient({ query: () => result([[KPI_ALIAS, 'LONG']], [[42]]), chat: async () => ({ answer: '<b>42</b> invoices' }) });
    render(
      <DbxProvider client={client}>
        <DbxKpi source="invoices" label="Invoices" />
        <DbxChat heading="Ask" />
      </DbxProvider>,
    );
    await screen.findByText('42');
    await ask('How many?');
    await screen.findByText('<b>42</b> invoices');
    expect(chat.mock.calls[0]![0]).toEqual({ question: 'How many?', history: [], context: [{ widget: 'dbx-kpi', title: 'Invoices', columns: ['Invoices'], rows: [['42']] }] });
    expect(document.querySelector('.dbx-msg b')).toBeNull();
    expect(screen.getByText('Answers use data from 1 widget on this page.')).toBeTruthy();
  });

  it('sends history on follow-ups, shows the page-only reply, and caps history', async () => {
    let n = 0;
    const { client, chat } = makeClient({ chat: async () => ({ answer: n++ === 0 ? CHAT_PAGE_ONLY_REPLY : 'x'.repeat(9_000), pageOnly: n === 1 }) });
    render(
      <DbxProvider client={client}>
        <DbxChat />
      </DbxProvider>,
    );
    await ask('Run a query for 2022');
    await screen.findByText(CHAT_PAGE_ONLY_REPLY);
    for (let i = 0; i < 6; i++) {
      await ask(`q${i}`);
      await waitFor(() => expect(chat).toHaveBeenCalledTimes(i + 2));
      await waitFor(() => expect(screen.getByRole('textbox')).not.toHaveProperty('disabled', true));
    }
    const last = hist(chat, chat.mock.calls.length - 1);
    expect(last).toHaveLength(10);
    expect(last[0]!.role).toBe('user');
    expect(Math.max(...last.map((t) => t.content.length))).toBeLessThanOrEqual(4_000);
    expect(hist(chat, 1)[1]).toEqual({ role: 'assistant', content: CHAT_PAGE_ONLY_REPLY });
  });

  it('blocks a second send while pending; Cancel aborts and records nothing', async () => {
    let signal: AbortSignal | undefined;
    const { client, chat } = makeClient({
      chat: (_req, s) => new Promise((_r, reject) => ((signal = s), s?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))),
    });
    render(
      <DbxProvider client={client}>
        <DbxChat />
      </DbxProvider>,
    );
    await ask('slow');
    expect(screen.getByRole('textbox')).toHaveProperty('disabled', true);
    await ask('second');
    expect(chat).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(screen.getByText('Cancel'));
    });
    await screen.findByText('Cancelled.');
    expect(signal?.aborted).toBe(true);
    await ask('after');
    expect(hist(chat, 1)).toEqual([]);
  });

  it('shows errors inline and does not record failed or refused turns', async () => {
    let call = 0;
    const { client, chat } = makeClient({
      chat: async () => {
        call++;
        if (call === 1) throw new DbxError('The chat model is busy; try again shortly', 429, 'RATE_LIMITED');
        if (call === 2) return { answer: "I can't help with that request.", refused: true };
        return { answer: 'ok' };
      },
    });
    render(
      <DbxProvider client={client}>
        <DbxChat />
      </DbxProvider>,
    );
    await ask('a');
    await screen.findByText('The chat model is busy; try again shortly');
    await ask('b');
    await screen.findByText("I can't help with that request.");
    await ask('c');
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(3));
    expect(hist(chat, 2)).toEqual([]);
  });

  it('Clear empties the conversation', async () => {
    const { client, chat } = makeClient();
    render(
      <DbxProvider client={client}>
        <DbxChat />
      </DbxProvider>,
    );
    await ask('a');
    await screen.findByText('ok');
    fireEvent.click(screen.getByText('Clear'));
    expect(screen.queryByText('ok')).toBeNull();
    await ask('b');
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
    expect(hist(chat, 1)).toEqual([]);
  });

  it('trims a large page before sending', async () => {
    const { client, chat } = makeClient({
      query: () => result([['name', 'STRING']], Array.from({ length: 500 }, (_, i) => [`customer name ${i} `.repeat(6)])),
    });
    render(
      <DbxProvider client={client}>
        {Array.from({ length: 30 }, (_, i) => (
          <DbxTable key={i} source={`s${i}`} pageSize={500} />
        ))}
        <DbxChat />
      </DbxProvider>,
    );
    await waitFor(() => expect(document.querySelectorAll('table')).toHaveLength(30));
    await ask('q');
    await waitFor(() => expect(chat).toHaveBeenCalled());
    const body = JSON.stringify(chat.mock.calls[0]![0]);
    expect(new TextEncoder().encode(body).length).toBeLessThan(CHAT_LIMITS.requestBytes);
    expect(chat.mock.calls[0]![0].context ?? []).toHaveLength(30);
  });

  it.each([
    ['mock mode', { health: async () => health({ available: false, reason: 'mock' }) }, CHAT_MESSAGES.mock],
    ['turned off', { health: async () => health({ available: false, reason: 'disabled' }) }, CHAT_MESSAGES.disabled],
    ['no reason', { health: async () => health({ available: false }) }, CHAT_MESSAGES.server],
    ['older server', { health: async () => health() }, CHAT_MESSAGES.server],
    ['client without chat', { chat: null }, CHAT_MESSAGES.client],
  ] as const)('is unavailable: %s', async (_name, opts, message) => {
    const { client } = makeClient(opts as Parameters<typeof makeClient>[0]);
    render(
      <DbxProvider client={client}>
        <DbxChat />
      </DbxProvider>,
    );
    await screen.findByText(message);
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('changing the client aborts a pending question; its answer is never shown or recorded', async () => {
    let answer!: (r: ChatResponse) => void;
    let signal: AbortSignal | undefined;
    const a = makeClient({
      chat: (_req, s) =>
        new Promise((resolve, reject) => {
          signal = s;
          answer = resolve;
          s?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    });
    const b = makeClient();
    function Page() {
      const [client, setClient] = useState(a.client);
      return (
        <DbxProvider client={client}>
          <button onClick={() => setClient(b.client)}>switch</button>
          <DbxChat />
        </DbxProvider>
      );
    }
    render(<Page />);
    await ask('slow');
    await act(async () => {
      fireEvent.click(screen.getByText('switch'));
    });
    expect(signal?.aborted).toBe(true);
    await act(async () => answer({ answer: 'old endpoint answer' }));
    await ask('next');
    expect(b.chat).toHaveBeenCalledTimes(1);
    expect(hist(b.chat, 0)).toEqual([]);
    expect(screen.queryByText('old endpoint answer')).toBeNull();
  });

  it('offers Retry when the health check fails, and recovers', async () => {
    let fail = true;
    const { client } = makeClient({ health: async () => (fail ? Promise.reject(new Error('offline')) : health({ available: true })) });
    render(
      <DbxProvider client={client}>
        <DbxChat />
      </DbxProvider>,
    );
    await screen.findByText(CHAT_MESSAGES.unreachable);
    fail = false;
    fireEvent.click(screen.getByText('Retry'));
    await screen.findByRole('textbox');
  });

  it('Enter sends, Shift+Enter does not', async () => {
    const { client, chat } = makeClient();
    render(
      <DbxProvider client={client}>
        <DbxChat />
      </DbxProvider>,
    );
    const box = await screen.findByRole('textbox');
    fireEvent.change(box, { target: { value: 'hello' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(chat).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter' });
    });
    expect(chat).toHaveBeenCalledTimes(1);
  });
});
