import {
  chartGeometry,
  chartLimitNote,
  chartPoints,
  chartSnapshot,
  chartSpec,
  formatValue,
  humanize,
  isFormat,
  parseAgg,
  parseFilters,
  parseIntAttr,
  parseOrderBy,
  type ChartConfig,
  type ChartGeometry,
  type ChartPoint,
  type ValueFormat,
} from '@dbx-widgets/core';
import { COMMON_ATTRIBUTES, DbxElement } from './base.js';
import { h, s } from './dom.js';
import { renderTable } from './render-table.js';

const FALLBACK_WIDTH = 560;
const MAX_BAR_WIDTH = 56;
const RADIUS = 4;

/** Bar path with 4px rounded data-end (top for positive, bottom for negative), square at the baseline. */
function barPath(x: number, y: number, w: number, hgt: number, negative: boolean): string {
  if (hgt <= 0 || w <= 0) return '';
  const r = Math.min(RADIUS, w / 2, hgt);
  if (!negative) {
    return `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`;
  }
  return `M${x},${y}V${y + hgt - r}Q${x},${y + hgt} ${x + r},${y + hgt}H${x + w - r}Q${x + w},${y + hgt} ${x + w},${y + hgt - r}V${y}Z`;
}

/**
 * `<dbx-chart source="invoices" type="bar" x="customer_name" y="balance_due" agg="sum" limit="10" format="currency">`
 * Dependency-free SVG bar/line chart with hover tooltips and a table view.
 */
export class DbxChart extends DbxElement {
  static override styles = /* css */ `
    .wrap { position: relative; }
    svg { display: block; width: 100%; overflow: visible; }
    .grid { stroke: var(--_grid); stroke-width: 1; }
    .zero { stroke: var(--_muted); stroke-width: 1; opacity: .6; }
    .tick { fill: var(--_muted); font-size: 11px; font-variant-numeric: tabular-nums; }
    .bar { fill: var(--_series); }
    .line { fill: none; stroke: var(--_series); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
    .dot { fill: var(--_series); stroke: var(--_surface); stroke-width: 2; }
    .hit { fill: transparent; cursor: default; }
    .hit:hover + .hover-band, .hover-band.on { opacity: 1; }
    .hover-band { fill: var(--_text); opacity: 0; pointer-events: none; fill-opacity: .05; }
    .crosshair { stroke: var(--_muted); stroke-width: 1; stroke-dasharray: 3 3; pointer-events: none; }
    .tip {
      position: absolute; pointer-events: none; transform: translate(-50%, calc(-100% - 10px));
      background: var(--_surface); color: var(--_text); border: 1px solid var(--_border); border-radius: min(6px, var(--_radius));
      padding: 6px 9px; font-size: 12px; white-space: nowrap; box-shadow: 0 2px 8px rgb(0 0 0 / .12);
    }
    .tip b { display: block; font-variant-numeric: tabular-nums; font-size: 13px; }
    .toolbar { position: absolute; top: 12px; right: 12px; }
    /* Keep a long heading clear of the Table/Chart toggle (wider when buttons are uppercase). */
    .heading { padding-right: 84px; }
    .toolbar .btn { font-size: 12px; padding: 2px 8px; }
  `;

  static get observedAttributes(): string[] {
    return [...COMMON_ATTRIBUTES, 'source', 'type', 'x', 'y', 'agg', 'filters', 'order-by', 'limit', 'format', 'height'];
  }

  /** Last loaded points. */
  points: ChartPoint[] = [];
  /** Rows the chart query returned (one beyond the limit means more categories exist than are shown). */
  #rows = 0;
  private showTable = false;
  private resizeObserver: ResizeObserver | undefined;
  private lastWidth = 0;

