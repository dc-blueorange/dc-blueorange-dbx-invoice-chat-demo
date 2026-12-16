# dbx-widgets

Drop-in components that show Databricks data on any web page. They come in two forms:

- **Web Components** (`<dbx-table>`, `<dbx-kpi>`, `<dbx-chart>`, `<dbx-invoice-list>`, `<dbx-invoice-detail>`). One script tag, no framework.
- **React components** (`DbxTable`, `DbxKpi`, `DbxChart`, `DbxInvoiceList`, `DbxInvoiceDetail`) plus a `useDbxQuery` hook.

Both talk to a small **proxy server**. The proxy holds the Databricks credentials, maps logical source names to tables and views, and turns structured query specs into parameterized SQL on a SQL warehouse. The browser never sees a token or a table name.

```
browser ──QuerySpec JSON──▶ proxy (/api/dbx) ──parameterized SQL──▶ Databricks SQL warehouse
```

## Quick start

Requires Node 20+ and pnpm 10.

```bash
pnpm install
pnpm dev          # mock data: builds the element bundle, starts the proxy on http://localhost:8787
pnpm dev:live     # live data: same, using the invoice-chat app's Databricks connection (invoice-chat/.env)
pnpm dev:react    # optional, in a second terminal: React example on http://localhost:5173 (uses whichever proxy is running)
```

With no Databricks settings the proxy runs in **mock mode**. Its sample data has the same tables, columns and status values as the real `dbx_demos.invoices` schema, so the same pages work in both modes.

**Live data, the invoice-chat way.** `pnpm dev:live` loads `invoice-chat/.env` (`DATABRICKS_HOST`, `DATABRICKS_TOKEN`, `GENIE_SPACE_ID`). The proxy then runs its queries on the Genie space's SQL warehouse and reads `dbx_demos.invoices`. `invoice-chat/` is local only and not part of this repo. To use your own file, run `DBX_ENV_FILE=/path/to/.env pnpm dev:live`. Or export the variables yourself:

```bash
export DATABRICKS_HOST=https://<your-workspace>
export DATABRICKS_TOKEN=<pat>            # or DATABRICKS_CLIENT_ID + DATABRICKS_CLIENT_SECRET
export GENIE_SPACE_ID=<space-id>         # or DATABRICKS_WAREHOUSE_ID=<warehouse-id>
pnpm dev
```

The startup log prints the mode and where each logical source points. It never prints the host, token or space id.

## Using the Web Components

Serve `dbx-widgets.js` (built to `packages/elements/dist/`) from the same origin as the proxy, then:

```html
<script src="/dbx-widgets.js" data-endpoint="/api/dbx" defer></script>

<dbx-kpi source="invoices" agg="sum" column="balance_due" label="Open receivables" format="currency"
  filters='[{"column":"balance_due","op":">","value":0}]'></dbx-kpi>

<dbx-chart heading="Overdue balance by account" source="invoices" type="bar"
  x="bill_to_customer_name" y="balance_due" agg="sum" limit="10" format="currency"
  filters='[{"column":"status","op":"=","value":"Overdue"}]'></dbx-chart>

<dbx-chart heading="Monthly sales" source="monthly_sales" type="line" x="month" y="sales_incl_tax" limit="24" format="currency"></dbx-chart>

<dbx-invoice-list id="invoices" page-size="12"></dbx-invoice-list>
<dbx-invoice-detail for="invoices"></dbx-invoice-detail>

<dbx-table source="payments" order-by="payment_date desc" formats="amount:currency,payment_date:date"></dbx-table>
```

The elements re-query when their attributes change. They use shadow DOM, so page CSS doesn't leak in. Theme them with CSS custom properties (`--dbx-accent`, `--dbx-series-1`, …) or `theme="dark|auto"`. [`examples/html/index.html`](examples/html/index.html) is a full dashboard.

## Using the React components

```tsx
import { useState } from 'react';
import { DbxProvider, DbxKpi, DbxChart, DbxInvoiceList, DbxInvoiceDetail } from '@dbx-widgets/react';

function Receivables() {
  const [id, setId] = useState<string | null>(null);
  return (
    <DbxProvider endpoint="/api/dbx">
      <DbxKpi source="invoices" agg="sum" column="balance_due" label="Open receivables" format="currency" />
      <DbxChart source="monthly_sales" type="line" x="month" y="sales_incl_tax" limit={24} format="currency" />
      <DbxInvoiceList selectedId={id} onSelect={(invoiceId) => setId(invoiceId == null ? null : String(invoiceId))} />
      <DbxInvoiceDetail invoiceId={id} />
    </DbxProvider>
  );
}
```

For custom views, use `useDbxQuery(spec)`, which returns `{ data, error, loading, refetch }`. See [`examples/react`](examples/react).

