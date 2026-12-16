# Accounting and tax records (účetnictví, daňová evidence) — plan

Status: **steps 1 and 2 implemented** (core of tax records; proposals from sales payments and order expenses, catching up past ones, purchases paid from the purchase page, Accounting card on order / purchase / supplier, comments and attachments on entries). Steps 3–5 are open. Answers taken until told otherwise: tax records first, payments propose draft entries, bank import from files first; Air Bank has no client API (PSD2 only for licensed providers), so its statements come in as files or through an aggregator.

## Today

- Sales (`nextintranet_invoicing`) records money per order: `DocumentPayment` rows (refunds,
  overpayments, optional document, `metadata` for a bank transaction id), `OrderExpense` costs,
  issued invoices with their snapshot. Nothing adds these up across orders or over a year.
- Purchases (`nextintranet_warehouse.Purchase`) have a supplier, totals with and without VAT,
  currency, `metadata`. Whether and when a purchase was paid is not recorded.
- Bank accounts exist only as sellers' accounts printed on documents (`SellerBankAccount`);
  there is no list of what actually came in or went out of them.
- Notes and files attach to objects through a registry (`notes_registry.register_target`):
  apps register a key per model (`invoicing.order`, `production.assembly_run`, …). The same
  pattern fits "what an accounting entry can point at".

## Goals

1. A module **Accounting** with two modes, each switched on or off in Settings:
   - **Tax records** (*daňová evidence*): cash-basis book of income and expenses, for a sole
     trader. This is the first target.
   - **Accounting** (*účetnictví*): double-entry bookkeeping for a company. Designed for now,
     built later (step 5), on the same entries and links.
2. **Entries** of income and expense, added by hand or proposed from sales, purchases and bank
   transactions. Any operation can be entered by hand.
3. Every entry **links to the objects it is about**: orders, invoices, payments, purchases,
   suppliers, components, production runs, files, external URLs. Links are first-class, so an
   entry is never just a number.
4. **Bank transactions** imported per account and **paired** with entries and with sales
   payments.
5. **Reports** for any period, by default the fiscal year: income and expense by category, tax
   base, month by month, per order or supplier, what is missing (unpaired, without a receipt).
6. Everything **through MCP**, like sales.

## Concepts

### Book

One per seller (our company or person) and mode; a seller that is a sole trader keeps tax
records, a company keeps accounting. Fields: `seller`, `mode` (`tax_records` / `double_entry`),
`currency` (base), `fiscal_year_start` (month, usually January), `is_vat_payer` (copied from the
seller, overridable), `is_active`.

### Category (tax records)

The columns of the book of income and expenses, editable in Settings. Seeded with the usual
Czech ones:

- income: *sales of goods and services*, *other income*, *income not in the tax base*
  (loans received, own deposits);
- expense: *goods*, *material*, *services*, *travel*, *wages*, *social and health insurance*,
  *operating overheads*, *asset purchase* (depreciated, not expensed at once), *expense not in
  the tax base* (loan repayments, own withdrawals, fines).

Each category has `direction` (income / expense), `tax_relevant` (counts toward the tax base),
`code`, `position`, `is_active`.

### Entry

One operation in a book.

| field | |
|---|---|
| `book` | |
| `number` | from the book's series, e.g. `P2026-0001` for income, `V2026-0001` for expense |
| `date` | the day money moved (tax records are cash basis) |
| `direction` | income / expense |
| `category` | |
| `amount`, `currency` | as paid; a negative amount is a refund of that direction |
| `amount_base`, `rate` | in the book's currency, with the rate used |
| `vat_base`, `vat_amount`, `vat_rate` | only for VAT payers |
| `tax_relevant` | from the category, overridable per entry |
| `payment_method` | bank / cash / card / offset |
| `counterparty` | text, plus optional link to a customer or supplier |
| `description`, `document_number` | what it is, the number of the source document (invoice, receipt) |
| `status` | `draft` (proposed, e.g. from a payment) / `posted` / `locked` (year closed) |
| `source` | `manual` / `sales_payment` / `order_expense` / `purchase` / `bank` — what proposed it |
| `metadata` | free-form, like payments |
| `created_by`, timestamps | |

