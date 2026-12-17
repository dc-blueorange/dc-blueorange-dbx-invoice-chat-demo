import { CHART_ALIAS, KPI_ALIAS, type QuerySpec } from '@dbx-widgets/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configure, DbxChart, DbxInvoiceDetail, DbxInvoiceList, DbxKpi, DbxPicker, DbxTable, ELEMENTS } from '../src/index.js';
import { flush, installFetch, mount, result, rowSpecs, shadow, stubIntersectionObserver, text } from './helpers.js';

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  configure({ endpoint: undefined });
});

const never = () => new Promise<never>(() => {});
const XSS = '<img src=x onerror="window.__pwned=1">';

describe('registration', () => {
  it('defines all seven elements once', () => {
    expect(customElements.get('dbx-table')).toBe(DbxTable);
    expect(customElements.get('dbx-kpi')).toBe(DbxKpi);
    expect(customElements.get('dbx-chart')).toBe(DbxChart);
    expect(customElements.get('dbx-invoice-list')).toBe(DbxInvoiceList);
    expect(customElements.get('dbx-invoice-detail')).toBe(DbxInvoiceDetail);
    expect(customElements.get('dbx-picker')).toBe(DbxPicker);
    expect(Object.keys(ELEMENTS)).toHaveLength(7);
  });

  it('re-importing does not throw', async () => {
    vi.resetModules();
    await expect(import('../src/index.js')).resolves.toBeDefined();
  });
});

