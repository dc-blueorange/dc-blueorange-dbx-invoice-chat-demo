import type { ChatData, ChatRequest, ChatResponse, DbxClient, HealthInfo, QueryResult, QuerySpec, Scalar } from '@dbx-widgets/core';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DbxChat, DbxInvoiceList, DbxPicker, DbxProvider, useDbxChatData, useDbxSnapshots } from '../src/index.js';

afterEach(() => cleanup());

const result = (columns: [string, string][], rows: QueryResult['rows']): QueryResult => ({ columns: columns.map(([name, type]) => ({ name, type })), rows, truncated: false });

/** A client whose `invoices` source has `total` rows (honouring limit/offset/COUNT) and `customers` has `customers` rows. */
function makeClient(total: number, customers = 0) {
  const specs: QuerySpec[] = [];
  const chat = vi.fn(async (_req: ChatRequest): Promise<ChatResponse> => ({ answer: 'ok' }));
  const client: DbxClient = {
    endpoint: '/api/dbx',
    query: vi.fn(async (spec: QuerySpec) => {
      specs.push(spec);
      const offset = spec.offset ?? 0;
      if (spec.source === 'customers') {
        const n = Math.max(0, Math.min(spec.limit ?? customers, customers - offset));
        return result([['customer_id', 'LONG'], ['customer_name', 'STRING']], Array.from({ length: n }, (_, k) => [offset + k + 1, `Customer ${String(offset + k).padStart(4, '0')}`]));
      }
      if (spec.aggregates) return result([['n', 'LONG']], [[total]]);
      const n = Math.max(0, Math.min(spec.limit ?? total, total - offset));
      return result(
        [['invoice_id', 'LONG'], ['invoice_number', 'STRING'], ['customer_name', 'STRING'], ['status', 'STRING']],
        Array.from({ length: n }, (_, k) => [offset + k, `INV-${offset + k}`, 'Acme', 'Open']),
      );
    }),
    sources: vi.fn(),
    health: vi.fn(async (): Promise<HealthInfo> => ({ ok: true, mode: 'databricks', sources: [], chat: { available: true } })),
    chat: (req) => chat(req),
  };
  return { client, chat, specs };
}

async function ask(text: string) {
  const box = await screen.findByRole('textbox', { name: 'Question about the data on this page' });
  fireEvent.change(box, { target: { value: text } });
  await act(async () => {
    fireEvent.submit(box.closest('form')!);
  });
}

describe('DbxChat with scrolling lists', () => {
  it('sends the first 20 batches, shows coverage, and fetches 20 more on request', async () => {
    const { client, chat, specs } = makeClient(100);
    render(
      <DbxProvider client={client}>
        <DbxInvoiceList heading="All invoices" pageSize={2} />
        <DbxChat />
      </DbxProvider>,
    );
    await screen.findByText('INV-0');
    await ask('how many?');
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    const table = chat.mock.calls[0]![0].context[0]!;
    expect(table.rows).toHaveLength(40);
    expect(table.summary).toMatch(/^Rows 1–40 of 100 provided/);
    await screen.findByText('Answers use data from 1 widget on this page. All invoices: 40 of 100 rows.');

    const before = specs.length;
    await ask('again');
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
    expect(specs.length).toBe(before);

    await act(async () => {
      fireEvent.click(screen.getByText('Fetch more rows'));
    });
    await screen.findByText('Answers use data from 1 widget on this page. All invoices: 80 of 100 rows.');
    await act(async () => {
      fireEvent.click(screen.getByText('Fetch more rows'));
    });
    await screen.findByText('Answers use data from 1 widget on this page.');
    expect(screen.queryByText('Fetch more rows')).toBeNull();
    await ask('all?');
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(3));
    expect(chat.mock.calls[2]![0].context[0]!.rows).toHaveLength(100);
    expect(chat.mock.calls[2]![0].context[0]!.summary).toMatch(/^All 100 rows provided\./);
  });

  it('scrolling the list keeps the chat rows cached', async () => {
    const { client, chat, specs } = makeClient(100);
    render(
      <DbxProvider client={client}>
        <DbxInvoiceList heading="Invoices" pageSize={2} />
        <DbxChat />
      </DbxProvider>,
    );
    await screen.findByText('INV-0');
    await ask('q');
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    const chunks = () => specs.filter((s) => !s.aggregates && s.offset !== undefined && (s.limit ?? 0) > 3).length;
    const before = chunks();
    await act(async () => {
      fireEvent.click(screen.getByText('Load more'));
    });
    await screen.findByText('INV-2');
    await ask('q2');
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
    expect(chunks()).toBe(before);
  });

  it('Clear goes back to 20 batches', async () => {
    const { client, chat } = makeClient(100);
    render(
      <DbxProvider client={client}>
        <DbxInvoiceList heading="Invoices" pageSize={2} />
        <DbxChat />
      </DbxProvider>,
    );
    await screen.findByText('INV-0');
    await ask('q');
    await act(async () => {
      fireEvent.click(await screen.findByText('Fetch more rows'));
    });
    await screen.findByText(/80 of 100 rows/);
    await act(async () => {
      fireEvent.click(screen.getByText('Clear'));
    });
    await ask('q2');
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
    expect(chat.mock.calls[1]![0].context[0]!.rows).toHaveLength(40);
  });
});

