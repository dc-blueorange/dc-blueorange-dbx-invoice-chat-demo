---
status: in-progress
approved:
gate-iterations: 2
user-approved: false
title: Rewire dbx-widgets demo to invoice-chat's Databricks connection (dbx_demos.invoices)
tracks: dbxw-h7s.6 (BEADS), PR #2 (branch feat/dbx-widgets)
---

# Plan: run the dbx-widgets demo on the real Databricks data used by invoice-chat/

## User request
"rewire it [the dbx-widgets demo] to use the databricks connections and setup found in the example code in the invoice-chat/ demo."

## User decisions (AskUserQuestion)
1. Credentials: read `invoice-chat/.env` directly (server loads an env file named by `DBX_ENV_FILE`; root script `pnpm dev:live` points it there). Nothing copied.
2. Warehouse: if `DATABRICKS_WAREHOUSE_ID` is unset but `GENIE_SPACE_ID` is set, resolve the warehouse from the Genie space (`GET /api/2.0/genie/spaces/{id}` → `warehouse_id`). No warehouse id in the public repo.
3. Mock data: reshape to mirror the real `dbx_demos.invoices` schema; defaults change so one demo page works in mock and live.
4. Tracking: continue on `feat/dbx-widgets` / PR #2 under BEADS `dbxw-h7s.6`; no new GitHub issue.

