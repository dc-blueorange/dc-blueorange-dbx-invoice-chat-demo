import { useState } from 'react';
import { DbxChart, DbxInvoiceDetail, DbxInvoiceList, DbxKpi, DbxTable, type Filter } from '@dbx-widgets/react';

const OPEN: Filter[] = [{ column: 'status', op: 'in', value: ['OPEN', 'PAST_DUE', 'PARTIAL'] }];
const PAST_DUE: Filter[] = [{ column: 'status', op: '=', value: 'PAST_DUE' }];
const STATUSES = ['', 'OPEN', 'PAST_DUE', 'PARTIAL', 'PAID'] as const;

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
        <DbxKpi source="invoices" agg="sum" column="balance_due" filters={OPEN} label="Open receivables" format="currency" />
        <DbxKpi source="invoices" agg="sum" column="balance_due" filters={PAST_DUE} label="Past due" format="currency" />
        <DbxKpi source="invoices" agg="count" filters={PAST_DUE} label="Past-due invoices" />
        <DbxKpi source="invoices" agg="avg" column="total_amount" label="Average invoice" format="currency" />
      </section>

      <section className="two">
        <DbxChart heading="Past-due balance by customer (top 10)" source="invoices" type="bar" x="customer_name" y="balance_due" agg="sum" filters={PAST_DUE} limit={10} format="currency" />
        {/* invoice_month (YYYY-MM) exists in the sample data; use a month/date column from your own table. */}
        <DbxChart heading="Invoiced per month" source="invoices" type="line" x="invoice_month" y="total_amount" agg="sum" limit={36} format="currency" />
      </section>

      <div className="filters">
        <label>
          Status{' '}
          <select value={status} onChange={(e) => { setStatus(e.target.value); setSelected(null); }}>
            {STATUSES.map((s) => <option key={s} value={s}>{s ? s.replace('_', ' ') : 'All'}</option>)}
          </select>
        </label>
      </div>

      <section className="split">
        <DbxInvoiceList
          heading={status ? `${status.replace('_', ' ')} invoices` : 'All invoices'}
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
          formats={{ amount: 'currency', payment_date: 'date' }}
        />
      </section>
    </main>
  );
}