describe('<dbx-table>', () => {
  const COLS: [string, string][] = [['invoice_id', 'STRING'], ['total_amount', 'DECIMAL']];
  const rows = (n: number, offset = 0) => Array.from({ length: n }, (_, i) => [`INV-${offset + i}`, (offset + i) * 10]);
  /** A source of `total` rows answering the probe, COUNT and batch queries. */
  const source = (total = 5) => (spec: QuerySpec) => {
    if (spec.aggregates) return result([['n', 'LONG']], [[total]]);
    const off = spec.offset ?? 0;
    return result(COLS, rows(Math.min(spec.limit ?? total, Math.max(0, total - off)), off));
  };
  const more = (el: Element) => shadow(el).querySelector<HTMLButtonElement>('[data-action="more"]')!;
  const footer = (el: Element) => shadow(el).querySelector<HTMLElement>('.footer')!;

  it('shows a loading state, then data with formatted numbers', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    installFetch(async (spec) => {
      await gate;
      return spec.aggregates ? result([['n', 'LONG']], [[1]]) : result(COLS, [['INV-1', 1234.5]]);
    });
    const el = await mount('dbx-table', { source: 'invoices', heading: 'Invoices', formats: 'total_amount:currency' });
    expect(text(el)).toContain('Loading…');
    release();
    await flush(8);
    expect(text(el)).toContain('Invoices');
    expect(text(el)).toContain('INV-1');
    expect(text(el)).toContain('$1,234.50');
    expect(shadow(el).querySelector('td.num')).not.toBeNull();
    // Everything fit in the first batch: no footer, nothing to load.
    expect(footer(el).hidden).toBe(true);
    expect(more(el).hidden).toBe(true);
  });

  it('builds the batch query from attributes (with tie-breakers), and re-queries when they change', async () => {
    const f = installFetch(source(5));
    const el = await mount('dbx-table', {
      source: 'invoices',
      columns: 'invoice_id, total_amount',
      'order-by': 'total_amount desc',
      filters: '[{"column":"status","op":"=","value":"OPEN"}]',
      'page-size': '2',
    });
    expect(f.urls[0]).toBe('/api/dbx/query');
    expect(rowSpecs(f.specs)[0]).toEqual({
      source: 'invoices',
      select: ['invoice_id', 'total_amount'],
      filters: [{ column: 'status', op: '=', value: 'OPEN' }],
      orderBy: [{ column: 'total_amount', dir: 'desc' }, { column: 'invoice_id', dir: 'asc' }],
      limit: 3,
      offset: 0,
    });
    // The footer counts against the total.
    expect(shadow(el).querySelector('.footer .status')!.textContent).toBe('Showing 2 of 5 rows');
    el.setAttribute('source', 'payments');
    el.setAttribute('page-size', '4'); // coalesced into one reload
    await flush(8);
    expect(rowSpecs(f.specs)).toHaveLength(2);
    expect(rowSpecs(f.specs)[1]).toMatchObject({ source: 'payments', limit: 5, offset: 0 });
  });

  it('loads the next batch when the end of the list scrolls near, and stops at the last row', async () => {
    const io = stubIntersectionObserver();
    const f = installFetch(source(5));
    const el = await mount('dbx-table', { source: 'invoices', 'page-size': '2' });
    expect(io.live()).toHaveLength(1);
    expect(io.live()[0]!.options).toMatchObject({ rootMargin: '0px 0px 200px 0px' });
    expect(shadow(el).querySelectorAll('tbody tr')).toHaveLength(2);
    io.trigger();
    await flush(8);
    expect(shadow(el).querySelectorAll('tbody tr')).toHaveLength(4);
    // The first batch fetched one look-ahead row (to know more exist), so this one continues after it.
    expect(rowSpecs(f.specs).at(-1)).toMatchObject({ offset: 3, limit: 2 });
    io.trigger();
    await flush(8);
    const ids = [...shadow(el).querySelectorAll('tbody tr td:first-child')].map((td) => td.textContent);
    expect(ids).toEqual(['INV-0', 'INV-1', 'INV-2', 'INV-3', 'INV-4']);
    // All loaded: no observer left, and the footer says how many.
    expect(io.live()).toHaveLength(0);
    expect(more(el).hidden).toBe(true);
    expect(shadow(el).querySelector('.footer .status')!.textContent).toBe('Showing 5 rows');
    // Not in view: nothing loads.
    const calls = f.specs.length;
    io.trigger(false);
    await flush();
    expect(f.specs).toHaveLength(calls);
  });

  it('appends rows in place: the rows already shown are the same elements', async () => {
    stubIntersectionObserver();
    installFetch(source(5));
    const el = await mount('dbx-table', { source: 'invoices', 'page-size': '2' });
    const first = shadow(el).querySelector('tbody tr');
    await el.loadMore();
    expect(shadow(el).querySelector('tbody tr')).toBe(first);
    expect(shadow(el).querySelectorAll('tbody tr')).toHaveLength(4);
  });

  it('Load more works without an IntersectionObserver, one batch at a time', async () => {
    const f = installFetch(source(5));
    const el = await mount('dbx-table', { source: 'invoices', 'page-size': '2' });
    more(el).click();
    more(el).click(); // ignored while the first is loading
    await flush(8);
    expect(rowSpecs(f.specs).filter((s) => s.offset === 3)).toHaveLength(1);
    expect(shadow(el).querySelectorAll('tbody tr')).toHaveLength(4);
  });

  it('a failed batch keeps the rows shown and offers a retry', async () => {
    let fail = false;
    installFetch((spec) => (fail && spec.offset ? { status: 502, body: { error: 'Warehouse busy' } } : source(5)(spec)));
    const el = await mount('dbx-table', { source: 'invoices', 'page-size': '2' });
    fail = true;
    await el.loadMore();
    expect(shadow(el).querySelectorAll('tbody tr')).toHaveLength(2);
    expect(shadow(el).querySelector('.footer .status')!.textContent).toBe("Couldn't load more rows: Warehouse busy");
    expect(more(el).textContent).toBe('Retry');
    fail = false;
    more(el).click();
    await flush(8);
    expect(shadow(el).querySelectorAll('tbody tr')).toHaveLength(4);
    expect(more(el).textContent).toBe('Load more');
  });

  it('sorts via header clicks (asc → desc → off), starting again from the top', async () => {
    const f = installFetch(source(5));
    const el = await mount('dbx-table', { source: 'invoices', 'page-size': '2' });
    await el.loadMore();
    expect(shadow(el).querySelectorAll('tbody tr')).toHaveLength(4);
    const header = () => shadow(el).querySelector<HTMLButtonElement>('th button[data-column="total_amount"]')!;
    header().click();
    await flush(8);
    expect(rowSpecs(f.specs).at(-1)).toMatchObject({ orderBy: [{ column: 'total_amount', dir: 'asc' }, { column: 'invoice_id', dir: 'asc' }], offset: 0, limit: 3 });
    expect(shadow(el).querySelectorAll('tbody tr')).toHaveLength(2);
    expect(shadow(el).querySelector('th[aria-sort="ascending"]')).not.toBeNull();
    expect(el.tableState).toEqual({ sort: { column: 'total_amount', dir: 'asc' } });
    header().click();
    await flush(8);
    expect(rowSpecs(f.specs).at(-1)!.orderBy![0]).toEqual({ column: 'total_amount', dir: 'desc' });
    header().click();
    await flush(8);
    expect(rowSpecs(f.specs).at(-1)!.orderBy).toEqual([{ column: 'invoice_id', dir: 'asc' }, { column: 'total_amount', dir: 'asc' }]);
    // The column types were learned once: sorting doesn't probe again.
    expect(f.specs.filter((s) => !s.aggregates && s.offset === undefined)).toHaveLength(1);
  });

  it('a refresh or heading change keeps the rows loaded; a sort starts from the top', async () => {
    const io = stubIntersectionObserver();
    const f = installFetch(source(9));
    const el = await mount('dbx-table', { source: 'invoices', 'page-size': '2' });
    io.trigger();
    await flush(8);
    io.trigger();
    await flush(8);
    const rowsNow = () => shadow(el).querySelectorAll('tbody tr').length;
    expect(rowsNow()).toBe(6);
    await el.refresh();
    expect(rowsNow()).toBe(6);
    expect(rowSpecs(f.specs).at(-1)).toMatchObject({ offset: 0, limit: 7 }); // refetched from scratch, as many rows
    // Presentation changes re-render from the rows already loaded, with no queries.
    const sent = f.specs.length;
    el.setAttribute('heading', 'Invoices');
    await flush(8);
    el.setAttribute('theme', 'dark');
    await flush(8);
    expect(rowsNow()).toBe(6);
    expect(f.specs.length).toBe(sent);
    shadow(el).querySelector<HTMLButtonElement>('th button')!.click();
    await flush(8);
    expect(rowsNow()).toBe(2);
  });

  it('keeps loading a table it cannot sort totally in chunks, past the server row limit', async () => {
    const io = stubIntersectionObserver();
    // A MAP column can't be a tie-breaker; the server returns at most 2 rows per query.
    const f = installFetch((spec) => {
      if (spec.aggregates) return result([['n', 'LONG']], [[9]]);
      const off = spec.offset ?? 0;
      const want = Math.min(spec.limit ?? 9, Math.max(0, 9 - off));
      return result([['a', 'INT'], ['m', 'MAP<STRING,STRING>']], Array.from({ length: Math.min(2, want) }, (_, i) => [off + i, null]), want > 2);
    });
    const el = await mount('dbx-table', { source: 's', 'page-size': '3' });
    await flush(8);
    expect(text(el)).toContain('Showing 3 of 9 rows');
    io.trigger();
    await flush(12);
    const ids = Array.from(shadow(el).querySelectorAll('tbody tr'), (r) => r.querySelector('td')!.textContent);
    expect(ids).toEqual(['0', '1', '2', '3', '4', '5']);
    // Batches extend the rows (OFFSET), never re-fetch from the top.
    expect(rowSpecs(f.specs).map((s) => s.offset)).toEqual([0, 2, 4, 6]);
  });

  it('watches against the viewport when the scroll area has no height limit', async () => {
    const io = stubIntersectionObserver();
    installFetch(source(5));
    const real = window.getComputedStyle;
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((e, p) => (e instanceof HTMLElement && e.classList.contains('scroll') ? ({ maxHeight: 'none' } as CSSStyleDeclaration) : real(e, p)));
    try {
      await mount('dbx-table', { source: 'invoices', 'page-size': '2' });
      expect(io.live()[0]!.options!.root).toBeNull();
    } finally {
      spy.mockRestore();
    }
    await mount('dbx-table', { source: 'invoices', 'page-size': '2' });
    expect(io.live().at(-1)!.options!.root).toBeInstanceOf(HTMLElement);
  });

  it('shows empty and error states', async () => {
    installFetch(() => result([['a', 'INT']], []));
    const empty = await mount('dbx-table', { source: 's' });
    expect(text(empty)).toContain('No data');

    installFetch(() => ({ status: 404, body: { error: "Unknown source 'nope'", code: 'UNKNOWN_SOURCE' } }));
    const errors: unknown[] = [];
    document.addEventListener('dbx-error', (e) => errors.push(e), { once: true });
    const err = await mount('dbx-table', { source: 'nope' });
    expect(shadow(err).querySelector('[role="alert"]')?.textContent).toBe("Unknown source 'nope'");
    expect(errors).toHaveLength(1);
  });

  it('reports configuration errors without querying', async () => {
    const f = installFetch(source());
    const bad = await mount('dbx-table', { source: 'invoices', filters: '{not json' });
    expect(text(bad)).toContain('filters attribute is not valid JSON');
    const missing = await mount('dbx-table', {});
    expect(text(missing)).toContain('Missing required attribute "source"');
    expect(f.specs).toHaveLength(0);
  });

  it('renders data values as text, never HTML', async () => {
    installFetch(() => result([['name', 'STRING']], [[XSS]]));
    const el = await mount('dbx-table', { source: 's' });
    expect(shadow(el).querySelector('img')).toBeNull();
    expect(text(el)).toContain(XSS);
  });

  it('emits dbx-row-click with the row object, also from the keyboard', async () => {
    installFetch(() => result([['id', 'STRING'], ['n', 'INT']], [['a', 1]]));
    const el = await mount('dbx-table', { source: 's' });
    const clicks: unknown[] = [];
    el.addEventListener('dbx-row-click', (e) => clicks.push((e as CustomEvent).detail.row));
    const tr = shadow(el).querySelector('tbody tr') as HTMLTableRowElement;
    tr.click();
    tr.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(clicks).toEqual([{ id: 'a', n: 1 }, { id: 'a', n: 1 }]);
  });

  it('uses the endpoint attribute, then the global config', async () => {
    const f = installFetch(source());
    await mount('dbx-table', { source: 's', endpoint: 'https://proxy.test/api/dbx/' });
    expect(f.urls[0]).toBe('https://proxy.test/api/dbx/query');
    configure({ endpoint: '/custom' });
    const n = f.urls.length;
    await mount('dbx-table', { source: 's' });
    expect(f.urls[n]).toBe('/custom/query');
  });

  it('aborts the in-flight request when removed, and ignores stale responses', async () => {
    const f = installFetch(never);
    const el = await mount('dbx-table', { source: 's' });
    expect(f.signals[0]?.aborted).toBe(false);
    el.remove();
    expect(f.signals[0]?.aborted).toBe(true);
  });

  it('a slow first response cannot overwrite a newer one', async () => {
    let first!: (r: ReturnType<typeof result>) => void;
    let call = 0;
    installFetch((spec) => (spec.aggregates ? result([['n', 'LONG']], [[1]]) : call++ === 0 ? new Promise((r) => (first = r)) : result([['v', 'STRING']], [['new']])));
    const el = await mount('dbx-table', { source: 'a' });
    el.setAttribute('source', 'b');
    await flush(8);
    first(result([['v', 'STRING']], [['old']]));
    await flush(8);
    expect(text(el)).toContain('new');
    expect(text(el)).not.toContain('old');
  });
});

