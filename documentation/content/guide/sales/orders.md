---
title: Orders & documents
description: Customer orders with items, expenses and the quotes and invoices issued from them.
---

# Orders & documents

An order ("zakázka") is one job for one customer. It holds what you sell, what the job
cost you, and every document that went to the customer: quote, proforma invoice and
invoice. You find it under **Sales** in the sidebar.

![List of orders with their status, payments and deliveries](../../img/orders.webp)

## From a quote to a paid invoice

1. **New order** — choose the customer, currency and language.
2. Add what you sell under [Items](#items).
3. Issue a **Quote** and send its PDF to the customer.
4. When the customer agrees, issue a **Proforma invoice** if you want money in advance, and record the [payment](#payments-in-parts).
5. Send the goods and record a [delivery](#deliveries).
6. Issue the **Invoice** and record its payment. The order is then **Paid**.

You can skip what you do not need, for example go straight to the invoice.

![Order with its steps, items and totals](../../img/order.webp)

## Setup

The rarely changed setup lives in **Settings → Sales**:

- **Sales module**: turns the whole module on or off for the installation. When off,
  the Sales menu, its data and its MCP tools are unavailable to everyone; nothing is
  deleted. Changing it takes `admin` access to the `sales` area.
- **Seller profiles**: who issues the documents. A profile holds the company details,
  its bank accounts and whether the seller is a **VAT payer**. You can keep several
  profiles, for example a company and a sole trader.
- **Number series** (optional): how orders and documents are numbered, see
  [Numbering](#numbering).
- **Carriers**: who delivers your parcels, see [Deliveries](#deliveries).
- **Payment methods**: the forms of payment an order can have, see
  [Payment methods](#payment-methods).

Day-to-day data is in the **Sales** menu:

- **Price list** (optional): the items you sell repeatedly, see [Items](#items).
- **Sales → Customers**: the address book of recipients. Enter the company ID (IČO) and
  press **ARES** to fill the name and address from the Czech business register.

## Responsible user

Every order has one user who looks after it. Whoever creates the order is responsible
for it; the **New order** dialog shows the choice, and **Details** on the order shows it
later. Only a user with `admin` access to the `sales` area can make someone else
responsible, at creation or afterwards; the choice is among the users who can edit
orders. The orders list has a **Responsible** column and a **Mine only** filter.

## Lifecycle

| Status | Meaning | Reached by |
|--------|---------|------------|
| **Draft** | Being prepared, nothing sent yet. | Creating the order |
| **Quote sent** | A quote was sent, waiting for the customer. | Issuing a quote |
| **In progress** | Accepted and being delivered. | Issuing a proforma invoice |
| **Awaiting payment** | Invoiced, waiting for the payment. | Issuing an invoice |
| **Paid** | Invoiced and paid. | Paying the last open invoice in full |
| **Cancelled** | Cancelled or lost. | **Cancel order** in the order menu |

Documents only move an order forward. To correct the status, or to skip a step, click
the step in the bar at the top of the order.

Items can be changed until the order is invoiced. Later they are locked;
move the order back to **In progress** to edit them.

### What the order page shows

The order page puts first what the current step needs and folds the rest to one line
with a summary (e.g. **Items · 3 items · 11 100,00 Kč**, **Profit · Margin …**); click a
folded card to open it. A draft and a sent quote open the items, notes, customer and
documents; an order in progress adds payments and expenses; once invoiced, payments and
documents come first and the locked items are folded; a paid order shows payments and
profit. Cards you open or fold stay that way for that step, in this browser.

The page uses the whole width of the window. When it is wide enough, the cards sit in a
wider left column (items, payments, expenses, notes) and a narrower right one
(documents, customer, files, profit, details); on a narrower window they are all one
below the other, the open ones first.

Beside the status an order shows what is still to be paid, for example
**Partly paid · 600 € left**, once a proforma invoice or an invoice asked for money.

## Items

**Add item** under the items has three buttons:

- **From price list**: predefined items that are not warehouse components
  (services, fees, standard products) with their unit, unit price, VAT rate and unit cost;
- **From warehouse**: name, selling price and cost are taken from the component;
- **Custom item**: an empty line to type in by hand.

The first two open a search across the whole width of the card. It stays open after an
item is picked, so several can be added in a row; the cross beside it, or the same
button again, closes it.

Every field in the table saves when you leave it; a decimal comma works.

A price list item can have **sub-items**: extras with their own price, for example a calibration certificate.
Picking such an item opens a dialog where you tick the ones this order includes. They are listed under the
line with their prices, also on the documents, and are added to its unit price. You can change their price for
this order. A sub-item without a price in the order's currency has to get one first. Sub-items are managed
under the item in **Sales → Price list**.

![Price list with an item, its sub-items and prices in more currencies](../../img/price-list.webp)

The same dialog appears when the picked item has **no price in the order's currency**
(a price list item priced only in CZK in a EUR order, or any warehouse component in a
non-base currency). It shows the converted price and the rate, and asks for the price
to charge. For a price list item the confirmed price can be remembered as its price in
that currency.

The price list is kept in **Sales → Price list**. A custom line can be added to it from
its row menu with **Save to price list**. An order keeps a copy of the item, so a later
price change does not touch existing orders.

### Currencies

An order is in one currency, chosen when the order is created; the dialog suggests the
currency of the customer's previous order, otherwise the seller's default. Every
document issued from the order is in it. The currencies on offer are the
installation-wide list in **Settings → Currencies**, the same one purchases use.

A price list item, and each of its sub-items, can have its own price in each of those
currencies. Adding it to an order takes the price entered for the order's currency;
where there is none, the base-currency price is converted by the exchange rate from
Settings (shown as `≈`) and the dialog asks you to confirm it. Warehouse prices and unit
costs are in the base currency and are converted the same way.

Changing the currency of an order later does not convert the prices already entered.

For orientation, amounts in another currency also show a rough value in the base
currency (`≈ 7 503,50 Kč`): the totals in the orders list and its summary tiles, and the
total and margin of an order. It uses today's rates from **Settings → Currencies**, so it
moves with them; it is never stored or printed, and documents stay in the order's
currency.

- The unit price is **without VAT** when the seller is a VAT payer, and each item has
  its own VAT rate. For a seller who is not a VAT payer no VAT is charged and the VAT
  column is hidden.
- **Show unit costs** reveals what one unit costs you. It is never printed and only
  feeds the profit overview.

Adding a warehouse item does not reserve or remove stock. To hold the parts, make a [reservation](../warehouse/reservations.md).

## Expenses and profit

Record what the job cost besides the items: shipping, subcontracts, material bought on
the side. The **Profit** card shows revenue without VAT, minus item costs and expenses. With [accounting](../accounting.md) turned on,
payments and expenses can be passed on to it.

## Deliveries

The **Deliveries** card records what you sent to the customer and prints delivery notes. An order can be sent in several deliveries,
and one delivery in several parcels.

![New delivery with units to send, address, carrier and parcels](../../img/delivery.webp)

1. Click **New delivery**. Everything that has not been sent yet is filled in; lower the units if you send only a part. The note of a line is
   the place for serial numbers, you can scan them.
2. Check the address. It is taken from the customer and can be changed for this delivery.
3. Choose the **carrier** and enter or scan the **tracking number** of each parcel. It can also be added later.
4. **Dispatch** the delivery. It gets its number and the delivery note can be printed.
5. When the customer has it, mark it **delivered**.

Until it is dispatched, a delivery is a draft and does not count. On the order you then see how much of each line was sent, e.g. *6/10*.

- Items marked as a **service**, such as shipping or installation, are not delivered.
- What was already delivered cannot be removed from the order.
- A delivery note has no prices. Sending goods does not change the stock.

Carriers and the links to their tracking pages are kept in **Settings → Sales**.

## Files and notes

**Files** holds what came with the order, for example the customer's purchase order:
drop the file onto the card and give it a caption. **Notes** is a thread of Markdown
notes; a note can carry files too. Both are removed together with the order.

## Documents

| Document | Purpose |
|----------|---------|
| Quote | An offer with a validity date. **Update from order** re-reads the order into it; issuing another quote makes a new version, see [Quote versions](#quote-versions). |
| Proforma invoice | A request for an advance payment. Not a tax document. It can also be updated from the order while unpaid. |
| Invoice | The final invoice; a tax document when the seller is a VAT payer. What was paid on the order's proforma invoices is deducted. |

An issued document is a **frozen copy** of the order: later changes of the items, the
customer or the seller never change a document that already went out. An invoice
cannot be edited; cancel it and issue a new one. A cancelled document keeps its number.

Use **Preview PDF** in the issue dialog to see the document before it takes a number.

The due date of a proforma invoice or an invoice is entered as **days after the issue
date**, starting with the seller's default (14 days unless the seller profile says
otherwise); the dialog shows the resulting date. **Exact date** switches to a date
picker for a particular day.

Documents, previews and PDF files attached to the order open in a viewer over the page,
so you stay on the order. From there a PDF can be printed, downloaded or opened in a
new tab.

### Quote versions

An order has one quote number. The first quote takes the next number of the series;
every further quote issued from the same order is a new **version** of it and adds
`-2`, `-3`, … to that number (`N260201`, `N260201-2`), whenever it is issued. The quote
series is not used up by versions.

The new version takes the place of the earlier one, which is marked **Replaced**: it
stays in the list and its PDF can still be opened (with a REPLACED watermark), but it
can no longer be updated or cancelled. To change the current quote without keeping the
old wording, use **Update from order** instead; the number stays as it is.

### Payments in parts

The **Payments** card of an order shows what was requested, what was received and what
is left to pay (with the due date, red once overdue), and lists every payment received
with its date, document and note. Amounts in another currency also show their rough
value in the base currency.

**Record payment** in the Payments card, or in the menu of a proforma invoice or an
invoice, asks for the amount, the date and an optional note; from the card you also pick
the document when more than one is open. Once the order is invoiced, payments go to the
invoice. The amount is prefilled with everything that is left; type less for a payment
in part. The document then stays **Partly paid** and shows what is left, and the order
stays in **Awaiting payment** until the last part arrives. A single payment can be removed
with the cross beside it in the Payments card; **Mark as unpaid** on a paid document
removes all of them.

An invoice deducts what was actually received on the order's proforma invoices, also
when a proforma was paid only in part; the invoice then asks for the rest, and further
payments are recorded on the invoice.

### Payment methods

An order has one payment method, chosen when it is created (the default one unless you
pick another) and changeable in **Details**. Documents take the order's method; the
issue dialog can pick another for a single document. The method is printed on proforma
invoices and invoices, by its English name on English documents.

The list is kept in **Settings → Sales → Payment methods**. A method marked as a
**bank transfer** prints the seller's bank account and the payment QR code; any other
(cash, card, cash on delivery, …) prints only its name. A document keeps the method it
was issued with, so renaming or deleting a method later changes nothing that already
went out.

### Languages

An order is in one language, Czech or English, chosen when the order is created; the
dialog suggests the language of the customer's previous order. Every document issued
from the order is in that language. It can be corrected in the order's **Details**;
documents that are already issued keep the language they went out in.

### Bank accounts and the payment QR code

A seller profile can have several bank accounts, each optionally kept for one currency.
A document is paid to the account for its currency, otherwise to the default account;
the issue dialog shows the choice under **Paid to** and lets you pick another one.

The amount is never converted to the currency of the account. A CZK account can receive
a EUR payment, so a EUR invoice paid to it still asks for euros, on the document and in
the QR code.

Payable documents carry a payment QR code in the document's currency: Czech documents
the Czech "QR platba", English documents in EUR the SEPA (EPC) code that banks abroad
read. The IBAN is derived from a Czech account number when the account has none, and
is printed on documents in a foreign currency.

### Numbering

A **number series** ("číselník") says how an order and its documents are numbered. Each
series has a format for the order, for each kind of document and for delivery notes, made of text and these tokens:

| Token | Meaning |
|-------|---------|
| `{year}`, `{yy}` | Year as `2026` or `26` |
| `{mm}` | Month as `02` |
| `{seq}`, `{seq:02d}` | Counter, optionally padded with zeros |
| `{order}` | The number of the order (documents only) |

The counter restarts whenever the rest of the number changes, so a format with `{mm}`
counts within the month. A typical series:

| | Format | Result |
|---|--------|--------|
| Order | `AM-{yy}{mm}{seq:02d}` | `AM-260201`, `AM-260202`, … |
| Proforma invoice | `{order}P` | `AM-260201P` |
| Invoice | `{order}` | `AM-260201` |
| Quote | `N{yy}{mm}{seq:02d}` | `N260201`: quotes count on their own |

A second invoice of the same order (after a cancellation) gets `AM-260201-2`. A further
quote of an order is a version of its first quote, see [Quote versions](#quote-versions).

A new order takes the series its seller used last, otherwise the default one; the
dialog shows the number it will get. The order number and the series can be changed in
the order's **Details**; any number can also be typed in when issuing a document, and
the counter then continues from it.

Without any series, orders are numbered `2026-001` and documents `N20260001`
(quote), `Z20260001` (proforma) and `20260001` (invoice).

### VAT and advances

The invoice shows the full VAT recap per rate and deducts the paid advance from the
amount due. A separate tax document for the received advance payment is not issued;
if your accounting needs one, issue it outside of NextIntranet.

## Access

The module uses the `sales` area: `read` to see orders, `write` to change them and
issue documents, `admin` to hand an order to another responsible user and to turn the
module on or off. See [Permissions & roles](../settings/permissions.md).

## MCP

The same workflow is available to assistants, see
[MCP integration](../settings/mcp.md#sales-orders).
