# Configuration reference

All configuration lives on the proxy server (`packages/server`), in environment variables. Every variable is optional. With no Databricks settings the server runs in **mock mode** and serves deterministic sample invoice data, so the components render out of the box.

Copy [`packages/server/.env.example`](../packages/server/.env.example) as a starting point. The server reads `process.env`. To load a file, set `DBX_ENV_FILE` to its path:
- Variables already exported in your shell win over the file.
- A relative path resolves from the directory you ran `pnpm` in.
- This needs Node 20.12 or newer.

`pnpm dev:live` sets `DBX_ENV_FILE=invoice-chat/.env`, which reuses the local invoice-chat app's Databricks connection. That folder is not part of the repo.

## Workspace and authentication

| Variable | Default | Notes |
|---|---|---|
| `DATABRICKS_HOST` | — | Workspace URL. `https://` is added if missing. `http://` is only accepted for localhost. |
| `DATABRICKS_TOKEN` | — | Personal access token. |
| `DATABRICKS_CLIENT_ID` / `DATABRICKS_CLIENT_SECRET` | — | Service principal (OAuth M2M). The server uses this pair when `DATABRICKS_TOKEN` is not set. Databricks Apps injects both. |
| `DATABRICKS_WAREHOUSE_ID` | — | SQL warehouse that runs the queries. |
| `GENIE_SPACE_ID` | — | Alternative to `DATABRICKS_WAREHOUSE_ID`: the proxy reads the warehouse from this Genie space (`GET /api/2.0/genie/spaces/{id}`), as the invoice-chat app is configured. It looks it up once at startup and retries on the next query if the lookup fails. A 401/403 is reported as `UPSTREAM_PERMISSION`. |
| `DBX_ENV_FILE` | — | Dotenv file to load first (see above). |

Live mode needs a host, one form of auth, and a warehouse (`DATABRICKS_WAREHOUSE_ID` or `GENIE_SPACE_ID`). The startup log never prints the host, token or space id.

## Where the data comes from

| Variable | Default | Notes |
|---|---|---|
| `DBX_CATALOG` | `dbx_demos` | Catalog for unqualified source names. |
| `DBX_SCHEMA` | `invoices` | Schema for unqualified source names. |
| `DBX_SOURCE_<NAME>` | see below | Maps the logical source `<name>` (lower-cased) to a table or view. Accepts `object`, `schema.object` or `catalog.schema.object`. |
| `DBX_SOURCES` | — | Several mappings at once: `alias=object,alias2=schema.object`. This is the way to add new sources. |
| `DBX_DISABLE_DEFAULT_SOURCES` | `false` | Set `true` to expose only the sources you configure. |

Components ask for a **logical source** (`source="invoices"`), never a table name. Only sources listed here can be queried. The defaults are:

| Logical source | Object (inside `DBX_CATALOG.DBX_SCHEMA`) | Used by |
|---|---|---|
| `invoices` | `v_invoice_detail` (the invoices table plus customer names) | invoice list, invoice detail header, KPIs, bar chart |
| `invoice_lines` | `invoice_lines` | invoice detail line items |
| `customers` | `customers` | — |
| `payments` | `payments` | payments table |
| `ar_aging` | `v_ar_aging` (one row per bill-to account, buckets as columns) | — |
| `monthly_sales` | `v_monthly_sales` (`month` is a TIMESTAMP) | monthly line chart |

In mock mode each logical source serves sample rows with the same column names and types.

Example: keep the defaults, point invoices at a view in another catalog, and add a new source.

```bash
DBX_CATALOG=finance
DBX_SCHEMA=ar
DBX_SOURCE_INVOICES=gold.finance.v_invoices
DBX_SOURCES=revenue_by_month=v_revenue_monthly
```

Name parts may contain letters, digits, `_` and `-`. The server backtick-quotes each part.

## Behaviour and limits

