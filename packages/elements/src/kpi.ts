import { EMPTY_VALUE, formatValue, isFormat, kpiSnapshot, kpiSpec, kpiValue, parseAgg, parseFilters } from '@dbx-widgets/core';
import { COMMON_ATTRIBUTES, DbxElement } from './base.js';
import { h } from './dom.js';

/**
 * `<dbx-kpi source="invoices" agg="sum" column="balance_due" label="Open receivables" format="currency"
 *   filters='[{"column":"balance_due","op":">","value":0}]'>`
 * Shows "—" when the aggregate is NULL (e.g. no matching rows).
 */
export class DbxKpi extends DbxElement {
  static override styles = /* css */ `
    .kpi { display: flex; flex-direction: column; gap: 4px; }
    .label { color: var(--_muted); font-size: 13px; }
    .value { font-size: var(--dbx-kpi-size, 30px); font-weight: 650; letter-spacing: -0.01em; font-variant-numeric: tabular-nums; line-height: 1.15; }
    .value.empty { color: var(--_muted); }
    .hint { color: var(--_muted); font-size: 12px; }
  `;

  static get observedAttributes(): string[] {
    return [...COMMON_ATTRIBUTES, 'source', 'agg', 'column', 'filters', 'label', 'format'];
  }

  /** Last loaded value (null when empty). */
  value: number | null = null;

  protected async load(signal: AbortSignal): Promise<void> {
    const agg = parseAgg(this.attr('agg')) ?? 'count';
    const format = this.attr('format') ?? (agg === 'count' || agg === 'count_distinct' ? 'integer' : 'number');
    if (!isFormat(format)) throw new Error(`Invalid format "${format}"`);
    const column = this.attr('column');
    if (!column && agg !== 'count') throw new Error(`agg "${agg}" requires a column attribute`);
    const spec = kpiSpec({ source: this.requireAttr('source'), agg, ...(column ? { column } : {}), filters: parseFilters(this.attr('filters')) });

    const result = await this.query(spec, signal);
    this.value = kpiValue(result);
    const label = this.attr('label') ?? this.attr('heading') ?? '';
    const text = this.value === null ? EMPTY_VALUE : formatValue(this.value, format, this.formatOptions);
    this.show(
      h(
        'div',
        { class: 'kpi', part: 'kpi' },
        label ? h('div', { class: 'label', part: 'label' }, label) : null,
        h('div', { class: `value${this.value === null ? ' empty' : ''}`, part: 'value', 'data-value': this.value ?? '' }, text),
        this.value === null ? h('div', { class: 'hint' }, 'No data') : null,
      ),
    );
    this.setSnapshot(kpiSnapshot({ label: this.attr('label'), title: this.attr('heading'), text: this.value === null ? 'No data' : text }));
  }

  /** The KPI renders `label` (or `heading`) itself, so the card heading stays hidden. */
  protected override headingText(): null {
    return null;
  }
}
