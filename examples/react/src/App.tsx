import { useState } from 'react';
import { DbxChart, DbxChat, DbxInvoiceDetail, DbxInvoiceList, DbxKpi, DbxTable, type Filter } from '@dbx-widgets/react';

// Status values and AR rules follow the dbx_demos.invoices data (see the Genie space's instructions):
// open AR = balance_due > 0, past due = status 'Overdue'.
const OPEN_AR: Filter[] = [{ column: 'balance_due', op: '>', value: 0 }];
const OVERDUE: Filter[] = [{ column: 'status', op: '=', value: 'Overdue' }];
const STATUSES = ['', 'Open', 'Overdue', 'Partially Paid', 'Paid', 'Written Off'] as const;

export function App() {
  const [status, setStatus] = useState<string>('');
  const [selected, setSelected] = useState<string | null>(null);

  return (
    <main>
      <header>
        <h1>Receivables</h1>
        <p>React components from <code>@dbx-widgets/react</code>, reading through the dbx-widgets proxy.</p>
      </header>

      <section className="kpis">
        <DbxKpi source="invoices" agg="sum" column="balance_due" filters={OPEN_AR} label="Open receivables" format="currency" />
        <DbxKpi source="invoices" agg="sum" column="balance_due" filters={OVERDUE} label="Overdue balance" format="currency" />
        <DbxKpi source="invoices" agg="count" filters={OVERDUE} label="Overdue invoices" />
        <DbxKpi source="invoices" agg="avg" column="total_amount" label="Average invoice" format="currency" />
      </section>

      <section className="two">
        <DbxChart heading="Overdue balance by account (top 10)" source="invoices" type="bar" x="bill_to_customer_name" y="balance_due" agg="sum" filters={OVERDUE} limit={10} format="currency" />
        <DbxChart heading="Monthly sales incl. tax (last 24 months)" source="monthly_sales" type="line" x="month" y="sales_incl_tax" limit={24} format="currency" />
      </section>

      <div className="filters">
        <label>
          Status{' '}
          <select value={status} onChange={(e) => { setStatus(e.target.value); setSelected(null); }}>
            {STATUSES.map((s) => <option key={s} value={s}>{s || 'All'}</option>)}
          </select>
        </label>
      </div>

      <section className="split">
        <DbxInvoiceList
          heading={status ? `${status} invoices` : 'All invoices'}
          status={status || undefined}
          pageSize={12}
          selectedId={selected}
          onSelect={(id) => setSelected(id == null ? null : String(id))}
        />
        <DbxInvoiceDetail heading="Invoice detail" invoiceId={selected} />
      </section>

      <section>
        <DbxTable
          heading="Recent payments"
          source="payments"
          orderBy="payment_date desc"
          pageSize={8}
          columns={['payment_date', 'payment_reference', 'invoice_id', 'payment_method', 'amount']}
          formats={{ amount: 'currency', payment_date: 'date', invoice_id: 'text' }}
        />
      </section>

      <section>
        {/* Answers come only from what the components above are showing; the chat never runs a query. */}
        <DbxChat heading="Ask about this page" />
      </section>
    </main>
  );
}
