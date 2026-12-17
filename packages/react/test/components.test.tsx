import { CHART_ALIAS, KPI_ALIAS, type QueryResult, type QuerySpec } from '@dbx-widgets/core';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DbxChart, DbxInvoiceDetail, DbxInvoiceList, DbxKpi, DbxProvider, DbxTable, useDbxQuery } from '../src/index.js';

type Reply = QueryResult | { status: number; body: unknown } | Promise<QueryResult>;

const result = (columns: [string, string][], rows: QueryResult['rows'], truncated = false): QueryResult => ({
  columns: columns.map(([name, type]) => ({ name, type })),
  rows,
  truncated,
});

function installFetch(handler: (spec: QuerySpec) => Reply) {
  const specs: QuerySpec[] = [];
  const urls: string[] = [];
  const signals: AbortSignal[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const spec = JSON.parse(String(init.body)) as QuerySpec;
      specs.push(spec);
      urls.push(String(url));
      if (init.signal) signals.push(init.signal);
      const r = await handler(spec);
      if ('status' in r) return new Response(JSON.stringify(r.body), { status: r.status });
      return new Response(JSON.stringify(r), { status: 200 });
    }),
  );
  return { specs, urls, signals };
}

const never = () => new Promise<QueryResult>(() => {});
const XSS = '<img src=x onerror="window.__pwned=1">';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('DbxProvider / useDbxQuery', () => {
  it('uses the provider endpoint and injects styles once', async () => {
    const f = installFetch(() => result([[KPI_ALIAS, 'LONG']], [[3]]));
    render(
      <DbxProvider endpoint="https://proxy.test/api/dbx">
        <DbxKpi source="invoices" label="A" />
        <DbxKpi source="payments" label="B" />
      </DbxProvider>,
    );
    await screen.findAllByText('3');
    expect(f.urls.every((u) => u === 'https://proxy.test/api/dbx/query')).toBe(true);
    expect(document.querySelectorAll('#dbx-widgets-react-styles')).toHaveLength(1);
  });

  it('can skip style injection', async () => {
    document.getElementById('dbx-widgets-react-styles')?.remove();
    installFetch(() => result([[KPI_ALIAS, 'LONG']], [[1]]));
    render(
      <DbxProvider injectStyles={false}>
        <DbxKpi source="s" />
      </DbxProvider>,
    );
    await screen.findByText('1');
    expect(document.getElementById('dbx-widgets-react-styles')).toBeNull();
  });

  it('aborts the request on unmount and when the spec changes; ignores stale responses', async () => {
    let first!: (r: QueryResult) => void;
    let n = 0;
    const f = installFetch(() => (n++ === 0 ? new Promise<QueryResult>((r) => (first = r)) : result([['v', 'STRING']], [['new']])));
    function Probe({ source }: { source: string }) {
      const { data } = useDbxQuery({ source });
      return <div data-testid="v">{data ? String(data.rows[0]![0]) : 'none'}</div>;
    }
    const { rerender, unmount } = render(<Probe source="a" />);
    await waitFor(() => expect(f.specs).toHaveLength(1));
    rerender(<Probe source="b" />);
    await waitFor(() => expect(screen.getByTestId('v').textContent).toBe('new'));
    expect(f.signals[0]!.aborted).toBe(true);
    await act(async () => first(result([['v', 'STRING']], [['old']])));
    expect(screen.getByTestId('v').textContent).toBe('new');
    unmount();
    expect(f.signals[1]!.aborted).toBe(true);
  });

  it('does not re-query when an equal spec object is passed again', async () => {
    const f = installFetch(() => result([['v', 'INT']], [[1]]));
    function Probe({ n }: { n: number }) {
      useDbxQuery({ source: 's', limit: 5 });
      return <span>{n}</span>;
    }
    const { rerender } = render(<Probe n={1} />);
    rerender(<Probe n={2} />);
    await screen.findByText('2');
    expect(f.specs).toHaveLength(1);
  });
});