| Variable | Default | Notes |
|---|---|---|
| `DBX_MOCK` | `auto` | `auto`: live when fully configured, otherwise mock (the startup log says why). `true`: always mock. `false`: require live config and exit if it is incomplete. |
| `DBX_MAX_ROWS` | `1000` | Hard row cap per query (maximum 10000). Responses report `truncated: true` when it is hit. |
| `DBX_QUERY_TIMEOUT_S` | `30` | Per-query deadline, 5–600 s. The server cancels the statement on timeout or client disconnect. With `GENIE_SPACE_ID`, the one-time warehouse lookup has its own 15 s deadline, which is not counted here. |
| `DBX_ALLOWED_ORIGINS` | empty | CORS. Empty means same-origin only. Otherwise a comma list of origins, or `*`. |
| `DBX_ALLOWED_HOSTS` | empty | Optional `Host` header allow-list, a DNS-rebinding guard. Requests to other hosts get 421. |
| `DBX_EXPOSE_FQN` | `false` | Include fully qualified table names in `GET /api/dbx/sources`. |
| `DBX_STATIC_DIR` | auto | Comma list of directories served next to the API. |
| `DBX_CHAT_MODEL` | `databricks-claude-sonnet-5-5` | Model serving endpoint for `/chat`. It must serve a Claude model; the proxy calls it through the workspace's Anthropic-compatible route (`/serving-endpoints/anthropic/v1/messages`) with the same credentials it uses for SQL. The identity needs CAN QUERY on the endpoint. |
| `DBX_CHAT` | `true` | Set `false` to turn chat off. Chat is also off in mock mode. |
| `PORT` | `8000` | `DATABRICKS_APP_PORT` wins when set. `pnpm dev` uses 8787. |

## Proxy API

All routes sit under `/api/dbx`.

| Route | Purpose |
|---|---|
| `GET /health` | `{ ok, mode: "databricks" \| "mock", sources, chat: { available, reason? } }`. `reason` is `mock` or `disabled`. |
| `GET /sources` | `[{ name }]` for each logical source, plus `fqn` when `DBX_EXPOSE_FQN=true`. |
| `POST /query` | Body is a `QuerySpec` (below). Returns `{ columns, rows, truncated }`. |
| `POST /chat` | Body is `{ question, history?, context }` (below). Returns `{ answer, pageOnly?, refused?, truncated? }`. Never runs a query. |

A `QuerySpec` is structured JSON, never SQL:

```json
{
  "source": "invoices",
  "select": ["customer_name"],
  "aggregates": [{ "fn": "sum", "column": "balance_due", "as": "balance" }],
  "groupBy": ["customer_name"],
  "filters": [{ "column": "status", "op": "=", "value": "Overdue" }],
  "orderBy": [{ "column": "balance", "dir": "desc" }],
  "limit": 10
}
```

- **Aggregate functions:** `sum`, `avg`, `min`, `max`, `count`, `count_distinct`.
- **Filter operators:** `=`, `!=`, `<`, `<=`, `>`, `>=`, `in`, `like`, `is_null`, `not_null`.
- **Validation:** identifiers must match `^[A-Za-z_][A-Za-z0-9_]*$`, and every value is sent as a named SQL parameter. Invalid specs get 400 `INVALID_QUERY`. Unknown sources get 404 `UNKNOWN_SOURCE`.

### Chat requests

```json
{
  "question": "Which account owes the most?",
  "history": [{ "role": "user", "content": "…" }, { "role": "assistant", "content": "…" }],
  "context": [
    { "widget": "dbx-chart", "title": "Overdue balance by account", "columns": ["Bill to customer name", "sum of balance_due"], "rows": [["Acme", "$12,400.00"]] }
  ]
}
```