## Configuration

Everything is set by environment variables on the proxy, and each has a default. The main ones:

| Variable | Default | Purpose |
|---|---|---|
| `DATABRICKS_HOST` | — | Workspace URL |
| `DATABRICKS_TOKEN` or `DATABRICKS_CLIENT_ID` + `DATABRICKS_CLIENT_SECRET` | — | Auth (PAT or service principal) |
| `DATABRICKS_WAREHOUSE_ID` or `GENIE_SPACE_ID` | — | SQL warehouse, or a Genie space whose warehouse is used |
| `DBX_ENV_FILE` | — | Load variables from a dotenv file (exported variables win); `pnpm dev:live` sets it to `invoice-chat/.env` |
| `DBX_CATALOG` / `DBX_SCHEMA` | `dbx_demos` / `invoices` | Namespace for source names |
| `DBX_SOURCE_<NAME>` | `invoices`→`v_invoice_detail`, `invoice_lines`, `customers`, `payments`, `ar_aging`→`v_ar_aging`, `monthly_sales`→`v_monthly_sales` | Map a logical source to a table or view (1-, 2- or 3-part name) |
| `DBX_SOURCES` | — | Add sources: `alias=object,alias2=catalog.schema.view` |
| `DBX_MOCK` | `auto` | `auto`, `true` or `false` |
| `DBX_ALLOWED_ORIGINS` | same-origin | CORS allow-list |

[`docs/configuration.md`](docs/configuration.md) has every variable, the proxy API, the `QuerySpec` format, all element attributes, and invoice column mapping. [`packages/server/.env.example`](packages/server/.env.example) is a template.

## Security model

- **Credentials stay on the server.** Components send JSON specs to the proxy and never hold a token.
- **No SQL from the client.** The proxy accepts only a `QuerySpec`. Sources must be on the configured allow-list. Column names are checked against a strict identifier pattern and backtick-quoted. Every value is a named SQL parameter.
- **Bounded work.** Row caps (`DBX_MAX_ROWS`), offset and `IN`-list limits, a 32 KB request limit, and per-query deadlines. Statements are cancelled on timeout or when the client disconnects.
- **Locked-down HTTP.** Same-origin by default (`DBX_ALLOWED_ORIGINS` opens CORS deliberately). Responses are `no-store` and `nosniff`. `DBX_ALLOWED_HOSTS` optionally guards against DNS rebinding.
- **Table-level access is the warehouse's job.** Grant the proxy's identity `SELECT` only on what it should show. Any user who can reach the proxy can read every configured source, so put the proxy behind your app's own authentication.

## Deploying as a Databricks App

```bash
pnpm build:app    # writes dist-app/: server.mjs (bundled, no npm install needed), public/, app.yaml
```

1. Create the app and add the **Genie space** as a resource with the key `genie-space` (the same setup as the invoice-chat app). Or use a SQL warehouse resource with the key `sql-warehouse` and switch the commented lines in `app.yaml`.
2. Edit `DBX_CATALOG` / `DBX_SCHEMA` / `DBX_SOURCE_*` in [`packages/server/app.yaml`](packages/server/app.yaml) if needed (copied to `dist-app/app.yaml`).
3. Grant the app's service principal CAN RUN on the Genie space, CAN USE on its warehouse, and `SELECT` on the tables and views.
4. Upload `dist-app/` and deploy:
   ```bash
   databricks workspace import-dir dist-app /Workspace/Users/<you>/dbx-widgets --overwrite --profile <profile>
   databricks apps deploy <app-name> --source-code-path /Workspace/Users/<you>/dbx-widgets --profile <profile>
   ```

Databricks Apps supplies the host, service-principal credentials and port. To try the bundle locally: `DBX_MOCK=true PORT=8790 node dist-app/server.mjs`.

> **Status:** live queries are verified locally against `dbx_demos.invoices` (PAT plus Genie space). The app bundle is verified locally in mock mode. A deploy to a workspace, and the service-principal path, have not been tested yet.

## Repository layout

| Path | What |
|---|---|
| `packages/core` | Shared types, `QuerySpec` validation, HTTP client, formatting, chart/table view models, sample data |
| `packages/server` | Express proxy: config, SQL builder, Databricks Statement Execution client, mock engine |
| `packages/elements` | Web Components; builds `dbx-widgets.js` (IIFE, global `DbxWidgets`) and `dbx-widgets.mjs` |
| `packages/react` | React components and hooks |
| `examples/html` | Script-tag dashboard served by `pnpm dev` |
| `examples/react` | Vite + React dashboard (`pnpm dev:react`) |
| `scripts/build-app.mjs` | Databricks App bundler |

`pnpm test`, `pnpm typecheck` and `pnpm build` run across all packages.
