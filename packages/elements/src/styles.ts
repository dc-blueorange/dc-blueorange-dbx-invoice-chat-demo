/**
 * Shared shadow-DOM styles. Every visual token is a CSS custom property (buttons also take
 * `--dbx-button-radius` and `--dbx-button-transform`), so host pages theme widgets with
 * e.g. `dbx-table { --dbx-accent: #0a7; }`. `theme="dark"` / `theme="auto"` switch to the dark token set.
 */
export const baseStyles = /* css */ `
:host {
  --_font: var(--dbx-font, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
  --_text: var(--dbx-text, #191919);
  --_muted: var(--dbx-muted, #666666);
  --_surface: var(--dbx-surface, #ffffff);
  --_subtle: var(--dbx-subtle, #f6f7f9);
  --_border: var(--dbx-border, #e3e6ea);
  --_accent: var(--dbx-accent, #1f5eff);
  --_series: var(--dbx-series-1, #257de0);
  --_grid: var(--dbx-grid, #ececec);
  --_good: var(--dbx-good, #0a7a2f);
  --_warn: var(--dbx-warning, #9a6200);
  --_bad: var(--dbx-critical, #b42318);
  --_radius: var(--dbx-radius, 10px);
  display: block;
  font: 14px/1.45 var(--_font);
  color: var(--_text);
  color-scheme: light;
}
:host([hidden]) { display: none; }
@media (prefers-color-scheme: dark) {
  :host([theme="auto"]) {
    --_text: var(--dbx-text, #efefef); --_muted: var(--dbx-muted, #9c9c9c); --_surface: var(--dbx-surface, #191919);
    --_subtle: var(--dbx-subtle, #222428); --_border: var(--dbx-border, #34373c); --_accent: var(--dbx-accent, #5b8cff);
    --_series: var(--dbx-series-1, #338ced); --_grid: var(--dbx-grid, #2c2e33); --_good: var(--dbx-good, #3fbf62);
    --_warn: var(--dbx-warning, #e0a53a); --_bad: var(--dbx-critical, #f07167); color-scheme: dark;
  }
}
:host([theme="dark"]) {
  --_text: var(--dbx-text, #efefef); --_muted: var(--dbx-muted, #9c9c9c); --_surface: var(--dbx-surface, #191919);
  --_subtle: var(--dbx-subtle, #222428); --_border: var(--dbx-border, #34373c); --_accent: var(--dbx-accent, #5b8cff);
  --_series: var(--dbx-series-1, #338ced); --_grid: var(--dbx-grid, #2c2e33); --_good: var(--dbx-good, #3fbf62);
  --_warn: var(--dbx-warning, #e0a53a); --_bad: var(--dbx-critical, #f07167); color-scheme: dark;
}
* { box-sizing: border-box; }
.card { background: var(--_surface); border: 1px solid var(--_border); border-radius: var(--_radius); padding: 16px; position: relative; }
.heading { margin: 0 0 12px; font-size: 15px; font-weight: 600; }
.state { color: var(--_muted); padding: 24px 8px; text-align: center; }
.state.error { color: var(--_bad); }
.state.loading::before {
  content: ""; display: inline-block; width: 12px; height: 12px; margin-right: 8px; vertical-align: -2px;
  border: 2px solid var(--_border); border-top-color: var(--_accent); border-radius: 50%; animation: dbx-spin .8s linear infinite;
}
@keyframes dbx-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .state.loading::before { animation: none; } }
[aria-busy="true"] .content { opacity: .55; transition: opacity .15s; }
.notice { margin-top: 8px; font-size: 12px; color: var(--_warn); }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
button { font: inherit; color: inherit; }
.btn {
  background: var(--_surface); border: 1px solid var(--_border); border-radius: var(--dbx-button-radius, 6px); padding: 4px 10px; cursor: pointer; font-size: 13px;
  text-transform: var(--dbx-button-transform, none);
}
.btn:hover:not(:disabled) { border-color: var(--_accent); color: var(--_accent); }
.btn:disabled { opacity: .45; cursor: default; }
.btn:focus-visible, th button:focus-visible, tr[tabindex]:focus-visible { outline: 2px solid var(--_accent); outline-offset: 1px; }

/* tables */
.scroll { overflow: auto; max-height: var(--dbx-table-max-height, 480px); border: 1px solid var(--_border); border-radius: min(8px, var(--_radius)); }
table { border-collapse: collapse; width: 100%; font-size: 13px; }
th, td { padding: 7px 10px; border-bottom: 1px solid var(--_border); text-align: left; white-space: nowrap; }
tbody tr:last-child td { border-bottom: none; }
td.wrap { white-space: normal; min-width: 12ch; }
th { position: sticky; top: 0; background: var(--_subtle); font-weight: 600; z-index: 1; }
th button { all: unset; cursor: pointer; display: inline-flex; gap: 4px; align-items: center; }
th[aria-sort="ascending"] .arrow::after { content: "▲"; font-size: 9px; }
th[aria-sort="descending"] .arrow::after { content: "▼"; font-size: 9px; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
tr[tabindex] { cursor: pointer; }
tr[tabindex]:hover td, tr[aria-selected="true"] td { background: color-mix(in srgb, var(--_accent) 8%, transparent); }
.footer { display: flex; align-items: center; gap: 8px; justify-content: space-between; flex-wrap: wrap; margin-top: 10px; font-size: 13px; color: var(--_muted); }
.footer[hidden] { display: none; }
.footer .status.error { color: var(--_bad); }
.sentinel { height: 1px; margin-top: -1px; }

/* status badges */
.badge { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; background: var(--_subtle); color: var(--_muted); }
.badge.paid { color: var(--_good); background: color-mix(in srgb, var(--_good) 12%, transparent); }
.badge.past-due, .badge.overdue { color: var(--_bad); background: color-mix(in srgb, var(--_bad) 12%, transparent); }
.badge.open, .badge.partial, .badge.partially-paid { color: var(--_warn); background: color-mix(in srgb, var(--_warn) 14%, transparent); }
.badge.written-off { color: var(--_muted); background: var(--_subtle); }
`;
