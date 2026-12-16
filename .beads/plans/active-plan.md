---
status: in-progress
approved: 2026-12-16
gate-iterations: 2
user-approved: true
title: Embeddable Databricks data widgets (vanilla TS Web Components + React)
created: 2026-12-16
---

# Plan: `dbx-widgets` — embeddable Databricks data components

## Goal
A library of JavaScript components that can be dropped into any web page (one `<script>` tag, or an npm
import in React) and render data fetched from Databricks. Workspace, catalog, schema, and the tables/views
the components may read are configured by environment variables with sensible defaults.

## Decisions (confirmed with user)
- **Data path: proxy server.** Browsers never hold a Databricks token. A small Node proxy (runnable locally
  and deployable as a Databricks App) holds credentials, resolves env config, and runs *structured,
  allow-listed* queries via the Databricks SQL Statement Execution API. Components call the proxy.
- **Embedding: Web Components (vanilla TS, IIFE bundle) + React package.**
- **Components v1:** data table, KPI card, chart (bar/line), invoice list, invoice detail.
- **Defaults:** real workspace auth is currently invalid, so defaults are placeholders
  (`main` / `invoices` / `invoices` …) and a **mock mode** serves deterministic sample invoice data.
  Real defaults are swapped in later after the user re-authenticates (follow-up task).
- Existing untracked `invoice-chat/` (Genie chat app) is NOT modified; its auth pattern (PAT or SP OAuth
  client-credentials) is reused in the proxy.

## Revision notes (gate iteration 2)
- Added typed result coercion (Databricks JSON_ARRAY returns strings) — core `coerceRows`, applied server-side, tested with string fixtures (WU1 DoD6, WU2 DoD3).
- Empty / null-aggregate / not-found / truncated states specified and tested for ALL components (WU3 DoD3, WU4 DoD3).
- Static serving of the bundle + demo moved out of WU2 into WU5 (WU2 exposes `createApp({ config, staticDirs })`); WU5 depends on WU3.
- Databricks client: terminal FAILED/CANCELED/CLOSED, overall deadline + cancel, `wait_timeout` clamped to 5–50s, 401 → one token refresh, multi-chunk follow-up.
- IIFE filename fixed to `dbx-widgets.js`; internal packages export TS source (no prebuild needed for typecheck/tests).
- `app.yaml` owned by WU5 only; Databricks App deploy uses a self-contained bundled output (no pnpm workspace resolution at deploy time).
- Root `pnpm-workspace.yaml` lists only `packages/*` and `examples/*`; `invoice-chat/` stays outside it (verified in WU1). WU5 replaces the existing one-line root README.
- React stays native (not wrappers around custom elements) because the user asked for React specifically, and React 18 custom-element event/prop interop needs per-component ref plumbing anyway. To keep the cost down, all view-model logic (spec builders, sort/page state → QuerySpec, chart geometry, KPI value extraction, empty/not-found detection) lives in core and is shared, so each renderer is thin.

## Architecture

```
pnpm workspace (root)
packages/
  core/      @dbx-widgets/core     isomorphic TS: QuerySpec types + validation, HTTP client for the proxy,
                                   value formatters, chart scale/geometry helpers, sample (mock) data
  server/    @dbx-widgets/server   Node + express: env config, source allow-list, SQL builder (parameterized),
                                   Databricks SQL Statement API client (PAT or OAuth SP), mock backend,
                                   CORS allow-list, serves elements bundle + HTML demo. app.yaml for Databricks Apps
  elements/  @dbx-widgets/elements Custom elements (shadow DOM, CSS-variable theming), Vite lib build -> IIFE
                                   `dbx-widgets.js` + ESM
  react/     @dbx-widgets/react    `DbxProvider`, `useDbxQuery`, `<DbxTable>`, `<DbxKpi>`, `<DbxChart>`,
                                   `<DbxInvoiceList>`, `<DbxInvoiceDetail>` (native React, shared core logic)
examples/
  html/      plain HTML page using <script src=".../dbx-widgets.js"> (served by the proxy at /)
  react/     Vite React demo app (proxies /api to the server)
```

### Proxy API (contract)
- `GET  /api/dbx/health` → `{ ok, mode: "databricks"|"mock", sources: string[] }`
- `GET  /api/dbx/sources` → `[{ name, kind: "table"|"view" (best-effort), fqn }]` (fqn shown only if `DBX_EXPOSE_FQN=true`)
- `POST /api/dbx/query` body = `QuerySpec` → `{ columns: [{name,type}], rows: unknown[][], truncated: boolean }`