Files (receipts, scanned invoices) attach through the existing notes and files registry
(`accounting.entry`), so an entry can carry its receipt.

### Links

`EntryLink`: `entry`, `target` (registry key), `object_id`, `url`, `label` (cached).

A **link registry** like the notes one: each app registers the models an entry can point at,
with a label and a URL to open it in the intranet:

| key | object |
|---|---|
| `invoicing.order` | sales order |
| `invoicing.document` | quote, proforma, invoice |
| `invoicing.payment` | a payment of an order |
| `invoicing.delivery` | delivery note |
| `invoicing.customer` | customer |
| `warehouse.purchase` | purchase |
| `warehouse.supplier` | supplier |
| `warehouse.component` | component (e.g. equipment bought) |
| `production.run` | production run |
| `accounting.bank_transaction` | bank transaction |
| `url` | anything outside: a link to a contract, a shop order, a cloud document |

An entry may have several links (one income entry → its payment, invoice and order). The other
side shows them too: an order or purchase gets an "Accounting" list of the entries that point
at it.

### Bank account and transactions

- `BankAccount`: own account in a book (linked to `SellerBankAccount` when it is the same),
  `currency`, import settings.
- `BankTransaction`: `account`, `date`, `amount` (+ in, − out), `currency`, counterparty
  account and name, variable / constant / specific symbol, message, the bank's own id
  (unique, so an import never duplicates), raw data; `status`: `unpaired` / `paired` /
  `ignored` (e.g. transfer between own accounts).
- **Pairing**: a transaction is allocated to one or more entries (`amount` per allocation, so one
  transfer can pay two invoices) and, for sales, to `DocumentPayment` rows (their
  `metadata.bank_transaction_id` is set).
- **Import**, in this order: GPC/ABO file (the Czech bank statement standard, offered by most
  banks), Fio API (token, scheduled fetch through Django-Q), CSV with a column mapping, later
  camt.053 XML.
- **Suggestions** when a transaction comes in: variable symbol = an issued proforma or invoice
  and the amount fits → record the sales payment and the income entry; amount and counterparty
  account fit a purchase → expense entry linked to the purchase; repeating counterparties
  (rent, insurance) → the category used last time.

## From sales and purchases (proposals, not silent bookings)

Tax records count money when it moves, so the sources are payments, not invoices:

- **Sales payment** recorded (by hand, MCP or bank pairing) → a draft income entry: amount,
  date, counterparty = customer, category *sales*, links to the payment, its document and the
  order. A refund → negative income. Confirming posts it.
- **Order expense** (`OrderExpense`) → a draft expense entry linked to the order.
- **Purchase paid** → a new "paid on" on purchases (or bank pairing) proposes an expense entry
  linked to the purchase and supplier, category *material* or *goods*.
- A setting per source says: *propose* (default), *post automatically*, or *off*.

Accounting (double-entry) later uses invoices too (receivable when invoiced, settled when paid);
see step 5.

## Reports

All for a chosen period (fiscal year by default, any range, month, quarter), per book:

- **Overview**: income, expense, result; tax-relevant income and expense and the tax base
  estimate; month-by-month chart; comparison with the previous year.
- **By category**: the book of income and expenses as columns, with totals.
- **By link**: per order (income received, expenses booked, realized margin), per customer, per
  supplier, per component.
- **Flat-rate expenses** (*paušální výdaje*): the tax base with actual expenses next to the one
  with 40 / 60 / 80 % flat rate, to see which is better.
- **To do**: unpaired bank transactions, draft entries waiting for confirmation, entries without
  a receipt, issued invoices not paid, purchases not paid.
- **Export**: the book of income and expenses as PDF and XLSX for the accountant or the tax
  return; CSV of entries; later an export for accounting software (e.g. Pohoda XML).
- **Year closing**: lock the year (entries become read-only), carry opening balances of cash and
  bank accounts into the next year.

## Settings

Settings → Accounting (only for an `accounting` admin):