describe('DbxTable', () => {
  const COLS: [string, string][] = [['invoice_id', 'STRING'], ['total_amount', 'DECIMAL']];
  /** A source of `total` rows answering the column probe, COUNT and batch queries. */
  const source =
    (total = 5) =>
    (spec: QuerySpec): Reply => {
      if (spec.aggregates) return result([['n', 'LONG']], [[total]]);
      const off = spec.offset ?? 0;
      const count = Math.min(spec.limit ?? total, Math.max(0, total - off));
      return result(COLS, Array.from({ length: count }, (_, i) => [`INV-${off + i}`, (off + i) * 10]));
    };
  const rowSpecs = (specs: QuerySpec[]) => specs.filter((x) => !x.aggregates && x.offset !== undefined);
  const bodyRows = (c: HTMLElement) => c.querySelectorAll('tbody tr');

  it('shows loading, then formatted data', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    installFetch(async (spec) => {
      await gate;
      return spec.aggregates ? result([['n', 'LONG']], [[1]]) : result(COLS, [['INV-1', 1234.5]]);
    });
    const { container } = render(<DbxTable source="invoices" heading="Invoices" formats={{ total_amount: 'currency' }} />);
    expect(screen.getByText('Loading…')).toBeTruthy();
    await act(async () => release());
    await screen.findByText('$1,234.50');
    expect(screen.getByRole('heading', { name: 'Invoices' })).toBeTruthy();
    // Everything fit in the first batch: no footer, nothing to load.
    expect((container.querySelector('.dbx-footer') as HTMLElement).hidden).toBe(true);
    expect(screen.queryByText('Load more')).toBeNull();
  });

  it('builds the batch query from props (with tie-breakers), loads more, and sorts from the top', async () => {
    const f = installFetch(source(5));
    const { container } = render(<DbxTable source="invoices" columns={['invoice_id', 'total_amount']} orderBy="total_amount desc" pageSize={2} />);
    await screen.findByText('INV-0');
    expect(rowSpecs(f.specs)[0]).toEqual({ source: 'invoices', select: ['invoice_id', 'total_amount'], orderBy: [{ column: 'total_amount', dir: 'desc' }, { column: 'invoice_id', dir: 'asc' }], limit: 3, offset: 0 });
    expect(screen.getByRole('status').textContent).toBe('Showing 2 of 5 rows');

    fireEvent.click(screen.getByText('Load more'));
    await screen.findByText('INV-3');
    expect(bodyRows(container)).toHaveLength(4);
    fireEvent.click(screen.getByText('Load more'));
    await screen.findByText('INV-4');
    expect(screen.queryByText('Load more')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Showing 5 rows');

    fireEvent.click(screen.getByRole('button', { name: /Invoice id/ }));
    await waitFor(() => expect(rowSpecs(f.specs).at(-1)).toMatchObject({ orderBy: [{ column: 'invoice_id', dir: 'asc' }, { column: 'total_amount', dir: 'asc' }], offset: 0 }));
    await waitFor(() => expect(bodyRows(container)).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: /Invoice id/ }));
    await waitFor(() => expect(rowSpecs(f.specs).at(-1)!.orderBy![0]).toEqual({ column: 'invoice_id', dir: 'desc' }));
    // The column types were learned once: sorting doesn't probe again.
    expect(f.specs.filter((x) => !x.aggregates && x.offset === undefined)).toHaveLength(1);
  });

  it('loads the next batch when the end of the list scrolls near', async () => {
    const observers: { cb: IntersectionObserverCallback; options?: IntersectionObserverInit; target?: Element; live: boolean }[] = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        rec: (typeof observers)[number];
        constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
          this.rec = { cb, options, live: true };
          observers.push(this.rec);
        }
        observe(t: Element) {
          this.rec.target = t;
        }
        disconnect() {
          this.rec.live = false;
        }
        unobserve() {}
        takeRecords() {
          return [];
        }
      },
    );
    const trigger = () =>
      act(async () => {
        for (const o of observers.filter((x) => x.live && x.target)) o.cb([{ isIntersecting: true, target: o.target! } as unknown as IntersectionObserverEntry], {} as IntersectionObserver);
      });
    const f = installFetch(source(5));
    const { container } = render(<DbxTable source="invoices" pageSize={2} />);
    await screen.findByText('INV-0');
    const live = observers.filter((o) => o.live);
    expect(live).toHaveLength(1);
    expect(live[0]!.options).toMatchObject({ rootMargin: '0px 0px 200px 0px' });
    expect(live[0]!.target!.className).toBe('dbx-sentinel');
    await trigger();
    await screen.findByText('INV-3');
    expect(rowSpecs(f.specs).at(-1)).toMatchObject({ offset: 3, limit: 2 });
    await trigger();
    await screen.findByText('INV-4');
    expect(bodyRows(container)).toHaveLength(5);
    expect(observers.filter((o) => o.live)).toHaveLength(0);
    expect(live[0]!.options!.root).toBe(container.querySelector('.dbx-scroll'));
    cleanup();

    // A scroll area with no height limit grows with its rows: watch against the viewport instead.
    const real = window.getComputedStyle;
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((e, p) => (e instanceof HTMLElement && e.classList.contains('dbx-scroll') ? ({ maxHeight: 'none' } as CSSStyleDeclaration) : real(e, p)));
    try {
      render(<DbxTable source="invoices" pageSize={2} />);
      await screen.findByText('INV-0');
      expect(observers.filter((o) => o.live).at(-1)!.options!.root).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps loading a table it cannot sort totally in chunks, past the server row limit', async () => {
    // A MAP column can't be a tie-breaker; the server returns at most 2 rows per query.
    const f = installFetch((spec) => {
      if (spec.aggregates) return result([['n', 'LONG']], [[9]]);
      const off = spec.offset ?? 0;
      const want = Math.min(spec.limit ?? 9, Math.max(0, 9 - off));
      return result([['a', 'INT'], ['m', 'MAP<STRING,STRING>']], Array.from({ length: Math.min(2, want) }, (_, i) => [off + i, null]), want > 2);
    });
    const { container } = render(<DbxTable source="s" pageSize={3} />);
    await screen.findByText(/Showing 3 of 9 rows/);
    await act(async () => {
      screen.getByText('Load more').click();
    });
    await waitFor(() => expect(bodyRows(container)).toHaveLength(6));
    expect(Array.from(bodyRows(container), (r) => r.querySelector('td')!.textContent)).toEqual(['0', '1', '2', '3', '4', '5']);
    expect(rowSpecs(f.specs).map((x) => x.offset)).toEqual([0, 2, 4, 6]);
  });

  it('a failed batch keeps the rows shown and offers a retry', async () => {
    let fail = false;
    installFetch((spec) => (fail && spec.offset ? { status: 502, body: { error: 'Warehouse busy' } } : source(5)(spec)));
    const { container } = render(<DbxTable source="invoices" pageSize={2} />);
    await screen.findByText('INV-0');
    fail = true;
    fireEvent.click(screen.getByText('Load more'));
    await screen.findByText("Couldn't load more rows: Warehouse busy");
    expect(bodyRows(container)).toHaveLength(2);
    fail = false;
    fireEvent.click(screen.getByText('Retry'));
    await screen.findByText('INV-3');
    expect(screen.getByText('Load more')).toBeTruthy();
  });

  it('starts again from the top when props change', async () => {
    const f = installFetch(source(5));
    const { rerender, container } = render(<DbxTable source="invoices" pageSize={2} />);
    await screen.findByText('INV-0');
    fireEvent.click(screen.getByText('Load more'));
    await screen.findByText('INV-3');
    rerender(<DbxTable source="payments" pageSize={2} />);
    await waitFor(() => expect(rowSpecs(f.specs).at(-1)).toMatchObject({ source: 'payments', offset: 0 }));
    await waitFor(() => expect(bodyRows(container)).toHaveLength(2));
  });

  it('shows empty, error and config-error states', async () => {
    installFetch(() => result([['a', 'INT']], []));
    render(<DbxTable source="s" />);
    await screen.findByText('No data');
    cleanup();

    installFetch(() => ({ status: 404, body: { error: "Unknown source 'x'", code: 'UNKNOWN_SOURCE' } }));
    render(<DbxTable source="x" />);
    expect((await screen.findByRole('alert')).textContent).toBe("Unknown source 'x'");
    cleanup();

    const f = installFetch(source());
    render(<DbxTable source="s" orderBy="a sideways" />);
    expect((await screen.findByRole('alert')).textContent).toContain('invalid direction');
    // The error is final, not a list still loading: not dimmed or busy.
    expect(screen.getByRole('alert').closest('[aria-busy]')!.getAttribute('aria-busy')).toBe('false');
    expect(f.specs).toHaveLength(0);
  });

  it('escapes data values and fires onRowClick', async () => {
    installFetch(() => result([['name', 'STRING']], [[XSS]]));
    const onRowClick = vi.fn();
    const { container } = render(<DbxTable source="s" onRowClick={onRowClick} />);
    const cell = await screen.findByText(XSS);
    expect(container.querySelector('img')).toBeNull();
    fireEvent.click(cell);
    fireEvent.keyDown(cell.closest('tr')!, { key: 'Enter' });
    expect(onRowClick).toHaveBeenCalledTimes(2);
    expect(onRowClick).toHaveBeenCalledWith({ name: XSS });
  });
});