```ts
interface QuerySpec {
  source: string;                       // logical source name, must be in allow-list
  select?: string[];                    // column identifiers
  aggregates?: { fn: 'sum'|'avg'|'min'|'max'|'count'|'count_distinct'; column?: string; as: string }[];
  groupBy?: string[];
  filters?: { column: string; op: '='|'!='|'<'|'<='|'>'|'>='|'in'|'like'|'is_null'|'not_null'; value?: Scalar|Scalar[] }[];
  orderBy?: { column: string; dir?: 'asc'|'desc' }[];
  limit?: number;  offset?: number;
}
```
Security rules: no raw SQL from clients; identifiers must match `^[A-Za-z_][A-Za-z0-9_]*$` and are
backtick-quoted; `orderBy` may reference a select column or aggregate alias; all values bound as named
parameters (`:p0…`) with inferred types; `limit` clamped to `DBX_MAX_ROWS`; `in` lists capped (100);
JSON body limit 32kb; upstream errors logged server-side and returned as generic messages (plus Databricks
error code); CORS only for `DBX_ALLOWED_ORIGINS`; token never sent to the browser.

### Environment variables (server) — all optional, defaults in parentheses
| Var | Purpose |
|---|---|
| `DATABRICKS_HOST` | workspace URL (none → mock mode) |
| `DATABRICKS_TOKEN` *or* `DATABRICKS_CLIENT_ID`/`DATABRICKS_CLIENT_SECRET` | auth (PAT or SP OAuth, auto in Databricks Apps) |
| `DATABRICKS_WAREHOUSE_ID` | SQL warehouse (required unless mock) |
| `DBX_CATALOG` (`main`) / `DBX_SCHEMA` (`invoices`) | default namespace |
| `DBX_SOURCE_<NAME>` | override object for a logical source; bare name → `catalog.schema.name`, or fully-qualified `c.s.o` |
| default sources | `invoices`→`invoices`, `invoice_lines`→`invoice_line_items`, `customers`→`customers`, `payments`→`payments`, `ar_aging`→`v_ar_aging` |
| `DBX_SOURCES` | extra sources: `alias=obj,alias2=cat.sch.view` |
| `DBX_DISABLE_DEFAULT_SOURCES` (`false`) | only expose explicitly configured sources |
| `DBX_MOCK` (`auto`) | `true` force mock, `false` force databricks, `auto` = mock when host/creds missing |
| `DBX_MAX_ROWS` (`1000`), `DBX_QUERY_TIMEOUT_S` (`30`) | limits |
| `DBX_ALLOWED_ORIGINS` (empty = same-origin only; `*` allowed explicitly) | CORS |
| `PORT` / `DATABRICKS_APP_PORT` (`8000`) | listen port |

Client side: element attribute `endpoint`, else `window.DbxWidgets.config.endpoint`, else `/api/dbx`.
React: `<DbxProvider endpoint>`; React demo reads `VITE_DBX_ENDPOINT` (default `/api/dbx`).

### Components
| Element / React | Key attributes / props |
|---|---|
| `<dbx-table>` / `DbxTable` | `source`, `columns`, `filters` (JSON), `order-by` ("col desc"), `page-size`; sortable headers, pagination, loading/error/empty states |
| `<dbx-kpi>` / `DbxKpi` | `source`, `agg`, `column`, `label`, `format` (number/currency/percent), `filters` |
| `<dbx-chart>` / `DbxChart` | `source`, `type` (bar/line), `x`, `y`, `agg`, `limit`, `order-by`, `filters`; dependency-free SVG with axes + tooltips (title) |
| `<dbx-invoice-list>` / `DbxInvoiceList` | preset table over `invoices`, status filter, emits `dbx-invoice-select` / `onSelect` |
| `<dbx-invoice-detail>` / `DbxInvoiceDetail` | `invoice-id`; header from `invoices` + lines from `invoice_lines`; column-name mapping attrs with defaults |
All: shadow DOM, theming via CSS custom properties (`--dbx-accent`, `--dbx-font`, …), re-fetch on attribute change, abort in-flight requests on change/disconnect, `refresh()` method, XSS-safe rendering (textContent only).

## Work units

### WU1 — Workspace scaffold + `@dbx-widgets/core`
Files: root `package.json` (incl. `dev`, `build`, `test`, `typecheck` scripts used later), `pnpm-workspace.yaml`, `tsconfig.base.json`, `.gitignore` additions, `packages/core/**`
DoD:
1. `pnpm install`, `pnpm -r typecheck`, `pnpm -r test` run from root on a clean checkout (internal packages export `src/*.ts`, so no prebuild is needed); `pnpm-workspace.yaml` does not include `invoice-chat/` and `git status` shows `invoice-chat/` untouched.
2. `validateQuerySpec()` rejects bad identifiers, unknown ops/aggs, non-array `in`, oversize `in`, negative/non-integer limit/offset; unit-tested.
3. `createClient({endpoint})` posts QuerySpec, supports `AbortSignal`, surfaces server error messages; tested with mocked fetch.
4. Formatters (number/currency/percent/date/null) and `linearScale`/`bandScale`/`niceTicks` tested.
5. Deterministic sample dataset (invoices, invoice_lines, customers, payments, ar_aging) exported for mock mode.
6. `coerceRows(columns, rows)` converts Databricks string values by `type_name` (INT/BIGINT/SMALLINT/TINYINT/FLOAT/DOUBLE/DECIMAL → number, BOOLEAN → boolean, null stays null, DATE/TIMESTAMP/STRING stay string); tested.
7. Shared view-model helpers: `tableSpec(state)`, `kpiSpec`/`kpiValue(result)` (null on empty/null aggregate), `chartSpec` + `chartGeometry(rows, size)`, `invoiceListSpec`, `invoiceDetailSpecs(id)`, `parseFilters(attr)` (invalid JSON → typed error); tested.

