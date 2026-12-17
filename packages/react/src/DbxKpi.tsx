import { EMPTY_VALUE, formatValue, kpiSnapshot, kpiSpec, kpiValue, type AggFn, type Filter, type ValueFormat, type WidgetSnapshot } from '@dbx-widgets/core';
import { Frame, StateMessage, useSpec, type CommonProps } from './frame.js';
import { useDbxQuery, useDbxSnapshot } from './context.js';

export interface DbxKpiProps extends CommonProps {
  source: string;
  /** Default "count" (COUNT(*)). */
  agg?: AggFn;
  column?: string;
  filters?: Filter[];
  label?: string;
  format?: ValueFormat;
}

/** A single aggregated number. Shows "—" when the aggregate is NULL or there are no rows. */
export function DbxKpi({ source, agg = 'count', column, filters, label, format, ...common }: DbxKpiProps) {
  const { value: spec, error: configError } = useSpec(() => {
    if (!column && agg !== 'count') throw new Error(`agg "${agg}" requires a column`);
    return kpiSpec({ source, agg, ...(column ? { column } : {}), filters });
  }, [source, agg, column, filters]);
  const { data, error, loading } = useDbxQuery(spec);
  const fmt: ValueFormat = format ?? (agg === 'count' || agg === 'count_distinct' ? 'integer' : 'number');
  const title = label ?? common.heading;

  let body;
  let snapshot: WidgetSnapshot | null = null;
  if (configError || error) body = <StateMessage kind="error">{(configError ?? error)!.message}</StateMessage>;
  else if (!data) body = <StateMessage kind="loading">Loading…</StateMessage>;
  else {
    const value = kpiValue(data);
    const text = value === null ? EMPTY_VALUE : formatValue(value, fmt, { locale: common.locale, currency: common.currency });
    snapshot = kpiSnapshot({ label, title: common.heading, text: value === null ? 'No data' : text });
    body = (
      <div className="dbx-kpi">
        {title ? <div className="dbx-kpi-label">{title}</div> : null}
        <div className={`dbx-kpi-value${value === null ? ' dbx-empty' : ''}`} data-value={value ?? ''}>
          {text}
        </div>
        {value === null ? <div className="dbx-hint">No data</div> : null}
      </div>
    );
  }
  // While a reload is in flight the previous data is still on screen, but `snapshot` may already pair it
  // with the new page, sort, filters or props: report nothing until the new data arrives.
  useDbxSnapshot(loading ? null : snapshot);
  return (
    <Frame {...common} showHeading={false} busy={loading}>
      {body}
    </Frame>
  );
}