describe('DbxPicker', () => {
  let readSnapshots: () => unknown[] = () => [];
  function Probe() {
    readSnapshots = useDbxSnapshots();
    return null;
  }

  it('loads every option in chunks, searches, and reports the selection to the chat', async () => {
    const { client, specs } = makeClient(0, 663);
    const changes: [Scalar, string | undefined][] = [];
    function Page() {
      const [value, setValue] = useState<Scalar>(null);
      return (
        <DbxProvider client={client}>
          <Probe />
          <DbxPicker
            heading="Customer"
            source="customers"
            valueColumn="customer_id"
            labelColumn="customer_name"
            value={value}
            onChange={(v, o) => {
              changes.push([v, o?.label]);
              setValue(v);
            }}
          />
        </DbxProvider>
      );
    }
    render(<Page />);
    const select = await screen.findByRole('combobox', { name: 'Customer' });
    expect(select.querySelectorAll('option')).toHaveLength(664);
    expect(specs.map((s) => s.offset)).toEqual([0, 500]);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'customer 0012' } });
    expect([...select.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Choose…', 'Customer 0012']);
    fireEvent.change(select, { target: { value: '13' } });
    expect(changes).toEqual([[13, 'Customer 0012']]);
    await waitFor(() => expect(readSnapshots()).toEqual([{ widget: 'dbx-picker', title: 'Customer', summary: 'Selected: Customer 0012.', columns: [], rows: [] }]));
    expect((select as HTMLSelectElement).value).toBe('13');
  });
});

describe('sixth review fixes', () => {
  it('sorting while the chat rows load describes the list now on screen, not the one sorted away from', async () => {
    const { client } = makeClient(100);
    const plain = client.query;
    let release!: () => void;
    let gate: Promise<void> | null = null;
    // Hold the chat fetch (the list asks for a batch plus one row).
    client.query = vi.fn(async (spec: QuerySpec, o?: { signal?: AbortSignal }) => {
      if (gate && !spec.aggregates && (spec.limit ?? 0) > 3) await gate;
      return plain(spec, o);
    });
    let collect!: (pages: number) => Promise<ChatData[]>;
    function Collector() {
      collect = useDbxChatData();
      return null;
    }
    render(
      <DbxProvider client={client}>
        <Collector />
        <DbxInvoiceList heading="Invoices" pageSize={2} />
      </DbxProvider>,
    );
    await screen.findByText('INV-0');
    gate = new Promise((r) => (release = () => r()));
    const pending = collect(20);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Invoice #/ }));
    });
    await waitFor(() => expect(screen.getByRole('columnheader', { name: /Invoice #/ }).getAttribute('aria-sort')).toBe('ascending'));
    gate = null;
    let items: ChatData[] = [];
    await act(async () => {
      release();
      items = await pending;
    });
    expect(items).toHaveLength(1);
    expect(items[0]!.snapshot.rows).toHaveLength(40);
    expect(items[0]!.snapshot.summary).toContain('The list on screen has loaded rows 1–2.');
    expect(items[0]!.snapshot.summary).toContain('Sorted by Invoice # ascending.');
  });
});

describe('sixth review fixes: picker', () => {
  it('a value not among the loaded options is still selected, listed, and told to the chat', async () => {
    const { client } = makeClient(0, 5);
    let readSnapshots: () => unknown[] = () => [];
    function Probe() {
      readSnapshots = useDbxSnapshots();
      return null;
    }
    render(
      <DbxProvider client={client}>
        <Probe />
        <DbxPicker heading="Customer" source="customers" valueColumn="customer_id" labelColumn="customer_name" value="6001" />
      </DbxProvider>,
    );
    const select = (await screen.findByRole('combobox', { name: 'Customer' })) as HTMLSelectElement;
    expect(select.value).toBe('6001');
    expect([...select.options].map((o) => o.textContent)).toEqual(['Choose…', '6001 (not in the list)', 'Customer 0000', 'Customer 0001', 'Customer 0002', 'Customer 0003', 'Customer 0004']);
    await waitFor(() => expect(readSnapshots()).toEqual([{ widget: 'dbx-picker', title: 'Customer', summary: 'Selected: 6001 (not in the list).', columns: [], rows: [] }]));
  });
});

describe('seventh review fixes', () => {
  it('a chat fetch that fails after the list sorted falls back to the rows on screen now', async () => {
    const { client } = makeClient(100);
    const plain = client.query;
    let release!: () => void;
    let gate: Promise<void> | null = null;
    client.query = vi.fn(async (spec: QuerySpec, o?: { signal?: AbortSignal }) => {
      if (gate && !spec.aggregates && (spec.limit ?? 0) > 3) {
        await gate;
        throw new Error('boom');
      }
      return plain(spec, o);
    });
    let collect!: (pages: number) => Promise<ChatData[]>;
    function Collector() {
      collect = useDbxChatData();
      return null;
    }
    render(
      <DbxProvider client={client}>
        <Collector />
        <DbxInvoiceList heading="Invoices" pageSize={2} />
      </DbxProvider>,
    );
    await screen.findByText('INV-0');
    gate = new Promise((r) => (release = () => r()));
    const pending = collect(20);
    // The list's first batch (a batch plus one row) isn't held; the chat's row query is, then fails.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Invoice #/ }));
    });
    await waitFor(() => expect(screen.getByRole('columnheader', { name: /Invoice #/ }).getAttribute('aria-sort')).toBe('ascending'));
    let items: ChatData[] = [];
    await act(async () => {
      release();
      items = await pending;
    });
    expect(items).toHaveLength(1);
    expect(items[0]!.coverage?.failed).toBe(true);
    expect(items[0]!.snapshot.summary).toContain('Sorted by Invoice # ascending.');
  });
});