describe('DbxKpi', () => {
  it('renders a formatted aggregate', async () => {
    const f = installFetch(() => result([[KPI_ALIAS, 'DECIMAL']], [[98765.4]]));
    render(<DbxKpi source="invoices" agg="sum" column="balance_due" label="Open AR" format="currency" filters={[{ column: 'status', op: '!=', value: 'PAID' }]} />);
    await screen.findByText('$98,765.40');
    expect(screen.getByText('Open AR')).toBeTruthy();
    expect(f.specs[0]).toEqual({ source: 'invoices', aggregates: [{ fn: 'sum', column: 'balance_due', as: KPI_ALIAS }], filters: [{ column: 'status', op: '!=', value: 'PAID' }] });
  });

  it('shows — for NULL / empty, loading, and errors', async () => {
    installFetch(() => result([[KPI_ALIAS, 'DECIMAL']], [[null]]));
    render(<DbxKpi source="s" agg="sum" column="x" />);
    await screen.findByText('—');
    expect(screen.getByText('No data')).toBeTruthy();
    cleanup();

    installFetch(never);
    render(<DbxKpi source="s" />);
    expect(screen.getByText('Loading…')).toBeTruthy();
    cleanup();

    render(<DbxKpi source="s" agg="sum" />);
    expect((await screen.findByRole('alert')).textContent).toContain('requires a column');
    cleanup();

    installFetch(() => ({ status: 502, body: { error: 'The data query failed' } }));
    render(<DbxKpi source="s" />);
    expect((await screen.findByRole('alert')).textContent).toBe('The data query failed');
  });
});

