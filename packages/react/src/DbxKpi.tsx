import { EMPTY_VALUE, formatValue, kpiSpec, kpiValue, type AggFn, type Filter, type ValueFormat } from '@dbx-widgets/core';
import { Frame, StateMessage, useSpec, type CommonProps } from './frame.js';
import { useDbxQuery } from './context.js';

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
  if (configError || error) body = <StateMessage kind="error">{(configError ?? error)!.message}</StateMessage>;
  else if (!data) body = <StateMessage kind="loading">Loading…</StateMessage>;
  else {
    const value = kpiValue(data);
    body = (
      <div className="dbx-kpi">
        {title ? <div className="dbx-kpi-label">{title}</div> : null}
        <div className={`dbx-kpi-value${value === null ? ' dbx-empty' : ''}`} data-value={value ?? ''}>
          {value === null ? EMPTY_VALUE : formatValue(value, fmt, { locale: common.locale, currency: common.currency })}
        </div>
        {value === null ? <div className="dbx-hint">No data</div> : null}
      </div>
    );
  }
  return (
    <Frame {...common} showHeading={false} busy={loading}>
      {body}
    </Frame>
  );
}
