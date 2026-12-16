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
| `PORT` | `8000` | `DATABRICKS_APP_PORT` wins when set. `pnpm dev` uses 8787. |

## Proxy API

All routes sit under `/api/dbx`.

| Route | Purpose |
|---|---|
| `GET /health` | `{ ok, mode: "databricks" \| "mock", sources }` |
| `GET /sources` | `[{ name }]` for each logical source, plus `fqn` when `DBX_EXPOSE_FQN=true`. |
| `POST /query` | Body is a `QuerySpec` (below). Returns `{ columns, rows, truncated }`. |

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

## Component attributes

Every element accepts `endpoint`, `heading`, `theme` (`light`, `dark` or `auto`), `locale` and `currency`. List-valued attributes are comma-separated. `filters` is a JSON array of `{column, op, value}`.

| Element | Attributes |
|---|---|
| `<dbx-table>` | `source`, `columns`, `filters`, `order-by` (`"col desc, other"`), `page-size`, `formats` (`"amount:currency,day:date"`) |
| `<dbx-kpi>` | `source`, `agg` (default `count`), `column`, `filters`, `label`, `format` |
| `<dbx-chart>` | `source`, `type` (`bar` or `line`), `x`, `y`, `agg`, `filters`, `order-by`, `limit` (1–500, default 50), `format`, `height`. Bars sort by value, largest first. Line charts without `order-by` show the latest `limit` x values, oldest on the left. |
| `<dbx-invoice-list>` | `source`, `status`, `customer`, `filters`, `page-size`, `column-map` (JSON), `selected` |
| `<dbx-invoice-detail>` | `invoice-id`, `source`, `lines-source`, `column-map`, `line-column-map`, `for` (the id of a `dbx-invoice-list` to follow) |

**Formats:** `auto`, `number`, `integer`, `currency`, `percent`, `date`, `text`.

**Events:** `dbx-load`, `dbx-error`, `dbx-row-click` and `dbx-invoice-select` (with `detail = { invoiceId, invoice }`).

**Theming:** set CSS custom properties on the element or on an ancestor: `--dbx-accent`, `--dbx-series-1`, `--dbx-surface`, `--dbx-subtle`, `--dbx-text`, `--dbx-muted`, `--dbx-border`, `--dbx-grid`, `--dbx-radius`, `--dbx-font`, `--dbx-good`, `--dbx-warning`, `--dbx-critical` and `--dbx-table-max-height`.

The React components take the same options as props. Wrap them in `<DbxProvider endpoint="/api/dbx">`. Differences from the element attributes:

- Hyphenated names become camelCase: `pageSize`, `orderBy`, `linesSource`.
- `filters` is an array, `formats` is an object (`{ amount: 'currency' }`), and `orderBy` takes a string or an `OrderBy[]`.
- `column-map` becomes `columns` and `line-column-map` becomes `lineColumns`, both objects.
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
