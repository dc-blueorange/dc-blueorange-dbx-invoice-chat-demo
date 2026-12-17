import {
  chartGeometry,
  chartLimitNote,
  chartPoints,
  chartSnapshot,
  chartSpec,
  emptySnapshot,
  formatValue,
  humanize,
  parseOrderBy,
  type AggFn,
  type ChartConfig,
  type ChartGeometry,
  type ChartPoint,
  type ChartType,
  type Filter,
  type OrderBy,
  type ValueFormat,
  type WidgetSnapshot,
} from '@dbx-widgets/core';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDbxQuery, useDbxSnapshot } from './context.js';
import { DataTable } from './DataTable.js';
import { Frame, StateMessage, useSpec, type CommonProps } from './frame.js';

export interface DbxChartProps extends CommonProps {
  source: string;
  type?: ChartType;
  x: string;
  y?: string;
  agg?: AggFn;
  filters?: Filter[];
  orderBy?: string | OrderBy[];
  limit?: number;
  /** Format for values and y-axis ticks. */
  format?: ValueFormat;
  height?: number;
}

const FALLBACK_WIDTH = 560;
const MAX_BAR_WIDTH = 56;

function barPath(x: number, y: number, w: number, hgt: number, negative: boolean): string {
  if (hgt <= 0 || w <= 0) return '';
  const r = Math.min(4, w / 2, hgt);
  return negative
    ? `M${x},${y}V${y + hgt - r}Q${x},${y + hgt} ${x + r},${y + hgt}H${x + w - r}Q${x + w},${y + hgt} ${x + w},${y + hgt - r}V${y}Z`
    : `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`;
}

function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width || FALLBACK_WIDTH];
}