describe('DbxChart', () => {
  const data = result([['customer_name', 'STRING'], [CHART_ALIAS, 'DECIMAL']], [['Acme', 300], ['Blue', -50], ['Cedar', null]]);

  it('renders bars with hover tooltip and a table toggle', async () => {
    const f = installFetch(() => data);
    const { container } = render(<DbxChart source="invoices" x="customer_name" y="balance_due" agg="sum" limit={10} format="currency" heading="Balances" />);
    await waitFor(() => expect(container.querySelectorAll('path.dbx-bar')).toHaveLength(2));
    expect(f.specs[0]).toMatchObject({ groupBy: ['customer_name'], orderBy: [{ column: CHART_ALIAS, dir: 'desc' }], limit: 11 });
    expect(container.querySelector('svg')!.getAttribute('aria-label')).toBe('Balances: sum of balance_due by customer_name, 3 points');

    fireEvent.pointerEnter(container.querySelector('rect.dbx-hit[data-index="0"]')!);
    expect(screen.getByRole('tooltip').textContent).toBe('Acme$300.00');
    fireEvent.pointerLeave(container.querySelector('rect.dbx-hit[data-index="0"]')!);
    expect(screen.queryByRole('tooltip')).toBeNull();

    fireEvent.click(screen.getByText('Table'));
    expect(container.querySelector('svg')).toBeNull();
    expect(screen.getByText('Acme')).toBeTruthy();
  });

  it('renders a line chart with a crosshair', async () => {
    installFetch(() => result([['m', 'STRING'], ['v', 'DOUBLE']], [['a', 1], ['b', 2]]));
    const { container } = render(<DbxChart source="s" type="line" x="m" y="v" />);
    await waitFor(() => expect(container.querySelectorAll('circle.dbx-dot')).toHaveLength(2));
    fireEvent.pointerEnter(container.querySelector('rect.dbx-hit[data-index="1"]')!);
    expect(container.querySelector('.dbx-crosshair')).not.toBeNull();
  });

  it('labels a monthly TIMESTAMP x axis as months', async () => {
    installFetch(() => result([['month', 'TIMESTAMP'], ['sales', 'DECIMAL']], [['2026-12-01T00:00:00.000Z', 3], ['2026-11-01T00:00:00.000Z', 2]]));
    const { container } = render(<DbxChart source="monthly_sales" type="line" x="month" y="sales" locale="en-US" />);
    await waitFor(() => expect(container.querySelector('svg')).not.toBeNull());
    const labels = [...container.querySelectorAll('svg text')].map((t) => t.textContent ?? '').join(' ');
    expect(labels).toContain('Nov 2026');
    expect(labels).toContain('Dec 2026');
    expect(labels).not.toContain('T00:00');
  });

  it('shows empty, config-error and error states', async () => {
    installFetch(() => result([['x', 'STRING'], ['y', 'INT']], []));
    render(<DbxChart source="s" x="x" y="y" />);
    await screen.findByText('No data');
    cleanup();
    render(<DbxChart source="s" x="x" />);
    expect((await screen.findByRole('alert')).textContent).toContain('y is required');
    cleanup();
    installFetch(() => ({ status: 400, body: { error: 'bad column' } }));
    render(<DbxChart source="s" x="x" y="y" />);
    expect((await screen.findByRole('alert')).textContent).toBe('bad column');
  });
});