- `context` holds the widgets' snapshots: each one's data with formatted values. Lists send at least 20 batches of rows (1,000 at the default batch size), or every row they have loaded if that is more, up to 2,000 (more after "Fetch more rows"), and their `summary` says which rows were provided out of how many and which rows are in view. When trimming or the row cap leaves the rows in view out of what is sent, the list adds a second entry titled "… (in view)" with those rows as displayed (only while there is room under the 30-entry cap; widgets come first). The chat rows are sorted by the table's sort, then by every other column of a sortable type (numbers, strings, booleans, dates, timestamps) as tie-breakers. If any column can't be one, the order may not be total: rows are still fetched in chunks and only ever appended, and rows that tie on every sortable column can be repeated or skipped at a chunk edge (a repeat can't be told from a genuinely identical row, so rows are kept as returned): such rows are marked `approximate` in the coverage and the summary says a few may be missing. If the rows in view don't match the provided rows at their position (the rows were fetched again through a new client), the "… (in view)" entry is always sent and the summary cites no positions. The components build it; you only need this to call the route yourself.
- Limits: question up to 1,000 characters; history up to 10 turns of up to 4,000 characters each, alternating and starting with `user`; up to 100 widgets and 5,000 rows per widget; body up to 520 KB. The components trim to 30 widgets, 2,000 rows each and about 400 KB of page data before sending. If the model still rejects a request as too long for its context window, the route answers "The page has too much data to answer from; try a narrower view." rather than an error.
- `pageOnly: true` means the question needed data that isn't on the page. `answer` is then *"I can only use the data provided on the page, so I can't run new queries or fetch other data."*, alone for requests to query or fetch data, or after one sentence saying what the page doesn't show.
- `refused: true` means the model declined. `truncated: true` means the answer hit the length limit.
- Errors: 400 `INVALID_CHAT_REQUEST`, 413 `TOO_LARGE`, 429 `RATE_LIMITED`, 502 `UPSTREAM_PERMISSION`, `CHAT_MODEL_NOT_FOUND` or `CHAT_UPSTREAM`, 503 `CHAT_UNAVAILABLE` (mock mode or `DBX_CHAT=false`), 504 `TIMEOUT` (90 s).

The history comes from the browser, so a caller can forge it. That gains nothing: the route still has no data beyond what the same request sends.

## Component attributes

Every element accepts `endpoint`, `heading`, `theme` (`light`, `dark` or `auto`), `locale` and `currency`. List-valued attributes are comma-separated. `filters` is a JSON array of `{column, op, value}`.

| Element | Attributes |
|---|---|
| `<dbx-table>` | `source`, `columns`, `filters`, `order-by` (`"col desc, other"`), `page-size` (rows per batch, default 50), `formats` (`"amount:currency,day:date"`) |
| `<dbx-kpi>` | `source`, `agg` (default `count`), `column`, `filters`, `label`, `format` |
| `<dbx-chart>` | `source`, `type` (`bar` or `line`), `x`, `y`, `agg`, `filters`, `order-by`, `limit` (1–500, default 50), `format`, `height`. Bars sort by value, largest first. Line charts without `order-by` show the latest `limit` x values, oldest on the left. The query asks for one row beyond `limit`, so the chat is told a chart leaves categories out only when more really exist. |
| `<dbx-invoice-list>` | `source`, `status`, `customer`, `filters`, `page-size` (rows per batch), `column-map` (JSON), `selected` |
| `<dbx-invoice-detail>` | `invoice-id`, `source`, `lines-source`, `column-map`, `line-column-map`, `for` (the id of a `dbx-invoice-list` to follow) |
| `<dbx-picker>` | `source`, `value-column` (required), `label-column`, `filters`, `placeholder`, `value`. Loads every option (up to 5,000, in chunks) sorted by label, with a search box. Choosing one sets `value` and emits `dbx-change` (`detail = { value, label }`); setting `value` selects without emitting. A `value` not among the loaded options (e.g. beyond the first 5,000) stays selected, listed as "<value> (not in the list)", and is what the chat is told. Properties `options`, `selected`. |
| `<dbx-chat>` | `placeholder`, `scope` (a CSS selector; the chat reads dbx widgets under it, default the whole document, not inside other shadow roots). Methods: `ask(question)`, `clear()` (also back to 20 batches), `fetchMore()` (20 more batches per list), `collectSnapshots()` (the rows each widget has loaded), `collectChatData()` (what a question sends); properties `history`, `pages`. Every widget has `chatData(pages)`. |

**Infinite lists:** `dbx-table` and `dbx-invoice-list` scroll inside their card (`--dbx-table-max-height`) and load the next `page-size` rows when you near the bottom, up to 5,000 rows (`MAX_LIST_ROWS`); then the footer says to filter or sort to see others. The footer shows "Showing N of T rows", with a **Load more** button (or **Retry** after an error) and is hidden when everything fit in the first batch. Call `loadMore()` to fetch the next batch yourself. Changing the sort, filters or `page-size` starts again from the top; `refresh()` and presentation changes (such as `heading`) reload as many rows as were loaded and keep the scroll position. The `tableState` property is `{ sort }`; there is no page any more. In React, the footer has the classes `dbx-footer` and `dbx-status` (it replaces `dbx-pager`).

**Formats:** `auto`, `number`, `integer`, `currency`, `percent`, `date`, `text`.

**Events:** `dbx-load`, `dbx-error`, `dbx-row-click`, `dbx-invoice-select` (with `detail = { invoiceId, invoice }`), `dbx-change` (picker, `detail = { value, label }`) `dbx-chat-ask` (cancelable, fired just before a question is sent, with `detail = { question }`; `preventDefault()` holds it back and leaves it in the box) and `dbx-chat-answer` (with `detail = { question, response }`).

**Theming:** set CSS custom properties on the element or on an ancestor: `--dbx-accent`, `--dbx-accent-ink` (text on the accent colour, default `#fff`), `--dbx-series-1`, `--dbx-surface`, `--dbx-subtle`, `--dbx-text`, `--dbx-muted`, `--dbx-border`, `--dbx-grid`, `--dbx-radius`, `--dbx-button-radius` (default `6px`; `999px` for pill buttons), `--dbx-button-transform` (e.g. `uppercase`), `--dbx-font`, `--dbx-good`, `--dbx-warning`, `--dbx-critical` and `--dbx-table-max-height`.

The React components take the same options as props. Wrap them in `<DbxProvider endpoint="/api/dbx">`. Differences from the element attributes:

- Hyphenated names become camelCase: `pageSize`, `orderBy`, `linesSource`.
- `filters` is an array, `formats` is an object (`{ amount: 'currency' }`), and `orderBy` takes a string or an `OrderBy[]`.
- `column-map` becomes `columns` and `line-column-map` becomes `lineColumns`, both objects.
- `DbxChat` reads the components inside the same `DbxProvider` (there is no `scope`) and takes an `onAnswer(question, response)` callback and an `onBeforeAsk(question)` callback (return `false` to hold the question back). `useDbxSnapshots()` returns the visible snapshots and `useDbxChatData()` collects what a question would send; `useDbxSnapshot(snapshot, chatData?)` lets a custom component add its own, optionally with an async provider of more rows.
- `DbxPicker` takes `valueColumn`, `labelColumn`, a controlled `value` and `onChange(value, option)`.
- On `DbxInvoiceList`, `selected` becomes `selectedId` plus an `onSelect(invoiceId, invoice)` callback. On `DbxInvoiceDetail`, `invoice-id` becomes `invoiceId` (there is no `for`; pass the selected id down).

### Invoice column mapping

The invoice views read these columns by default. If your table uses other names, pass a JSON object of **logical key → your column name** in `column-map` (React: `columns`) and `line-column-map` (React: `lineColumns`). Keys you leave out keep their defaults.

| `column-map` key | Default column | | `line-column-map` key | Default column |
|---|---|---|---|---|
| `id` | `invoice_id` | | `invoiceId` | `invoice_id` |
| `number` | `invoice_number` | | `line` | `invoice_line_id` (orders lines, not shown) |
| `customer` | `customer_name` | | `description` | `description` |
| `date` | `invoice_date` | | `quantity` | `quantity` |
| `due` | `due_date` | | `unitPrice` | `unit_price` |
| `amount` | `total_amount` | | `amount` | `line_total` (incl. tax; sums to the invoice total) |
| `balance` | `balance_due` | | | |
| `status` | `status` | | | |

```html
<dbx-invoice-list id="inv" column-map='{"number":"inv_no","balance":"open_amount"}'></dbx-invoice-list>
<dbx-invoice-detail for="inv" column-map='{"number":"inv_no","balance":"open_amount"}'
  line-column-map='{"amount":"extended_price"}'></dbx-invoice-detail>
```

Status badges are coloured for the `dbx_demos.invoices` values: `Paid`, `Open`, `Partially Paid`, `Overdue` and `Written Off`. The older tokens `PAST_DUE` and `PARTIAL` are also recognised. Matching ignores case, and other values show a neutral badge. In this data, open AR is `balance_due > 0` and past due is `status = 'Overdue'`.

Charts label a DATE or TIMESTAMP x axis as dates, in UTC. A series where every value is the first of a month shows as `Jan 2025`.
