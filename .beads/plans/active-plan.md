---
status: complete
user-approved: true (user: "yes, go ahead", 2026-12-17)
title: Convert all lists to infinite scrollers
tracks: dbxw-c0j (BEADS epic), branch feat/infinite-scroll (from main 8609494)
---

# Plan: infinite-scrolling tables

## User request
"convert all lists to infinite scrollers"

Decisions already made by the user:
- **Pager:** replace it. No Prev/Next and no page numbers anywhere; `page-size` / `pageSize` becomes the batch size.
- **Where it scrolls:** inside the card. Use the existing 480px `.scroll` area (sticky header, `--dbx-table-max-height`).
- **Process:** complex, lighter. This means a beads epic, this plan, tests, screenshots and a PR.

## Lists affected
`<dbx-table>` and `<dbx-invoice-list>` (elements), and `DbxTable` and `DbxInvoiceList` (React). The demos use them for:
- All invoices
- Recent payments
- Customer details (a single row, so nothing changes visibly)
- Invoices
- Payments

## Design
1. **One row source per table.** The list's rows come from the `TableRowCache` that the chat already uses. Batches are LIMIT/OFFSET queries with the cache's total order (sort plus tie-breakers), so rows that tie on the sort are never repeated or skipped at batch edges. The rows on screen are then always rows 1..N of what the chat gets, so the chat context gets simpler (below).
2. **State.** `TableState` becomes `{ sort }`, plus the loaded-row count kept inside the widget. `TableView` drops `page` and `hasPrev` and gains `total`. A sort change, new config, `refresh()` or new client starts again from the top and scrolls the list back to the top.
3. **Loading more.**
   - An `IntersectionObserver` watches a sentinel at the end of the scroll area (root is the scroll area, with a 200px margin) and loads the next batch.
   - A short list that doesn't fill the area keeps loading until it does.
   - A footer under the table shows "Showing 75 of 1,138", with "Loading…" while a batch is in flight.
   - A visible **Load more** button stays as the keyboard, screen-reader and no-observer fallback.
   - One load runs at a time. A failed batch shows an inline error with Retry, and the rows already shown stay.
4. **First paint.** The cache's 1-row column-type probe adds one round trip before the first rows. To keep that cost low:
   - Column types are remembered per source, columns and client, so sorting doesn't probe again.
   - The COUNT runs in parallel, as it does now.
5. **Rendering.**
   - Elements append new `<tr>`s instead of re-rendering the table, so scroll position and focus survive.
   - React renders keyed rows.
   - There's no virtualization. The default batch size goes from 25 to 50, and the list stops growing at 5,000 rows with a note ("Showing the first 5,000 rows. Filter or sort to see others."), which keeps the DOM bounded.
6. **Server row limit / single-query mode** (unsortable columns): each batch re-queries from the top with `limit = loaded + batch`. When the server's 1,000-row limit stops it, the footer says so and loading stops. The old "truncated" notice is reused.
7. **Chat.**
   - A table sends its first `max(pages × batch, loaded)` rows, capped at 2,000. "Fetch 20 more pages" becomes "Fetch more rows".
   - The rows on screen are a prefix of what's sent, so the separate "(on screen)" entry and its tie-order check go away for these lists. `onScreen` / `onScreenDiffers` / `visibleEnd` / `visiblePageBeyondChatRows` / page wording are removed.
   - When more rows are loaded than the 2,000-row cap, the rows currently in view (from the scroll position) are sent as the on-screen entry. That keeps "what about this row?" working deep in a list.
   - The summaries say "Rows 1–N of T provided … The list on screen has loaded rows 1–M."
8. **Selection** (`dbx-invoice-list` `selected` / React `selectedId`) works across appended rows.
9. **Public API changes** (documented in README and docs/configuration.md):
   - `tableState` no longer has `page`.
   - `page-size` means batch size.
   - The pager's `part="pager"` is replaced by `part="footer"`.
   - The `.dbx-pager` class is gone.
   - `PagedTable` is internal, so no change there.

## Work units
1. **Core** (`viewmodel.ts`, `chatdata.ts`):
   - New list state and view.
   - Cache: `peek`-style access to rows already loaded, type memo.
   - Chat data simplification.
   - Tests updated and added: batch edges with ties, single-query mode, cap, coverage text.
2. **Elements** (`table.ts`, `invoice-list.ts`, `render-table.ts`, `chat.ts`, `styles.ts`):
   - Sentinel, observer, footer, append, retry, scroll-to-top on sort.
   - Tests in jsdom with a stubbed `IntersectionObserver` and the Load more button.
3. **React** (`DbxTable.tsx`, `invoices.tsx`, `DataTable.tsx`, `DbxChat.tsx`, `styles.ts`): same behaviour, plus tests.
4. **Demos and docs:**
   - Set batch sizes in the HTML and React demos.
   - Update the README and docs/configuration.md.
   - Playwright check against the live proxy: scroll the invoices list to load 3+ batches, check there are no duplicate invoice numbers, sort resets to the top, the chat answers with the loaded rows, phone and dark mode.

## Done when
- No pager markup or page wording remains (`grep -ri "prev\b\|next ›\|page [0-9]"` in src is clean).
- Scrolling loads batches with no duplicate or missing rows (live check on 70k invoices).
- `pnpm typecheck`, `pnpm build` and `pnpm -r test` are green.
- The PR to main is opened.