const INVOICE_COLS: [string, string][] = [
  ['invoice_id', 'STRING'], ['invoice_number', 'STRING'], ['customer_name', 'STRING'], ['invoice_date', 'DATE'],
  ['due_date', 'DATE'], ['total_amount', 'DECIMAL'], ['balance_due', 'DECIMAL'], ['status', 'STRING'],
];
const INVOICES = result(INVOICE_COLS, [
  ['INV-1', '2026-0001', 'Acme', '2026-11-01', '2026-12-01', 1000, 250, 'PAST_DUE'],
  ['INV-2', '2026-0002', 'Blue', '2026-11-05', '2027-01-05', 400, 400, 'OPEN'],
]);
const LINES = result([['invoice_line_id', 'LONG'], ['description', 'STRING'], ['quantity', 'INT'], ['unit_price', 'DECIMAL'], ['line_total', 'DECIMAL']], [[228020, 'Subscription', 1, 600, 600]]);
const handler = (spec: QuerySpec) => {
  const idFilter = spec.filters?.find((f) => f.column === 'invoice_id');
  if (spec.source === 'invoice_lines') return idFilter?.value === 'INV-1' ? LINES : result([['invoice_line_id', 'LONG']], []);
  if (idFilter) return result(INVOICE_COLS, INVOICES.rows.filter((r) => r[0] === idFilter.value));
  return INVOICES;
};

describe('DbxInvoiceList + DbxInvoiceDetail', () => {
  it('lists invoices with badges and wires selection into the detail view', async () => {
    const f = installFetch(handler);
    function App() {
      const [id, setId] = useState<string | null>(null);
      return (
        <>
          <DbxInvoiceList status="PAST_DUE" selectedId={id} onSelect={(invoiceId) => setId(String(invoiceId))} />
          <DbxInvoiceDetail invoiceId={id} />
        </>
      );
    }
    const { container } = render(<App />);
    await screen.findByText('Select an invoice to see its details');
    const badge = await screen.findByText('PAST DUE');
    expect(badge.className).toContain('past-due');
    expect(f.specs.find((x) => !x.aggregates && x.offset === 0)).toMatchObject({ source: 'invoices', filters: [{ column: 'status', op: '=', value: 'PAST_DUE' }], limit: 51 });
    expect(container.querySelectorAll('thead th')).toHaveLength(7);

    fireEvent.click(screen.getByText('2026-0001'));
    await screen.findByText('Line items (1)');
    expect(container.querySelector('tr[aria-selected="true"]')).not.toBeNull();
    expect(screen.getByText('Subscription')).toBeTruthy();
    expect(screen.getAllByText('$250.00').length).toBeGreaterThan(0);
    expect([...container.querySelectorAll('.dbx-lines thead th')].map((th) => th.textContent)).toEqual(['Description', 'Qty', 'Unit price', 'Amount']);
    expect(screen.queryByText('228,020')).toBeNull();
    expect(container.querySelector('tbody td.dbx-wrap')?.textContent).toBe('Acme');
  });

  it('shows not-found, no-lines, empty list and errors', async () => {
    installFetch(handler);
    render(<DbxInvoiceDetail invoiceId="INV-404" />);
    await screen.findByText('Invoice INV-404 was not found');
    cleanup();

    render(<DbxInvoiceDetail invoiceId="INV-2" />);
    await screen.findByText('No line items');
    cleanup();

    installFetch(() => result(INVOICE_COLS, []));
    render(<DbxInvoiceList customer="Nobody" />);
    await screen.findByText('No invoices found');
    cleanup();

    installFetch(() => ({ status: 504, body: { error: 'The query took too long' } }));
    render(<DbxInvoiceDetail invoiceId="INV-1" />);
    expect((await screen.findByRole('alert')).textContent).toBe('The query took too long');
  });

  it('honours column remapping', async () => {
    const f = installFetch(() => result([['open_amount', 'DECIMAL']], []));
    render(<DbxInvoiceList source="fact_invoices" columns={{ balance: 'open_amount' }} />);
    await screen.findByText('No invoices found');
    const rows = f.specs.find((x) => !x.aggregates)!;
    expect(rows).toMatchObject({ source: 'fact_invoices' });
    expect(rows.select).toContain('open_amount');
  });
});