  private config(): ChartConfig {
    const type = this.attr('type') ?? 'bar';
    if (type !== 'bar' && type !== 'line') throw new Error(`Invalid chart type "${type}" (use bar or line)`);
    const agg = parseAgg(this.attr('agg'));
    const y = this.attr('y');
    return {
      source: this.requireAttr('source'),
      type,
      x: this.requireAttr('x'),
      ...(y ? { y } : {}),
      ...(agg ? { agg } : {}),
      filters: parseFilters(this.attr('filters')),
      orderBy: parseOrderBy(this.attr('order-by')),
      limit: parseIntAttr(this.attr('limit'), 50, 1, 500),
    };
  }

  private valueFormat(): ValueFormat {
    const f = this.attr('format') ?? 'number';
    if (!isFormat(f)) throw new Error(`Invalid format "${f}"`);
    return f;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (typeof ResizeObserver !== 'undefined' && !this.resizeObserver) {
      this.resizeObserver = new ResizeObserver(() => {
        const w = this.content.clientWidth;
        if (w > 0 && Math.abs(w - this.lastWidth) > 4 && this.points.length && !this.showTable) this.draw();
      });
      this.resizeObserver.observe(this.content);
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
  }

  protected async load(signal: AbortSignal): Promise<void> {
    const cfg = this.config();
    this.valueFormat();
    const result = await this.query(chartSpec(cfg), signal);
    this.points = chartPoints(result, cfg, { locale: this.attr('locale') ?? undefined });
    this.#rows = result.rows.length;
    if (!this.points.length) {
      this.renderState('empty', 'No data');
      return;
    }
    this.draw();
  }

  private draw(): void {
    const cfg = this.config();
    const fmt = this.valueFormat();
    const fmtOpts = this.formatOptions;
    const yLabelText = cfg.agg ? `${cfg.agg}${cfg.y ? ` of ${cfg.y}` : ''}` : (cfg.y ?? 'value');
    this.setSnapshot(
      chartSnapshot({
        title: this.attr('heading'),
        type: cfg.type,
        xLabel: humanize(cfg.x),
        yLabel: yLabelText,
        points: this.points.map((p) => ({ label: p.label, text: formatValue(p.value, fmt, fmtOpts) })),
        limitNote: chartLimitNote(cfg, this.#rows),
      }),
    );
    const toggle = h(
      'div',
      { class: 'toolbar' },
      h('button', { type: 'button', class: 'btn', 'data-action': 'toggle-view', 'aria-pressed': String(this.showTable), onclick: () => { this.showTable = !this.showTable; this.draw(); } }, this.showTable ? 'Chart' : 'Table'),
    );
    const yLabel = cfg.agg ? `${cfg.agg}${cfg.y ? ` of ${cfg.y}` : ''}` : (cfg.y ?? 'value');

    if (this.showTable) {
      this.show(
        toggle,
        renderTable({
          columns: [{ name: cfg.x, type: 'STRING' }, { name: yLabel, type: 'DOUBLE' }],
          rows: this.points.map((p) => [p.label, p.value]),
          formats: { [yLabel]: fmt },
          ...fmtOpts,
        }),
      );
      return;
    }

    const width = this.content.clientWidth || FALLBACK_WIDTH;
    this.lastWidth = width;
    const height = parseIntAttr(this.attr('height'), 260, 120, 1200);
    const g = chartGeometry(this.points, { type: cfg.type, width, height, locale: fmtOpts.locale, currency: fmt === 'currency' ? (fmtOpts.currency ?? 'USD') : false });
    const wrap = h('div', { class: 'wrap' });
    const tip = h('div', { class: 'tip', role: 'tooltip', hidden: true });
    const svg = this.renderSvg(g, cfg.type, (point, x, y) => {
      if (!point) {
        tip.hidden = true;
        return;
      }
      tip.replaceChildren(document.createTextNode(point.label), h('b', {}, formatValue(point.value, fmt, fmtOpts)));
      tip.style.left = `${(x / width) * 100}%`;
      tip.style.top = `${y}px`;
      tip.hidden = false;
    });
    svg.setAttribute('aria-label', `${this.attr('heading') ?? 'Chart'}: ${yLabel} by ${cfg.x}, ${this.points.length} points`);
    wrap.append(svg, tip);
    this.show(toggle, wrap);
  }

  private renderSvg(g: ChartGeometry, type: ChartConfig['type'], onHover: (p: ChartPoint | null, x: number, y: number) => void): SVGSVGElement {
    const svg = s('svg', { viewBox: `0 0 ${g.width} ${g.height}`, height: g.height, role: 'img', part: 'svg' });
    const grid = s('g', { 'aria-hidden': 'true' });
    for (const t of g.yTicks) {
      grid.append(
        s('line', { class: 'grid', x1: g.plot.left, x2: g.plot.right, y1: t.y, y2: t.y }),
        s('text', { class: 'tick', x: g.plot.left - 8, y: t.y, 'text-anchor': 'end', 'dominant-baseline': 'middle' }, t.label),
      );
    }
    grid.append(s('line', { class: 'zero', x1: g.plot.left, x2: g.plot.right, y1: g.zeroY, y2: g.zeroY }));
    for (const xl of g.xLabels) {
      grid.append(s('text', { class: 'tick', x: xl.x, y: g.plot.bottom + 18, 'text-anchor': 'middle' }, s('title', {}, xl.full), xl.label));
    }
    svg.append(grid);

    const marks = s('g', { class: 'marks' });
    const hits = s('g', { class: 'hits' });
    const step = (g.plot.right - g.plot.left) / Math.max(1, this.points.length);
    const crosshair = s('line', { class: 'crosshair', y1: g.plot.top, y2: g.plot.bottom, visibility: 'hidden' });

    if (type === 'bar') {
      g.bars.forEach((b, i) => {
        const w = Math.min(b.width, MAX_BAR_WIDTH);
        const x = b.x + (b.width - w) / 2;
        const negative = (b.point.value ?? 0) < 0;
        const d = barPath(x, b.y, w, b.height, negative);
        if (d) marks.append(s('path', { class: 'bar', d, 'data-index': i, 'data-value': b.point.value ?? '' }));
        // Hit target: the whole band column, larger than the mark.
        const hit = s('rect', { class: 'hit', x: g.plot.left + i * step, y: g.plot.top, width: step, height: g.plot.bottom - g.plot.top, 'data-index': i });
        const band = s('rect', { class: 'hover-band', x: g.plot.left + i * step, y: g.plot.top, width: step, height: g.plot.bottom - g.plot.top });
        hit.addEventListener('pointerenter', () => onHover(b.point, x + w / 2, Math.min(b.y, g.zeroY)));
        hit.addEventListener('pointerleave', () => onHover(null, 0, 0));
        hits.append(hit, band);
      });
    } else {
      marks.append(s('path', { class: 'line', d: g.linePath }));
      for (const d of g.dots) marks.append(s('circle', { class: 'dot', cx: d.x, cy: d.y, r: 4 }));
      this.points.forEach((point, i) => {
        const dot = g.dots.find((d) => d.point === point);
        const cx = g.plot.left + i * step + step / 2;
        const hit = s('rect', { class: 'hit', x: g.plot.left + i * step, y: g.plot.top, width: step, height: g.plot.bottom - g.plot.top, 'data-index': i });
        hit.addEventListener('pointerenter', () => {
          crosshair.setAttribute('x1', String(cx));
          crosshair.setAttribute('x2', String(cx));
          crosshair.setAttribute('visibility', 'visible');
          onHover(point, cx, dot?.y ?? g.zeroY);
        });
        hit.addEventListener('pointerleave', () => {
          crosshair.setAttribute('visibility', 'hidden');
          onHover(null, 0, 0);
        });
        hits.append(hit);
      });
      svg.append(crosshair);
    }
    svg.append(marks, hits);
    return svg;
  }
}