### WU2 — `@dbx-widgets/server`
Files: `packages/server/**` (incl. `.env.example`; NOT `app.yaml`)
Depends: WU1
DoD:
1. `loadConfig(env)` implements every env var above with defaults; tested (defaults, overrides, FQN, `DBX_SOURCES`, disable defaults, mock auto-detect, invalid identifiers in env rejected at startup).
2. `buildSql(spec, fqn, maxRows)` returns `{ sql, parameters }` with quoted identifiers and named params; tests include injection attempts (identifier and value) proving no interpolation.
3. Databricks client tested with mocked fetch:
   - Statement API with `wait_timeout` clamped to 5–50s, then polling PENDING/RUNNING until the `DBX_QUERY_TIMEOUT_S` deadline, then cancel and time out.
   - FAILED/CANCELED/CLOSED map to errors.
   - INLINE/JSON_ARRAY with `next_chunk_internal_link` followed up to maxRows.
   - Results passed through `coerceRows` (a string fixture comes back as typed numbers).
   - Auth by PAT, or by OAuth client-credentials with token caching; a 401 triggers one refresh and retry.
4. Mock backend executes the same QuerySpec (filter/group/agg/order/limit/offset) over the sample data, returns the same response shape incl. `truncated`; tested.
5. `createApp({ config, staticDirs? })` express app: routes above, 32kb body limit, validation → 400, unknown source → 404, upstream failure → 502 generic message, CORS allow-list; route tests against an ephemeral port.
6. `pnpm --filter @dbx-widgets/server dev` starts in mock mode with no env set and `/api/dbx/health` returns `mode: "mock"`.

### WU3 — `@dbx-widgets/elements`
Files: `packages/elements/**`
Depends: WU1
DoD:
1. Five custom elements registered (guarded against double-define) with attributes listed above.
2. Vite build emits `dist/dbx-widgets.js` (IIFE, global `DbxWidgets`) and `dist/dbx-widgets.mjs` (ESM), core bundled in.
3. Tests (happy-dom, mocked fetch), for EVERY element:
   - renders data, a loading state, an error state (incl. invalid `filters` JSON), and an empty state ("No data"; for the KPI, a "—" for a null aggregate);
   - re-queries on attribute change.
   Plus:
   - the table's sort and pagination build the correct QuerySpec, and `truncated` shows a notice;
   - invoice-list emits `dbx-invoice-select`;
   - invoice-detail shows a "not found" state for an unknown id and nothing for a missing id;
   - data values cannot inject HTML.

### WU4 — `@dbx-widgets/react`
Files: `packages/react/**`
Depends: WU1
DoD:
1. `DbxProvider`, `useDbxQuery` (abort on unmount/spec change, stable spec hashing), five components with props equivalent to WU3.
2. Builds ESM + types with React as a peer dependency (>=18).
3. Tests (@testing-library/react), for every component:
   - renders data, a loading state, an error state, and an empty state;
   - the KPI shows "—" for a null aggregate;
   - invoice-detail shows a "not found" state.
   Plus table sorting and the invoice-select callback.

### WU5 — Examples, docs, Databricks App packaging
Files: `examples/**`, root `README.md` (replaces existing one-liner), `docs/configuration.md`, `packages/server/app.yaml`, `packages/server/src/main.ts` static wiring, `scripts/build-app.mjs`
Depends: WU2, WU3, WU4
DoD:
1. `pnpm dev` (root) builds the elements bundle, then runs the server in mock mode. The server serves `examples/html` and `/dbx-widgets.js`; if the bundle is missing, startup logs a clear warning. All five elements render, verified by a Playwright screenshot.
2. React demo (`examples/react`, Vite dev server proxying `/api` to the server) renders all five components, verified by screenshot.
3. `pnpm build:app` uses esbuild to produce a self-contained `dist-app/` with:
   - the server bundled into one file, with express inlined;
   - the elements bundle and the HTML demo;
   - `app.yaml`, and a `package.json` with no workspace deps.

   Verified locally with `node dist-app/server.js` in mock mode. A real Databricks deploy is NOT verified, because auth is invalid; the README says so.
4. README covers: quick start, script-tag usage, React usage, the env var table, the security model, and Databricks App deploy notes.

## Validation (per WU, run by orchestrator — not trusted from subagents)
`pnpm -r typecheck && pnpm -r test && pnpm -r build`

## Human checkpoints
- After plan review gate: present plan (now).
- Before opening PR: visual demo + summary.
- Follow-up (separate task): user re-authenticates Databricks profile → explore workspace for invoice tables → set real defaults.

## Out of scope (v1)
Writes/mutations, user-level (OBO) auth / row-level security passthrough, Genie chat widget, Vue/Svelte wrappers,
npm publishing, real-data defaults (follow-up).
