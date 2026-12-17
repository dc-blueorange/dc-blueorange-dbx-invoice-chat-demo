import { useInsertionEffect } from 'react';

/**
 * Styles for the React components, scoped under `.dbx-root` so they never leak into the host app.
 * Same CSS custom properties as the Web Components (`--dbx-accent`, `--dbx-font`, …).
 */
export const reactStyles = /* css */ `
.dbx-root {
  --_font: var(--dbx-font, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
  --_text: var(--dbx-text, #191919); --_muted: var(--dbx-muted, #666666); --_surface: var(--dbx-surface, #ffffff);
  --_subtle: var(--dbx-subtle, #f6f7f9); --_border: var(--dbx-border, #e3e6ea); --_accent: var(--dbx-accent, #1f5eff);
  --_series: var(--dbx-series-1, #257de0); --_grid: var(--dbx-grid, #ececec); --_good: var(--dbx-good, #0a7a2f);
  --_warn: var(--dbx-warning, #9a6200); --_bad: var(--dbx-critical, #b42318); --_radius: var(--dbx-radius, 10px);
  font: 14px/1.45 var(--_font); color: var(--_text); background: var(--_surface); border: 1px solid var(--_border);
  border-radius: var(--_radius); padding: 16px; position: relative; box-sizing: border-box; color-scheme: light;
}
.dbx-root[data-theme="dark"] {
  --_text: var(--dbx-text, #efefef); --_muted: var(--dbx-muted, #9c9c9c); --_surface: var(--dbx-surface, #191919);
  --_subtle: var(--dbx-subtle, #222428); --_border: var(--dbx-border, #34373c); --_accent: var(--dbx-accent, #5b8cff);
  --_series: var(--dbx-series-1, #338ced); --_grid: var(--dbx-grid, #2c2e33); --_good: var(--dbx-good, #3fbf62);
  --_warn: var(--dbx-warning, #e0a53a); --_bad: var(--dbx-critical, #f07167); color-scheme: dark;
}
@media (prefers-color-scheme: dark) {
  .dbx-root[data-theme="auto"] {
    --_text: var(--dbx-text, #efefef); --_muted: var(--dbx-muted, #9c9c9c); --_surface: var(--dbx-surface, #191919);
    --_subtle: var(--dbx-subtle, #222428); --_border: var(--dbx-border, #34373c); --_accent: var(--dbx-accent, #5b8cff);
    --_series: var(--dbx-series-1, #338ced); --_grid: var(--dbx-grid, #2c2e33); --_good: var(--dbx-good, #3fbf62);
    --_warn: var(--dbx-warning, #e0a53a); --_bad: var(--dbx-critical, #f07167); color-scheme: dark;
  }
}
.dbx-root *, .dbx-root *::before { box-sizing: border-box; }
.dbx-root .dbx-heading { margin: 0 0 12px; font-size: 15px; font-weight: 600; }
.dbx-root .dbx-state { color: var(--_muted); padding: 24px 8px; text-align: center; }
.dbx-root .dbx-state.dbx-error { color: var(--_bad); }
.dbx-root .dbx-state.dbx-loading::before {
  content: ""; display: inline-block; width: 12px; height: 12px; margin-right: 8px; vertical-align: -2px;
  border: 2px solid var(--_border); border-top-color: var(--_accent); border-radius: 50%; animation: dbx-spin .8s linear infinite;
}
@keyframes dbx-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .dbx-root .dbx-state.dbx-loading::before { animation: none; } }
.dbx-root[aria-busy="true"] .dbx-content { opacity: .55; transition: opacity .15s; }
.dbx-root .dbx-notice { margin-top: 8px; font-size: 12px; color: var(--_warn); }
.dbx-root .dbx-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.dbx-root .dbx-btn { font: inherit; font-size: 13px; color: inherit; background: var(--_surface); border: 1px solid var(--_border); border-radius: var(--dbx-button-radius, 6px); padding: 4px 10px; cursor: pointer; text-transform: var(--dbx-button-transform, none); }
.dbx-root .dbx-btn:hover:not(:disabled) { border-color: var(--_accent); color: var(--_accent); }
.dbx-root .dbx-btn:disabled { opacity: .45; cursor: default; }
.dbx-root .dbx-btn:focus-visible, .dbx-root th button:focus-visible, .dbx-root tr[tabindex]:focus-visible { outline: 2px solid var(--_accent); outline-offset: 1px; }
.dbx-root .dbx-scroll { overflow: auto; max-height: var(--dbx-table-max-height, 480px); border: 1px solid var(--_border); border-radius: min(8px, var(--_radius)); }
.dbx-root table { border-collapse: collapse; width: 100%; font-size: 13px; }
.dbx-root th, .dbx-root td { padding: 7px 10px; border-bottom: 1px solid var(--_border); text-align: left; white-space: nowrap; }
.dbx-root tbody tr:last-child td { border-bottom: none; }
.dbx-root th { position: sticky; top: 0; background: var(--_subtle); font-weight: 600; z-index: 1; }
.dbx-root th button { all: unset; cursor: pointer; display: inline-flex; gap: 4px; align-items: center; }
.dbx-root th[aria-sort="ascending"] .dbx-arrow::after { content: "▲"; font-size: 9px; }
.dbx-root th[aria-sort="descending"] .dbx-arrow::after { content: "▼"; font-size: 9px; }
.dbx-root .dbx-num { text-align: right; font-variant-numeric: tabular-nums; }
.dbx-root tr[tabindex] { cursor: pointer; }
.dbx-root tr[tabindex]:hover td, .dbx-root tr[aria-selected="true"] td { background: color-mix(in srgb, var(--_accent) 8%, transparent); }
.dbx-root .dbx-footer { display: flex; align-items: center; gap: 8px; justify-content: space-between; flex-wrap: wrap; margin-top: 10px; font-size: 13px; color: var(--_muted); }
.dbx-root .dbx-footer[hidden] { display: none; }
.dbx-root .dbx-status-error { color: var(--_bad); }
.dbx-root .dbx-sentinel { height: 1px; margin-top: -1px; }
.dbx-root .dbx-badge { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; background: var(--_subtle); color: var(--_muted); }
.dbx-root .dbx-badge.paid { color: var(--_good); background: color-mix(in srgb, var(--_good) 12%, transparent); }
.dbx-root .dbx-badge.past-due, .dbx-root .dbx-badge.overdue { color: var(--_bad); background: color-mix(in srgb, var(--_bad) 12%, transparent); }
.dbx-root .dbx-badge.open, .dbx-root .dbx-badge.partial, .dbx-root .dbx-badge.partially-paid { color: var(--_warn); background: color-mix(in srgb, var(--_warn) 14%, transparent); }
.dbx-root .dbx-badge.written-off { color: var(--_muted); background: var(--_subtle); }
/* KPI */
.dbx-root .dbx-kpi { display: flex; flex-direction: column; gap: 4px; }
.dbx-root .dbx-kpi-label { color: var(--_muted); font-size: 13px; }
.dbx-root .dbx-kpi-value { font-size: var(--dbx-kpi-size, 30px); font-weight: 650; letter-spacing: -0.01em; font-variant-numeric: tabular-nums; line-height: 1.15; }
.dbx-root .dbx-kpi-value.dbx-empty { color: var(--_muted); }
.dbx-root .dbx-hint { color: var(--_muted); font-size: 12px; }
/* chart */
.dbx-root .dbx-chart-wrap { position: relative; }
.dbx-root svg.dbx-chart { display: block; width: 100%; overflow: visible; }
.dbx-root .dbx-grid { stroke: var(--_grid); stroke-width: 1; }
.dbx-root .dbx-zero { stroke: var(--_muted); stroke-width: 1; opacity: .6; }
.dbx-root .dbx-tick { fill: var(--_muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.dbx-root .dbx-bar { fill: var(--_series); }
.dbx-root .dbx-line { fill: none; stroke: var(--_series); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.dbx-root .dbx-dot { fill: var(--_series); stroke: var(--_surface); stroke-width: 2; }
.dbx-root .dbx-hit { fill: transparent; }
.dbx-root .dbx-hover-band { fill: var(--_text); fill-opacity: .05; pointer-events: none; }
.dbx-root .dbx-crosshair { stroke: var(--_muted); stroke-width: 1; stroke-dasharray: 3 3; pointer-events: none; }
.dbx-root .dbx-tip {
  position: absolute; pointer-events: none; transform: translate(-50%, calc(-100% - 10px)); background: var(--_surface); color: var(--_text);
  border: 1px solid var(--_border); border-radius: min(6px, var(--_radius)); padding: 6px 9px; font-size: 12px; white-space: nowrap; box-shadow: 0 2px 8px rgb(0 0 0 / .12);
}
.dbx-root .dbx-tip b { display: block; font-variant-numeric: tabular-nums; font-size: 13px; }
.dbx-root .dbx-toolbar { position: absolute; top: 12px; right: 12px; }
.dbx-root:has(.dbx-toolbar) .dbx-heading { padding-right: 84px; }
.dbx-root .dbx-toolbar .dbx-btn { font-size: 12px; padding: 2px 8px; }
/* invoice detail */
.dbx-root .dbx-inv-head { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; }
.dbx-root .dbx-inv-number { font-size: 18px; font-weight: 650; }
.dbx-root .dbx-inv-customer { color: var(--_muted); }
.dbx-root dl.dbx-inv-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px 16px; margin: 0 0 16px; }
.dbx-root .dbx-inv-fields dt { color: var(--_muted); font-size: 12px; }
.dbx-root .dbx-inv-fields dd { margin: 0; font-weight: 600; font-variant-numeric: tabular-nums; }
.dbx-root .dbx-lines td:not(.dbx-num) { white-space: normal; }
.dbx-root td.dbx-wrap { white-space: normal; min-width: 12ch; }
.dbx-root .dbx-lines-title { font-size: 13px; font-weight: 600; margin: 0 0 8px; }
.dbx-root .dbx-chat { display: flex; flex-direction: column; gap: 10px; }
.dbx-root .dbx-chat-log { display: flex; flex-direction: column; gap: 8px; max-height: var(--dbx-chat-height, 360px); overflow-y: auto; }
.dbx-root .dbx-chat-log:empty { display: none; }
.dbx-root .dbx-msg { padding: 8px 10px; border-radius: min(8px, var(--_radius)); white-space: pre-wrap; overflow-wrap: anywhere; max-width: 92%; }
.dbx-root .dbx-msg.dbx-user { align-self: flex-end; background: var(--_accent); color: var(--dbx-accent-ink, #fff); }
.dbx-root .dbx-msg.dbx-assistant { align-self: flex-start; background: var(--_subtle); border: 1px solid var(--_border); }
.dbx-root .dbx-msg.dbx-note { align-self: center; color: var(--_muted); font-size: 12px; background: none; padding: 2px 4px; }
.dbx-root .dbx-msg.dbx-error { align-self: flex-start; color: var(--_bad); font-size: 13px; background: none; padding: 2px 0; }
.dbx-root .dbx-msg.dbx-pending { color: var(--_muted); }
.dbx-root .dbx-msg.dbx-pending::after { content: "…"; }
.dbx-root .dbx-chat-form { display: flex; gap: 8px; align-items: flex-end; }
.dbx-root .dbx-chat-form textarea {
  flex: 1; resize: vertical; min-height: 40px; max-height: 160px; font: inherit; color: inherit; background: var(--_surface);
  border: 1px solid var(--_border); border-radius: min(6px, var(--_radius)); padding: 8px;
}
.dbx-root .dbx-chat-form textarea:focus-visible { outline: 2px solid var(--_accent); outline-offset: 1px; }
.dbx-root .dbx-chat-actions { display: flex; gap: 6px; }
.dbx-root .dbx-btn.dbx-primary { background: var(--_accent); color: var(--dbx-accent-ink, #fff); border-color: var(--_accent); }
.dbx-root .dbx-btn.dbx-primary:hover:not(:disabled) { color: var(--dbx-accent-ink, #fff); filter: brightness(1.08); }
.dbx-root .dbx-chat-foot { display: flex; justify-content: space-between; align-items: center; gap: 8px; color: var(--_muted); font-size: 12px; }
.dbx-root .dbx-unavailable { color: var(--_muted); padding: 12px 4px; }
.dbx-root .dbx-chat-btns { display: flex; gap: 6px; flex-shrink: 0; }
.dbx-root .dbx-picker { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.dbx-root .dbx-picker input, .dbx-root .dbx-picker select {
  font: inherit; color: inherit; background: var(--_surface); border: 1px solid var(--_border); border-radius: min(6px, var(--_radius)); padding: 6px 8px; min-width: 0;
}
.dbx-root .dbx-picker input { flex: 1 1 180px; }
.dbx-root .dbx-picker select { flex: 2 1 260px; }
.dbx-root .dbx-picker-count { color: var(--_muted); font-size: 12px; }
`;

const STYLE_ID = 'dbx-widgets-react-styles';

/** Inject the component styles once per document (no-op on the server). */
export function useDbxStyles(enabled = true): void {
  useInsertionEffect(() => {
    if (!enabled || typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = reactStyles;
    document.head.append(style);
  }, [enabled]);
}