## Findings (verified read-only with invoice-chat's token)
- invoice-chat (`invoice-chat/src/genie.ts`): `DATABRICKS_HOST` (scheme optional) + `DATABRICKS_TOKEN`, or `DATABRICKS_CLIENT_ID/SECRET` OAuth M2M (`/oidc/v1/token`); `GENIE_SPACE_ID` from `.env` locally / `valueFrom: genie-space` in its app.yaml. The proxy's auth already supports both.
- Genie space "Invoice Data Explorer Hub": warehouse_id set; tables in `dbx_demos.invoices`: invoices, invoice_lines, customers, payments, credit_notes, products, salespeople, demo_metadata, views v_ar_aging, v_customer_payment_behavior, v_invoice_detail, v_monthly_sales, v_product_sales.
- Schema facts that differ from current defaults/mock:
  - `invoices` has no customer_name; `v_invoice_detail` = invoices + customer_name, bill_to_customer_name, salesperson_name, etc. IDs are LONG; invoice_number like `INV-000123`.
  - status values: `Paid`, `Open`, `Partially Paid`, `Overdue`, `Written Off`. Space instructions: open AR = balance_due > 0; past due = status 'Overdue'; who owes = bill_to_customer.
  - `invoice_lines`: invoice_line_id (no line_number), invoice_id, product_id, description, quantity, unit_price, line_amount (ex tax), tax_amount, line_total.
  - `payments`: payment_id, payment_reference (`PMT-…`), invoice_id, customer_id, bill_to_customer_id, payment_date, amount, payment_method.
  - `v_ar_aging`: wide — bill_to_customer_name, total_open, current_amt, past_due_1_30, past_due_31_60, past_due_61_90, past_due_90_plus, overdue_invoice_count, oldest_days_past_due.
  - `v_monthly_sales`: month TIMESTAMP, invoices, sales_excl_tax, sales_incl_tax, credits, gross_profit.
  - as-of date 2026-12-15 (same as current sample's SAMPLE_AS_OF).
- Verified live (read-only SQL on the space's warehouse, gate iteration 1):
  - TIMESTAMP in JSON_ARRAY is `"2023-07-01T00:00:00.000Z"` (UTC midnight). v_monthly_sales: 42 months 2023-07..2026-12.
  - `invoice_id = :p0` with a STRING param '1' against BIGINT matches (implicit cast works).
  - Status counts: Paid 67026, Open 1616, Overdue 1138, Written Off 729, Partially Paid 1. 70,510 invoices 2023-07-18..2026-12-15.
  - sum(invoice_lines.line_total) == invoices.total_amount for every invoice (line_amount excludes tax).
  - Every DEFAULT_INVOICE_COLUMNS field exists in v_invoice_detail with the same name: invoice_id, invoice_number, customer_name, invoice_date, due_date, total_amount, balance_due, status. DEFAULT_LINE_COLUMNS: invoice_id, description, quantity, unit_price exist; `line_number` does not (→ invoice_line_id); `line_amount` exists but excludes tax (→ line_total so lines sum to the header total).

## Decisions recorded in revision 1
- Invoice list/detail customer = `customer_name` (the store on the invoice, as today); the "who owes" chart uses `bill_to_customer_name` per the space instructions.
- Line defaults: `line` → `invoice_line_id` (shown as "Line ID", no ordinal logic), `amount` → `line_total`.
- Mock sample tables stay keyed by LOGICAL source name (executor.ts:40 `sampleFor(source.name)`); add a `monthly_sales` key. Object names only change in config defaults.
- Env loading: a small exported `readEnvFile(path, env)` in `packages/server/src/envfile.ts` using `readFileSync` + `util.parseEnv`, merging only keys not already set. Root `engines.node` raised to `>=20.12` (parseEnv); build target unchanged.
- Logging: never print token, space id or host. `describeConfig` keeps printing an explicit warehouse id as today; when resolved from Genie it prints `warehouse: from Genie space` and, after resolution at startup, `warehouse resolved` (no id).
- Line chart "latest N": already implemented — line charts without order-by fetch x desc + limit and plot ascending (commit f05f08d). Demo uses limit=24.
- Gate 2 warnings adopted: `Executor` gets optional `prepare()` (databricks executor resolves the warehouse; main.ts calls it after building the executor itself and passing it to createApp); the lookup caches the in-flight promise (concurrent callers share one request); the lookup has its own 15s deadline, separate from query timeouts; `parseEnv` is imported dynamically only when DBX_ENV_FILE is set (engines stays >=20, documented that DBX_ENV_FILE needs Node >=20.12); invoice-chat/ and the zip are in .git/info/exclude; WU-A updates config/databricks/app tests' old defaults and checks only the health source list (monthly_sample data arrives in WU-B).
- Gate 2 completeness (1 blocking, fixed in plan): describeConfig must not print the workspace host (redacted to `workspace: configured`); A1 asserts no host/token/space id in describeConfig. Relative DBX_ENV_FILE resolves against INIT_CWD (where pnpm was invoked) else cwd. WU-C also updates the stale README lines (30, 44, 48, 69, 88-89), docs/configuration.md (22, 33, 80, 122-126, 136, 138) and the examples/html snippet/comment; docs note that invoice-chat/ is local-only and how to point DBX_ENV_FILE at your own file. C1 also checks the mock run has no error states with the final demo markup.
- Order of work: WU-A → WU-B → WU-C (sequential; A and B both touch server/test/app.test.ts).

## Constraints
- `invoice-chat/` and `invoice-chat-app.zip` are read-only and never committed. The token is never printed, logged or committed.
- Public repo: no workspace host, warehouse id, space id or email in code, docs, commits or PR text. Catalog/schema names (`dbx_demos.invoices`) are fine.
- Never auto-select a Databricks CLI profile (not needed: auth comes from the env file).
- Don't use port 8000.

## Work units

### WU-A — Server: env file, Genie warehouse resolution, real defaults
Files: packages/server/src/{config.ts,main.ts,executor.ts,databricks.ts,envfile.ts (new),index.ts}, packages/server/test/{config,app,databricks,envfile}.test.ts, packages/server/{.env.example,app.yaml}, scripts/build-app.mjs (text only), package.json (root script + engines).
1. `main.ts`: if `DBX_ENV_FILE` is set, `readEnvFile(path, process.env)` (new `src/envfile.ts`) before `loadConfig`; already-set env vars win; a missing/unreadable file is a startup error naming the path only (never values). Log `env file: <path> (N vars)`.
2. `config.ts`: read `GENIE_SPACE_ID` (validated `^[A-Za-z0-9]{1,64}$`). Live mode requires host + auth + (DATABRICKS_WAREHOUSE_ID or GENIE_SPACE_ID); explicit warehouse id wins. `ServerConfig.genieSpaceId?`. Logging per "Decisions".
3. Defaults: `DBX_CATALOG=dbx_demos`, `DBX_SCHEMA=invoices`; default sources: invoices→v_invoice_detail, invoice_lines→invoice_lines, customers→customers, payments→payments, ar_aging→v_ar_aging, monthly_sales→v_monthly_sales.
4. Warehouse resolution: `DatabricksClient` takes `warehouse: { id } | { genieSpaceId }` and gets an async `warehouseId()` that returns the explicit id or fetches `/api/2.0/genie/spaces/{id}` once (`warehouse_id` field; cached; a failed lookup is not cached), mapping 401/403 to the existing permission error code (→ 502 UPSTREAM_PERMISSION) and other failures to UPSTREAM_ERROR; a response with no warehouse_id → error "Genie space has no warehouse". `execute()` uses it; executor.ts no longer hard-requires `config.warehouseId`. `main.ts` triggers it once at startup and logs success or a warning (non-fatal).
5. Root `package.json`: `"dev:live": "DBX_ENV_FILE=$PWD/invoice-chat/.env pnpm dev"`.
6. `app.yaml`: add `GENIE_SPACE_ID valueFrom: genie-space` (same resource key as invoice-chat); keep `DATABRICKS_WAREHOUSE_ID valueFrom: sql-warehouse` as the alternative, commented; update DBX_CATALOG default and comments (the app's service principal needs CAN_RUN on the space, CAN_USE on the warehouse, SELECT on dbx_demos.invoices). `scripts/build-app.mjs` hint text if it mentions old defaults. `.env.example`: document DBX_ENV_FILE, GENIE_SPACE_ID, new defaults.
DoD:
- A1 config tests: live with PAT + genie space and no warehouse id; live with CLIENT_ID/SECRET (OAuth, Databricks App path) + genie space; mock reason lists "DATABRICKS_WAREHOUSE_ID or GENIE_SPACE_ID"; invalid GENIE_SPACE_ID rejected; new default sources (incl. monthly_sales) and catalog asserted; describeConfig output contains no space id / token.
- A2 databricks tests (fake fetch): warehouse resolved from space once and reused across two queries; 403 on lookup → permission error code; other failure → error, retried next query; space without warehouse_id → error; explicit id skips lookup. app.test.ts expectations updated for new sources/fqn (health list gains monthly_sales).
- A3 envfile tests: a temp env file sets vars, does not override existing ones, missing file → error naming the path, and no error message contains a value from the file.
- A4 server typecheck + tests green.

### WU-B — Core + components: sample data mirrors dbx_demos.invoices; schema-driven UI bits
Files: packages/core/src/{sample.ts,viewmodel.ts}, packages/core/test/*, packages/server/test/{mock,app}.test.ts, packages/elements/src/{styles.ts,invoice-list.ts,kpi.ts,table.ts}, packages/react/src/styles.ts, packages/elements/test/elements.test.ts, packages/react/test/components.test.tsx.
1. `sample.ts` regenerated with the real column names/types for the six default sources (subset of columns is fine but every column the demos/components use must exist with the real name and type): invoices = v_invoice_detail shape (LONG ids, `INV-000123`, the five real statuses with real casing, aging_bucket, days_past_due, customer_name, bill_to_customer_name, subtotal, tax_amount, total_amount, amount_paid, balance_due), invoice_lines (invoice_line_id, line_amount, tax_amount, line_total summing to total_amount), customers, payments (payment_reference, payment_method), ar_aging (wide v_ar_aging columns), monthly_sales (month TIMESTAMP `YYYY-MM-01T00:00:00.000Z`, invoices, sales_excl_tax, sales_incl_tax, credits, gross_profit). `sampleTables()` stays keyed by logical source name (adds `monthly_sales`). Remove invoice_month.
2. Invoice line defaults: `line` → `invoice_line_id` (label "Line ID"), `amount` → `line_total`. No ordinal logic.
3. Status badges: `statusToken` already slugifies and `.badge.overdue` already exists; add `partially-paid` (warning) and `written-off` (muted) in elements and React styles. Keep legacy tokens.
4. Charts: when the x column's type is DATE/TIMESTAMP, `chartPoints` (core, reads result.columns types) formats labels: if every value is a month start → "Jan 2025", else a date; formatted in UTC so UTC-midnight timestamps don't shift a month in US time zones. Elements and React both use chartPoints, so they agree.
5. ID types: no change needed — mock already compares numeric-looking strings numerically (mock.ts:22-30) and live STRING→BIGINT was verified. Covered by a test only.
6. JSDoc/example text that cites old values: elements/src/{invoice-list.ts,kpi.ts,table.ts}, core/src/viewmodel.ts comments → real statuses/columns.
DoD:
- B1 core tests: sample tables have the real column names/types for each source; statuses ⊆ real set; line_total sums to total_amount; ar_aging/monthly_sales shapes; temporal x labels (month-start TIMESTAMP → "Jan 2025" regardless of TZ; DATE → date).
- B2 server mock tests updated to new sample; every default source returns rows in mock mode (via the app/executor); `status = 'Overdue'` and `invoice_id = '<string>'` return rows; a filter matching nothing returns zero rows without error.
- B3 elements + React tests: partially-paid / written-off badge classes; chart with TIMESTAMP x shows month labels; existing empty-state tests (no rows, no lines) still pass.
- B4 `pnpm -r typecheck && pnpm -r test` green.

### WU-C — Demos, docs, live verification
Files: examples/html/index.html, examples/react/src/App.tsx, README.md, docs/configuration.md.
1. Both demos use the real semantics: KPIs = open AR (sum balance_due where balance_due > 0), overdue balance (status = 'Overdue'), overdue invoice count, average invoice (avg total_amount); bar = overdue balance by bill_to_customer_name top 10; line = monthly_sales x=month y=sales_incl_tax limit 24 (latest 24, plotted ascending — existing behaviour); invoice list + detail; payments table (payment_reference, invoice_id, payment_date, amount, payment_method); React status filter options = real statuses.
2. Docs: README quick start gets `pnpm dev:live` ("uses invoice-chat/.env") and "for the React demo on live data run `pnpm dev:live` then `pnpm dev:react`"; configuration.md: DBX_ENV_FILE, GENIE_SPACE_ID, new defaults table, status values, line ordinal note; app deploy notes (genie-space + sql-warehouse resources).
DoD:
- C1 mock: `pnpm dev` → both demos render all components; screenshot.
- C2 live: `pnpm dev:live` (+ `pnpm dev:react` for the React demo) → startup log says mode databricks and warehouse resolved from Genie space; `/api/dbx/health` mode "databricks"; both demos render real data (KPIs non-empty, invoice select → detail with lines, monthly chart); screenshots; no console errors. Spot-check one KPI against a direct SQL query result (sum of balance_due where balance_due > 0).
- C3 `pnpm build:app` still works; bundle runs in mock mode.

## Then
Adversarial review of the diff → fix → commit(s) → push to feat/dbx-widgets → update PR #2 description (no ids/hosts) → close dbxw-h7s.6.
Human checkpoint: show live screenshots before pushing.

## Out of scope
Deploying the Databricks App; using Genie for NL queries in the widgets; credit_notes/products/salespeople components; changing invoice-chat.