describe('<dbx-kpi>', () => {
  it('renders a formatted aggregate with its label', async () => {
    const f = installFetch(() => result([[KPI_ALIAS, 'DECIMAL']], [[98765.4]]));
    const el = await mount('dbx-kpi', { source: 'invoices', agg: 'sum', column: 'balance_due', label: 'Open AR', format: 'currency', filters: '[{"column":"status","op":"!=","value":"PAID"}]' });
    expect(f.specs[0]).toEqual({
      source: 'invoices',
      aggregates: [{ fn: 'sum', column: 'balance_due', as: KPI_ALIAS }],
      filters: [{ column: 'status', op: '!=', value: 'PAID' }],
    });
    expect(text(el)).toBe('Open AR$98,765.40');
    expect(el.value).toBe(98765.4);
  });

  it('defaults to COUNT(*) with integer format', async () => {
    const f = installFetch(() => result([[KPI_ALIAS, 'LONG']], [[1234]]));
    const el = await mount('dbx-kpi', { source: 'invoices', heading: 'Invoices' });
    expect(f.specs[0]!.aggregates).toEqual([{ fn: 'count', as: KPI_ALIAS }]);
    expect(text(el)).toBe('Invoices1,234');
  });

  it('shows — for a NULL aggregate and for no rows', async () => {
    installFetch(() => result([[KPI_ALIAS, 'DECIMAL']], [[null]]));
    expect(text(await mount('dbx-kpi', { source: 's', agg: 'sum', column: 'x' }))).toBe('—No data');
    installFetch(() => result([[KPI_ALIAS, 'DECIMAL']], []));
    expect(text(await mount('dbx-kpi', { source: 's', agg: 'avg', column: 'x' }))).toBe('—No data');
  });

  it('validates configuration and shows loading + error states', async () => {
    installFetch(never);
    expect(text(await mount('dbx-kpi', { source: 's' }))).toBe('Loading…');
    expect(text(await mount('dbx-kpi', { source: 's', agg: 'sum' }))).toContain('requires a column');
    expect(text(await mount('dbx-kpi', { source: 's', agg: 'median', column: 'x' }))).toContain('agg must be one of');
    expect(text(await mount('dbx-kpi', { source: 's', format: 'money' }))).toContain('Invalid format');
    installFetch(() => ({ status: 502, body: { error: 'The data query failed', code: 'UPSTREAM_ERROR' } }));
    expect(text(await mount('dbx-kpi', { source: 's' }))).toBe('The data query failed');
  });

  it('re-queries on attribute change', async () => {
    const f = installFetch(() => result([[KPI_ALIAS, 'LONG']], [[1]]));
    const el = await mount('dbx-kpi', { source: 's' });
    el.setAttribute('filters', '[{"column":"a","op":"is_null"}]');
    await flush();
    expect(f.specs).toHaveLength(2);
    expect(f.specs[1]!.filters).toEqual([{ column: 'a', op: 'is_null' }]);
  });
});

