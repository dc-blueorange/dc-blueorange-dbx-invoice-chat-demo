---
status: complete
user-approved: true (user: "yes", 2026-12-16)
title: Customer page, and chat that reads up to 20 pages per table (with "fetch more")
tracks: dbxw-2pf (BEADS epic), branch feat/customer-page (stacked on feat/dbx-chat / PR #4)
---

# Plan: customer page + chat over many pages

## User request
"add a second page with a customer filter that shows detailed data for only one customer. include the chat
widget. on this page AND the original, don't just query one or two pages of data, get and use all of it"

Decisions already made by the user:
- **How much data the chat gets:** "send more pages then, like 20 instead of 2, and when there are more, offer
  the option to fetch them". No query tool; the /chat route still never runs queries.
- **Customer key:** ship-to customer (`customer_id`).
- **Pages:** HTML and React examples.
- **Process:** beads epic + this plan, approved by the user; tests and a code review at the end.

## Verified facts (live, `pnpm dev:live` proxy, 2026-12-16)
- Row counts: invoices 70,510 · invoice_lines 228,265 · payments 68,022 · customers 663 · ar_aging 251 · monthly_sales 42.
- Invoices per `customer_id`: at most 144. (Per bill-to head office: ~22k, which is why we key on `customer_id`.)
- `invoices`, `payments` both carry `customer_id`; `invoice_lines` does not (reached per invoice via the detail).
- Server caps one query at `maxRows` = 1000 rows.

## What "pages" means today, and what changes
KPIs and charts already aggregate over every row; only the **paged tables** (`dbx-invoice-list`/`DbxInvoiceList`,
`dbx-table`/`DbxTable`) send just the one visible page (12 or 8 rows) to the chat.

New behaviour for paged tables:
1. When a question is asked, each paged table supplies **its first 20 pages** of rows (same filters and sort as
   on screen: 20 × page size, e.g. 240 invoices, 160 payments), plus whether more rows exist and the total count.
   Fetched through the normal `/query` route in chunks of ≤ 1000 rows, cached per filter/sort, so a follow-up
   question doesn't re-query. The visible page is unchanged.
2. If any table has more rows, the chat foot says e.g. *"Answers use 240 of 70,510 invoices and 160 of 68,022
   payments."* with a **Fetch 20 more pages** button. Each click extends every truncated table by 20 pages for
   the following questions. When everything is included, the button disappears.
3. Snapshot summaries state the coverage ("Rows 1–240 of 70,510, sorted by …"), so the model says when a
   question needs rows it wasn't given (the existing page-only reply).
4. Chat limits raised so this fits: rows per widget 200 → 2,000; context budget 200 KB → 400 KB (request
   500 KB). `limitSnapshots` still trims to the budget, and the foot note reports trimmed counts honestly.
   **To verify live** with `pnpm chat:eval` that 400 KB stays inside the model's context window; lower it if not.

## Customer page
- **HTML:** new `examples/html/customer.html` (served and deployed alongside `index.html`), nav links on both.
- **React:** example gets two views ("Receivables" / "Customer") switched by `?view=customer` (no router dependency).
- **Customer picker:** new widget `<dbx-picker>` / `DbxPicker` — a searchable select over a source
  (`source="customers" value="customer_id" label="customer_name"`), loads all 663 options, emits `dbx-change`
  / `onChange`. Selected customer kept in the URL (`?customer=123`) so the page can be linked/reloaded.
- **Content for the selected customer** (all filtered by `customer_id`):
  - Customer facts (name, territory, terms, credit limit) from `customers`.
  - KPIs: open balance, overdue balance, invoice count, total invoiced.
  - Chart: balance by aging bucket.
  - Invoice list (all ≤ 144 invoices reach the chat — 20 pages × 12 covers them) + invoice detail.
  - Payments table for the customer.
  - Chat scoped to the page.
- With no customer chosen, widgets show "Choose a customer"; the chat says there's no customer data yet.

## Work units
1. **core:** chat-data API (`ChatDataRequest { pages }`, paged fetch helper with chunking + cache key, coverage
   summary text, new limits). Unit tests.
2. **elements:** async `chatData()` on paged tables; `<dbx-chat>` collects asynchronously, shows coverage +
   Fetch more; `<dbx-picker>`. Tests.
3. **react:** registry stores async providers; `PagedTable` provides 20-page data; `DbxChat` coverage + Fetch
   more; `DbxPicker`. Tests.
4. **pages:** `customer.html`, nav, React views; build-app copies both pages. Docs (README, configuration.md,
   page "How this page is built" text).
5. **verify:** full test/typecheck/build; live check against `dbx_demos.invoices` (both pages, chat answers
   across >1 page, Fetch more); `pnpm chat:eval`; code review; push and open PR.

## Out of scope
- A chat query tool / letting /chat run SQL (user chose more pages instead).
- Bill-to (head office) view.
- Invoice lines across all of a customer's invoices (one invoice's lines via the detail, as today).
