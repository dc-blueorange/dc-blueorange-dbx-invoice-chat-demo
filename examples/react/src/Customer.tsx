import { useMemo, useState } from 'react';
import { DbxChart, DbxChat, DbxInvoiceDetail, DbxInvoiceList, DbxKpi, DbxPicker, DbxTable, type Filter, type Scalar } from '@dbx-widgets/react';

function readCustomer(): string {
  return new URLSearchParams(location.search).get('customer') ?? '';
}

/** The id as a number when that's exact; an id beyond 2^53 stays text (a number would round it to another customer). */
function customerValue(id: string): string | number {
  return /^-?\d+$/.test(id) && Number.isSafeInteger(Number(id)) ? Number(id) : id;
}

/** One customer (ship-to customer_id): balances, charts, every invoice and payment, and a chat about them. */
export function CustomerView() {
  const [customer, setCustomer] = useState<string>(readCustomer);

  const choose = (value: Scalar) => {
    const id = value === null ? '' : String(value);
    const url = new URL(location.href);
    if (id) url.searchParams.set('customer', id);
    else url.searchParams.delete('customer');
    history.replaceState(null, '', url);
    setCustomer(id);
  };

  return (
    <>
      <DbxPicker heading="Customer" source="customers" valueColumn="customer_id" labelColumn="customer_name" placeholder="Choose a customer…" value={customer} onChange={choose} />
      {customer ? (
        // key: a new customer starts with fresh components (no invoice selected, tables on page 1).
        <CustomerData key={customer} id={customerValue(customer)} />
      ) : (
        <div className="empty" role="status">
          Choose a customer to see their invoices, payments and balances.
        </div>
      )}
      <section>
        {/* Tables send all their rows (20 pages at first, then "Fetch 20 more pages"); one customer fits whole. */}
        {/* key: a new customer starts a new conversation (earlier answers were about another one). */}
        <DbxChat key={customer || 'none'} heading="Ask about this customer" />
      </section>
    </>
  );
}

function CustomerData({ id }: { id: string | number }) {
  const [selected, setSelected] = useState<string | null>(null);
  const { only, open, overdue } = useMemo(() => {
    const only: Filter[] = [{ column: 'customer_id', op: '=', value: id }];
    return {
      only,
      open: [...only, { column: 'balance_due', op: '>', value: 0 }] as Filter[],
      overdue: [...only, { column: 'status', op: '=', value: 'Overdue' }] as Filter[],
    };
  }, [id]);

  return (
    <>
      <DbxTable heading="Customer details" source="customers" pageSize={1} filters={only} columns={['customer_name', 'sales_territory', 'payment_terms_days', 'credit_limit']} formats={{ credit_limit: 'currency' }} />

      <section className="kpis">
        <DbxKpi source="invoices" agg="sum" column="balance_due" filters={open} label="Open balance" format="currency" />
        <DbxKpi source="invoices" agg="sum" column="balance_due" filters={overdue} label="Overdue balance" format="currency" />
        <DbxKpi source="invoices" agg="count" filters={only} label="Invoices" />
        <DbxKpi source="invoices" agg="sum" column="total_amount" filters={only} label="Total invoiced" format="currency" />
      </section>

      <section className="two">
        <DbxChart heading="Open balance by aging bucket" source="invoices" type="bar" x="aging_bucket" y="balance_due" agg="sum" filters={open} format="currency" />
        <DbxChart heading="Invoiced by status" source="invoices" type="bar" x="status" y="total_amount" agg="sum" filters={only} format="currency" />
      </section>

      <section className="split">
        <DbxInvoiceList heading="Invoices" filters={only} pageSize={12} selectedId={selected} onSelect={(invoiceId) => setSelected(invoiceId == null ? null : String(invoiceId))} />
        <DbxInvoiceDetail heading="Invoice detail" invoiceId={selected} />
      </section>

      <section>
        <DbxTable
          heading="Payments"
          source="payments"
          filters={only}
          orderBy="payment_date desc"
          pageSize={10}
          columns={['payment_date', 'payment_reference', 'invoice_id', 'payment_method', 'amount']}
          formats={{ amount: 'currency', payment_date: 'date', invoice_id: 'text' }}
        />
      </section>
    </>
  );
}