describe('<dbx-chart>', () => {
  const data = result([['customer_name', 'STRING'], [CHART_ALIAS, 'DECIMAL']], [['Acme', 300], ['Blue', -50], ['Cedar', null], [XSS, 20]]);

  it('renders bars from a grouped aggregate query', async () => {
    const f = installFetch(() => data);
    const el = await mount('dbx-chart', { source: 'invoices', x: 'customer_name', y: 'balance_due', agg: 'sum', limit: '10', format: 'currency', heading: 'Top balances' });
    expect(f.specs[0]).toEqual({
      source: 'invoices',
      select: ['customer_name'],
      groupBy: ['customer_name'],
      aggregates: [{ fn: 'sum', column: 'balance_due', as: CHART_ALIAS }],
      orderBy: [{ column: CHART_ALIAS, dir: 'desc' }],
      limit: 11,
    });
    const bars = shadow(el).querySelectorAll('path.bar');
    expect(bars).toHaveLength(3); // the NULL value draws no bar
    expect(shadow(el).querySelector('svg')!.getAttribute('aria-label')).toBe('Top balances: sum of balance_due by customer_name, 4 points');
    expect(shadow(el).querySelectorAll('.tick').length).toBeGreaterThan(3);
    expect(shadow(el).querySelector('img')).toBeNull();
    expect(el.points.map((p) => p.value)).toEqual([300, -50, null, 20]);
  });

  it('shows a tooltip on hover with the formatted value', async () => {
    installFetch(() => data);
    const el = await mount('dbx-chart', { source: 's', x: 'customer_name', y: 'v', agg: 'sum', format: 'currency' });
    const hit = shadow(el).querySelector('rect.hit[data-index="0"]')!;
    hit.dispatchEvent(new Event('pointerenter'));
    const tip = shadow(el).querySelector<HTMLElement>('.tip')!;
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe('Acme$300.00');
    hit.dispatchEvent(new Event('pointerleave'));
    expect(tip.hidden).toBe(true);
  });

  it('renders a line with a crosshair and breaks on nulls', async () => {
    const f = installFetch(() => result([['month', 'STRING'], ['amt', 'DOUBLE']], [['2026-03', 3], ['2026-02', null], ['2026-01', 1]]));
    const el = await mount('dbx-chart', { source: 's', type: 'line', x: 'month', y: 'amt' });
    expect(f.specs[0]).toEqual({ source: 's', select: ['month', 'amt'], orderBy: [{ column: 'month', dir: 'desc' }], limit: 51 });
    expect(shadow(el).querySelectorAll('circle.dot')).toHaveLength(2);
    expect(shadow(el).querySelector('path.line')!.getAttribute('d')!.match(/M/g)).toHaveLength(2);
    shadow(el).querySelector('rect.hit[data-index="2"]')!.dispatchEvent(new Event('pointerenter'));
    expect(shadow(el).querySelector('.crosshair')!.getAttribute('visibility')).toBe('visible');
  });

  it('labels a monthly TIMESTAMP x axis as months', async () => {
    installFetch(() => result([['month', 'TIMESTAMP'], ['sales', 'DECIMAL']], [['2026-12-01T00:00:00.000Z', 3], ['2026-11-01T00:00:00.000Z', 2]]));
    const el = await mount('dbx-chart', { source: 'monthly_sales', type: 'line', x: 'month', y: 'sales', locale: 'en-US' });
    const labels = [...shadow(el).querySelectorAll('svg text')].map((t) => t.textContent ?? '');
    expect(labels.some((l) => l.startsWith('Nov 2026'))).toBe(true);
    expect(labels.some((l) => l.startsWith('Dec 2026'))).toBe(true);
    expect(labels.join(' ')).not.toContain('T00:00');
  });

  it('toggles to an accessible table view', async () => {
    installFetch(() => data);
    const el = await mount('dbx-chart', { source: 's', x: 'customer_name', y: 'v', agg: 'sum' });
    shadow(el).querySelector<HTMLButtonElement>('[data-action="toggle-view"]')!.click();
    expect(shadow(el).querySelector('svg')).toBeNull();
    expect(shadow(el).querySelectorAll('tbody tr')).toHaveLength(4);
    expect(text(el)).toContain('Acme');
  });

  it('handles empty, invalid and error states', async () => {
    installFetch(() => result([['x', 'STRING'], ['y', 'INT']], []));
    expect(text(await mount('dbx-chart', { source: 's', x: 'x', y: 'y' }))).toContain('No data');
    expect(text(await mount('dbx-chart', { source: 's', x: 'x' }))).toContain('y is required');
    expect(text(await mount('dbx-chart', { source: 's', x: 'x', y: 'y', type: 'pie' }))).toContain('Invalid chart type');
    expect(text(await mount('dbx-chart', { source: 's', y: 'y' }))).toContain('Missing required attribute "x"');
    installFetch(() => ({ status: 400, body: { error: 'The query references a column that does not exist in this source', code: 'UNKNOWN_COLUMN' } }));
    expect(text(await mount('dbx-chart', { source: 's', x: 'x', y: 'y' }))).toContain('does not exist');
  });

  it('re-queries on attribute change', async () => {
    const f = installFetch(() => data);
    const el = await mount('dbx-chart', { source: 's', x: 'customer_name', agg: 'count' });
    el.setAttribute('limit', '5');
    await flush();
    expect(f.specs.at(-1)).toMatchObject({ limit: 6 });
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

describe('<dbx-invoice-list>', () => {
  it('queries the invoices preset with filters and renders badges, hiding the id column', async () => {
    const f = installFetch(() => INVOICES);
    const el = await mount('dbx-invoice-list', { status: 'PAST_DUE', 'page-size': '10' });
    expect(rowSpecs(f.specs)[0]).toMatchObject({
      source: 'invoices',
      select: ['invoice_id', 'invoice_number', 'customer_name', 'invoice_date', 'due_date', 'total_amount', 'balance_due', 'status'],
      filters: [{ column: 'status', op: '=', value: 'PAST_DUE' }],
      limit: 11,
      offset: 0,
    });
    expect(rowSpecs(f.specs)[0]!.orderBy![0]).toEqual({ column: 'invoice_date', dir: 'desc' });
    expect(shadow(el).querySelectorAll('thead th')).toHaveLength(7);
    expect(shadow(el).querySelector('.badge.past-due')?.textContent).toBe('PAST DUE');
    expect(text(el)).toContain('$1,000.00');
    expect(text(el)).toContain('Dec 1, 2026');
  });

  it('styles the real status values (Partially Paid, Written Off, Overdue)', async () => {
    installFetch(() =>
      result(INVOICE_COLS, [
        [1, 'INV-000001', 'Acme', '2026-11-01', '2026-12-01', 10, 5, 'Partially Paid'],
        [2, 'INV-000002', 'Blue', '2026-01-01', '2026-02-01', 10, 0, 'Written Off'],
        [3, 'INV-000003', 'Cedar', '2026-10-01', '2026-11-01', 10, 10, 'Overdue'],
      ]),
    );
    const el = await mount('dbx-invoice-list', {});
    expect(shadow(el).querySelector('.badge.partially-paid')?.textContent).toBe('Partially Paid');
    expect(shadow(el).querySelector('.badge.written-off')?.textContent).toBe('Written Off');
    expect(shadow(el).querySelector('.badge.overdue')?.textContent).toBe('Overdue');
    expect(shadow(el).querySelector('tbody td.wrap')?.textContent).toBe('Acme'); // long customer names wrap
  });

  it('emits dbx-invoice-select and highlights the row without re-querying', async () => {
    const f = installFetch(() => INVOICES);
    const el = await mount('dbx-invoice-list', {});
    const events: { invoiceId: unknown }[] = [];
    el.addEventListener('dbx-invoice-select', (e) => events.push((e as CustomEvent).detail));
    (shadow(el).querySelectorAll('tbody tr')[1] as HTMLElement).click();
    await flush();
    expect(events[0]).toMatchObject({ invoiceId: 'INV-2', invoice: { customer_name: 'Blue' } });
    expect(el.getAttribute('selected')).toBe('INV-2');
    expect(shadow(el).querySelectorAll('tbody tr')[1]!.getAttribute('aria-selected')).toBe('true');
    expect(rowSpecs(f.specs)).toHaveLength(1);
  });

  it('keeps the selection on rows appended as the list scrolls', async () => {
    const many = (spec: QuerySpec) => {
      if (spec.aggregates) return result([['n', 'LONG']], [[6]]);
      const off = spec.offset ?? 0;
      const all = Array.from({ length: 6 }, (_, i) => [`INV-${i}`, `N-${i}`, 'Acme', '2026-12-01', '2027-01-01', 10, 10, 'Open']);
      return result(INVOICE_COLS, all.slice(off, off + (spec.limit ?? 6)));
    };
    installFetch(many);
    const el = await mount('dbx-invoice-list', { 'page-size': '2', selected: 'INV-3' });
    expect(shadow(el).querySelectorAll('tbody tr[aria-selected="true"]')).toHaveLength(0);
    await el.loadMore();
    expect(shadow(el).querySelectorAll('tbody tr')[3]!.getAttribute('aria-selected')).toBe('true');
    el.setAttribute('selected', 'INV-0');
    expect(shadow(el).querySelectorAll('tbody tr')[0]!.getAttribute('aria-selected')).toBe('true');
    expect(shadow(el).querySelectorAll('tbody tr[aria-selected="true"]')).toHaveLength(1);
  });

  it('supports column remapping and shows an empty state', async () => {
    const f = installFetch(() => result([['open_amount', 'DECIMAL']], []));
    const el = await mount('dbx-invoice-list', { 'column-map': '{"balance":"open_amount"}', source: 'fact_invoices' });
    expect(f.specs.at(-1)!.select).toContain('open_amount');
    expect(f.specs.at(-1)!.source).toBe('fact_invoices');
    expect(text(el)).toContain('No invoices found');
    expect(text(await mount('dbx-invoice-list', { 'column-map': '[1]' }))).toContain('column-map attribute must be a JSON object');
  });
});

describe('<dbx-invoice-detail>', () => {
  const LINES = result([['invoice_line_id', 'LONG'], ['description', 'STRING'], ['quantity', 'INT'], ['unit_price', 'DECIMAL'], ['line_total', 'DECIMAL']], [
    [1, 'Analytics subscription', 1, 600, 600],
    [2, XSS, 2, 200, 400],
  ]);
  const handler = (spec: { source: string; filters?: { value?: unknown }[] }) => {
    const id = spec.filters?.[0]?.value;
    if (spec.source === 'invoice_lines') return id === 'INV-1' ? LINES : result(LINES.columns.map((c) => [c.name, c.type]), []);
    return result(INVOICE_COLS, INVOICES.rows.filter((r) => r[0] === id));
  };

  it('prompts for a selection when no id is set, without querying', async () => {
    const f = installFetch(handler);
    const el = await mount('dbx-invoice-detail', {});
    expect(text(el)).toContain('Select an invoice');
    expect(f.specs).toHaveLength(0);
  });

  it('renders the header and line items', async () => {
    const f = installFetch(handler);
    const el = await mount('dbx-invoice-detail', { 'invoice-id': 'INV-1' });
    expect(f.specs.map((s) => s.source).sort()).toEqual(['invoice_lines', 'invoices']);
    const t = text(el);
    expect(t).toContain('2026-0001');
    expect(t).toContain('PAST DUE');
    expect(t).toContain('Acme');
    expect(t).toContain('$250.00');
    expect(t).toContain('Line items (2)');
    const heads = [...shadow(el).querySelectorAll('.lines thead th')].map((th) => th.textContent);
    expect(heads).toEqual(['Description', 'Qty', 'Unit price', 'Amount']); // line id orders, not shown
    expect(shadow(el).querySelector('img')).toBeNull();
    expect(t).toContain(XSS);
  });

  it('shows not-found for an unknown id', async () => {
    installFetch(handler);
    expect(text(await mount('dbx-invoice-detail', { 'invoice-id': 'INV-404' }))).toContain('Invoice INV-404 was not found');
  });

  it('shows "No line items" when an invoice has none, and errors from the proxy', async () => {
    installFetch(handler);
    expect(text(await mount('dbx-invoice-detail', { 'invoice-id': 'INV-2' }))).toContain('No line items');
    installFetch(() => ({ status: 504, body: { error: 'The query took too long', code: 'TIMEOUT' } }));
    expect(text(await mount('dbx-invoice-detail', { 'invoice-id': 'INV-2' }))).toContain('took too long');
  });

  it('follows a list via the for attribute', async () => {
    installFetch((spec) => (spec.source === 'invoices' && !spec.filters?.some((f) => f.column === 'invoice_id') ? INVOICES : handler(spec)));
    const list = await mount('dbx-invoice-list', { id: 'inv-list' });
    const detail = await mount('dbx-invoice-detail', { for: 'inv-list' });
    (shadow(list).querySelector('tbody tr') as HTMLElement).click();
    await flush();
    expect(detail.getAttribute('invoice-id')).toBe('INV-1');
    expect(text(detail)).toContain('Line items (2)');
    // Events from other lists are ignored.
    const other = await mount('dbx-invoice-list', { id: 'other' });
    (shadow(other).querySelectorAll('tbody tr')[1] as HTMLElement).click();
    await flush();
    expect(detail.getAttribute('invoice-id')).toBe('INV-1');
    detail.remove();
  });
});