- module switch (like `SalesSettings.enabled`: when off, menu, API and MCP tools are gone);
- books: per seller, mode *tax records* / *accounting*, fiscal year start, VAT payer;
- categories (tax records), later chart of accounts (accounting);
- entry number series;
- bank accounts and their import (file, Fio token, CSV mapping);
- proposals from sales and purchases: propose / post / off per source.

Permission area `accounting` (read / write / admin), separate from `sales`.

## UI

New menu **Accounting**:

- **Overview** — the year at a glance and the to-do list.
- **Entries** — table with filters (period, direction, category, source, status, linked object,
  text), "Add entry" dialog: amount, date, category, counterparty, description, **links** picked
  by searching across the registry (order number, invoice number, purchase, supplier, URL),
  receipt upload. Draft entries are confirmed in bulk.
- **Bank** — accounts, import, transactions with suggested pairs; pairing dialog that can also
  create the entry or the sales payment in one go.
- **Reports** — the reports above with period picker and export.
- On an **order**, **purchase** and **supplier** page: a small "Accounting" card listing linked
  entries (only when the module is on).

## MCP

- `list_accounting_books()`, `list_accounting_categories(book)`, `list_accounting_link_targets()`
- `list_accounting_entries(book, period / date_from, date_to, direction, category, status, linked_to, query)`
- `create_accounting_entry(book, date, direction, amount, currency, category, description, counterparty, document_number, links=[{target, id} | {url, label}], post=True)`
- `update_accounting_entry(...)`, `post_accounting_entries(ids)`, `delete_accounting_entry(id)` (not in a locked year)
- `link_accounting_entry(entry, links)`, `unlink_accounting_entry(entry, link_ids)`
- `list_bank_transactions(account, status, period)`, `import_bank_statement(account, file_url | content, format)`
- `pair_bank_transaction(transaction, entries=[{entry, amount}] | documents=[{document, amount}] | create_entry={…})`, `ignore_bank_transaction(transaction, reason)`
- `accounting_report(book, period, group_by=category | month | order | customer | supplier)`
- `accounting_todo(book)` — unpaired, drafts, missing receipts.

## Steps

1. **Core of tax records**: new app `nextintranet_accounting`, settings switch, permission area,
   books, categories (seeded), entries with numbering, links (registry + URL), receipts through
   the files registry, manual entry UI, entries list, overview and category report for a period,
   MCP for entries and reports. Tests.
2. **Sales and purchases**: proposals from `DocumentPayment`, `OrderExpense`, purchases (with
   "paid on" on purchases), the Accounting card on order / purchase / supplier pages.
3. **Bank**: accounts, GPC/ABO and CSV import, Fio API fetch, transactions, suggestions and
   pairing with entries and sales payments, MCP.
4. **Reports and closing**: per-link reports, flat-rate comparison, PDF/XLSX book export, year
   locking and opening balances.
5. **Accounting (double-entry)**: chart of accounts, entries with debit/credit lines
   (*předkontace* per category or source), journal, general ledger, trial balance, balance sheet
   and profit and loss, receivables and payables from invoices (accrual). A separate, more
   detailed plan before starting.

## Later

- VAT records and the VAT return / control statement (*kontrolní hlášení*) for VAT payers.
- Asset register and depreciation (*evidence majetku, odpisy*).
- Travel orders and per-diems, payroll.
- Receipts read automatically from uploaded PDFs/photos (amount, date, supplier) into a draft
  entry.

## Notes

The module keeps records and prepares reports; whether a given entry is tax-relevant, and the
tax return itself, stay the user's and the accountant's call. Category presets and report names
follow Czech practice but are editable.

## Questions

1. **Who keeps what**: is it first for a sole trader's tax records (non-VAT payer), with
   accounting for a company later, or is the company needed first?
2. **Bank**: which banks? Fio has an API; for others a GPC/ABO or CSV statement export is needed.
3. **Proposals from payments**: should a recorded sales payment create a draft entry to confirm
   (recommended), or post it right away?
4. **Relation to an accountant**: own records with exports for the accountant (recommended), or
   is a specific accounting software expected to receive the data (which one)?
5. **"polisování"** in the request — did you mean invoices (*fakturace*), receivables
   (*pohledávky*), insurance policies, or something else an entry should link to?