/** Dependency-free SVG bar/line chart with hover tooltips and a table view. */
export function DbxChart({ source, type = 'bar', x, y, agg, filters, orderBy, limit, format = 'number', height = 260, ...common }: DbxChartProps) {
  const { value: cfg, error: configError } = useSpec<ChartConfig>(
    () => {
      const c: ChartConfig = {
        source,
        type,
        x,
        ...(y ? { y } : {}),
        ...(agg ? { agg } : {}),
        filters,
        orderBy: typeof orderBy === 'string' ? parseOrderBy(orderBy) : orderBy,
        limit,
      };
      chartSpec(c); // validate early
      return c;
    },
    [source, type, x, y, agg, filters, orderBy, limit],
  );
  const spec = useMemo(() => (cfg ? chartSpec(cfg) : null), [cfg]);
  const { data, error, loading } = useDbxQuery(spec);
  const points = useMemo(() => (data && cfg ? chartPoints(data, cfg, { locale: common.locale }) : []), [data, cfg, common.locale]);
  const [showTable, setShowTable] = useState(false);
  const [hover, setHover] = useState<{ point: ChartPoint; x: number; y: number } | null>(null);
  const [ref, width] = useWidth();
  const fmtOpts = { locale: common.locale, currency: common.currency };
  const yLabel = cfg?.agg ? `${cfg.agg}${cfg.y ? ` of ${cfg.y}` : ''}` : (cfg?.y ?? 'value');

  const snapshot: WidgetSnapshot | null =
    configError || error || !data
      ? null
      : !points.length
        ? emptySnapshot('dbx-chart', common.heading, 'No data')
        : chartSnapshot({ title: common.heading, type, xLabel: humanize(x), yLabel, points: points.map((p) => ({ label: p.label, text: formatValue(p.value, format, fmtOpts) })), limitNote: cfg && data ? chartLimitNote(cfg, data.rows.length) : undefined });
  // While a reload is in flight the previous data is still on screen, but `snapshot` may already pair it
  // with the new page, sort, filters or props: report nothing until the new data arrives.
  useDbxSnapshot(loading ? null : snapshot);

  let body;
  if (configError || error) body = <StateMessage kind="error">{(configError ?? error)!.message}</StateMessage>;
  else if (!data) body = <StateMessage kind="loading">Loading…</StateMessage>;
  else if (!points.length) body = <StateMessage kind="empty">No data</StateMessage>;
  else if (showTable)
    body = (
      <DataTable
        columns={[{ name: x, type: 'STRING' }, { name: yLabel, type: 'DOUBLE' }]}
        rows={points.map((p) => [p.label, p.value])}
        formats={{ [yLabel]: format }}
        {...fmtOpts}
      />
    );
  else {
    const g = chartGeometry(points, { type, width, height, locale: common.locale, currency: format === 'currency' ? (common.currency ?? 'USD') : false });
    body = (
      <div className="dbx-chart-wrap">
        <ChartSvg g={g} type={type} points={points} label={`${common.heading ?? 'Chart'}: ${yLabel} by ${x}, ${points.length} points`} onHover={setHover} hover={hover} />
        {hover ? (
          <div className="dbx-tip" role="tooltip" style={{ left: `${(hover.x / g.width) * 100}%`, top: hover.y }}>
            {hover.point.label}
            <b>{formatValue(hover.point.value, format, fmtOpts)}</b>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <Frame {...common} busy={loading}>
      {data && points.length ? (
        <div className="dbx-toolbar">
          <button type="button" className="dbx-btn" data-action="toggle-view" aria-pressed={showTable} onClick={() => setShowTable((v) => !v)}>
            {showTable ? 'Chart' : 'Table'}
          </button>
        </div>
      ) : null}
      <div ref={ref}>{body}</div>
    </Frame>
  );
}

interface ChartSvgProps {
  g: ChartGeometry;
  type: ChartType;
  points: ChartPoint[];
  label: string;
  hover: { point: ChartPoint } | null;
  onHover: (h: { point: ChartPoint; x: number; y: number } | null) => void;
}

function ChartSvg({ g, type, points, label, hover, onHover }: ChartSvgProps) {
  const step = (g.plot.right - g.plot.left) / Math.max(1, points.length);
  const plotH = g.plot.bottom - g.plot.top;
  const hoverIndex = hover ? points.indexOf(hover.point) : -1;
  return (
    <svg className="dbx-chart" viewBox={`0 0 ${g.width} ${g.height}`} height={g.height} role="img" aria-label={label}>
      <g aria-hidden="true">
        {g.yTicks.map((t, i) => (
          <g key={i}>
            <line className="dbx-grid" x1={g.plot.left} x2={g.plot.right} y1={t.y} y2={t.y} />
            <text className="dbx-tick" x={g.plot.left - 8} y={t.y} textAnchor="end" dominantBaseline="middle">
              {t.label}
            </text>
          </g>
        ))}
        <line className="dbx-zero" x1={g.plot.left} x2={g.plot.right} y1={g.zeroY} y2={g.zeroY} />
        {g.xLabels.map((l, i) => (
          <text key={i} className="dbx-tick" x={l.x} y={g.plot.bottom + 18} textAnchor="middle">
            <title>{l.full}</title>
            {l.label}
          </text>
        ))}
      </g>
      {hoverIndex >= 0 && type === 'bar' ? <rect className="dbx-hover-band" x={g.plot.left + hoverIndex * step} y={g.plot.top} width={step} height={plotH} /> : null}
      {hoverIndex >= 0 && type === 'line' ? (
        <line className="dbx-crosshair" x1={g.plot.left + hoverIndex * step + step / 2} x2={g.plot.left + hoverIndex * step + step / 2} y1={g.plot.top} y2={g.plot.bottom} />
      ) : null}
      <g>
        {type === 'bar'
          ? g.bars.map((b, i) => {
              const w = Math.min(b.width, MAX_BAR_WIDTH);
              const d = barPath(b.x + (b.width - w) / 2, b.y, w, b.height, (b.point.value ?? 0) < 0);
              return d ? <path key={i} className="dbx-bar" d={d} data-index={i} /> : null;
            })
          : (
            <>
              <path className="dbx-line" d={g.linePath} />
              {g.dots.map((d, i) => (
                <circle key={i} className="dbx-dot" cx={d.x} cy={d.y} r={4} />
              ))}
            </>
          )}
      </g>
      <g>
        {points.map((point, i) => {
          const cx = g.plot.left + i * step + step / 2;
          const bar = g.bars[i];
          const dot = g.dots.find((d) => d.point === point);
          const ty = type === 'bar' ? Math.min(bar?.y ?? g.zeroY, g.zeroY) : (dot?.y ?? g.zeroY);
          return (
            <rect
              key={i}
              className="dbx-hit"
              data-index={i}
              x={g.plot.left + i * step}
              y={g.plot.top}
              width={step}
              height={plotH}
              onPointerEnter={() => onHover({ point, x: cx, y: ty })}
              onPointerLeave={() => onHover(null)}
            />
          );
        })}
      </g>
    </svg>
  );
}
