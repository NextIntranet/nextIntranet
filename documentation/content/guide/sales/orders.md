---
title: Orders & documents
description: Customer orders with items, stock material, costs, charts and the quotes and invoices issued from them.
---

# Orders & documents

An order ("zakázka") is one job for one customer. It holds what you sell, what the job
cost you (the warehouse components it uses up and other expenses), and every document
that went to the customer: quote, proforma invoice and invoice. You find it under
**Sales** in the sidebar.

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
- **Payment methods**: the forms of payment an order can have, see
  [Payment methods](#payment-methods).

Day-to-day data is in the **Sales** menu:

- **Price list** (optional): the items you sell repeatedly, see [Items](#items), and the
  warehouse components each of them is made of, see [Kits](#kits-price-list-items-made-of-stock).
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
| `draft` | Being prepared, nothing sent yet. | Creating the order |
| `quoted` | A quote was sent, waiting for the customer. | Issuing a quote |
| `in_progress` | Accepted and being delivered. | Issuing a proforma invoice |
| `awaiting_payment` | Invoiced, waiting for the payment. | Issuing an invoice |
| `paid` | Invoiced and paid. | Paying the last open invoice in full |
| `cancelled` | Cancelled or lost. | **Cancel order** in the order menu |

Documents only move an order forward. To correct the status, or to skip a step, click
the step in the bar at the top of the order.

Items can be changed in `draft`, `quoted` and `in_progress`. Later they are locked;
move the order back to **In progress** to edit them.

### What the order page shows

The order page puts first what the current step needs and folds the rest to one line
with a summary (e.g. **Items · 3 items · 11 100,00 Kč**, **Profit · Margin …**); click a
folded card to open it. A draft and a sent quote open the items, notes, customer and
documents; an order in progress adds payments and costs; once invoiced, payments and
documents come first and the locked items are folded; a paid order shows payments and
profit. Cards you open or fold stay that way for that step, in this browser.

The page uses the whole width of the window. When it is wide enough, the cards sit in a
wider left column (items, payments, costs, notes) and a narrower right one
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

A price list item can have **options**: extras with their own price, for example a
second sensor of a camera. Picking such an item opens a dialog where you tick the
options this order includes; their prices are added to the unit price and the line's
description lists each of them with what it adds, e.g. `+ Second sensor: 3 000,00 Kč`
(a free option is listed by its name only). The description is printed on the documents
and can be edited like any other. Options are managed under the item in
**Sales → Price list**, where an option is added together with its price: it needs one
in at least one currency (0 if it is free). In the dialog each option shows its price
for the order's currency and you can change it for this order; an option without a
price there has to get one before the item can be added.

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

A price list item, and each of its options, can have its own price in each of those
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

Adding an item puts its warehouse components into the order's **stock material** (see
below); nothing is reserved or removed from stock until you say so.

### Kits: price list items made of stock

What you sell and what leaves the warehouse are often not the same line. A "camera kit"
on the invoice may be a camera and a flash disk in the warehouse, two components. In
**Sales → Price list**, **Add stock components** under an item lists the components it is
made of, with the quantity per unit of the item. A component can be tied to one of the
item's options (**With …**): it comes only when that option is ticked, e.g. the
wide-angle lens of the option "Wide-angle lens".

When the item goes into an order, its components (and those of the ticked options)
become the order's stock material, linked to the item. An item picked **From
warehouse** is its own component. A component can be a warehouse [kit](../warehouse/kits.md) too: the order
then takes assembled kits first and the kit's parts for the rest.

**Is it in stock?** The add dialog lists what the line would take from stock for the
quantity and options chosen, with what is free in the order's warehouse (your home
warehouse before the order has one), besides other holds and besides what the order
already needs. A line the warehouse cannot give is marked **only … free**, with what is
on its way. You can still add it. A line added without the dialog warns in a message
when its material is short.

## Costs

The **Costs** card has two parts.

**Stock material** is the list of warehouse components the order uses up, kept apart
from the items printed on the documents. A line that came with an item counts **per
unit of that item** ("for Camera kit · 2 per unit", with the total below), so it follows
the item's quantity; a line added by hand under the list (search the warehouse, give a
quantity) holds its total. Each line has a unit cost, prefilled from the component's
last purchase price (else its internal price) and converted to the order's currency,
and a note. The **Stock** column shows how many are free in the order's warehouse
besides this order; lines of the same component share it, and a line that does not have
enough is marked **only … free**.

When anything is short, a yellow panel above the list says per component what is
needed, free, missing, on its way (open purchases and transfers into the warehouse),
already **requested** and already **ordered**. **Request missing** creates a purchase
request for each missing component, to be delivered to the order's warehouse: one open
request per component and order, so pressing it again updates the quantity instead of
adding a request. The quantity is what is missing minus what is already ordered on a
purchase that is not completed. The requests show up under **Warehouse → Purchase
requests**, tagged with the order number.

**Other expenses** are costs that are not stock: shipping, subcontracts, material
bought on the side.

### Reserve and issue

The material goes through two steps:

1. **Reserve**: choose the warehouse in the card (the user's home warehouse is the
   default, or the only warehouse) and press **Reserve**. The order now holds its
   material there: the component pages list it under the warehouse's reservations
   (source `sales`, linked to the order) and other orders, BOMs and reservations see it
   as taken. The hold follows the list: a line added later is held too. **Release**
   drops it; cancelling the order ends it.
2. **Issue from stock**: when the order is completed, the material is booked out of the
   warehouse, oldest packets first, as a `sell` stock operation per packet. Either all of
   it is issued or nothing: when a line lacks stock in the warehouse, the message names
   what is missing. Each line's unit cost becomes what the stock was actually worth.
   Issuing an **invoice** offers **Issue the stock material** (ticked) in the dialog, so
   invoicing and issuing happen in one step; if stock is short, neither happens.

Once issued, the material and the items it belongs to can no longer be changed, and the
order cannot be deleted. **Return to stock** puts everything back into the packets it
came from: the issue operations are set to zero and stay in the packet history, and a
reserved order holds the material again.

## Profit

The **Profit** card shows revenue without VAT and what it splits into: stock material,
other item costs (the unit cost of items that have no stock material; **Show unit
costs** in the items shows it, an item with material shows its material cost there
instead), expenses and the margin. A bar above the figures shows the split in percent.

## Sales overview charts

The **Orders** page has a **Sales overview** above the list, in the base currency (other
currencies are converted with today's rates). An order counts in the month of its first
invoice that is not cancelled; orders without one are the **pipeline**. Choose 3, 6, 12
or 24 months; **Mine only** limits it to your orders. **Hide charts** folds it away, for
this browser.

- **Revenue split per month**: each bar is the invoiced revenue, stacked from stock
  material, other item costs and expenses up to the margin.
- **Margin share per month**: the margin ÷ revenue of each month's invoiced orders;
  the dashed line is the share over the whole period.
- **Margin share of the orders**: how many orders kept which part of their price as
  margin (margin ÷ revenue): loss, 0–10 %, 10–20 %, … 50 % and more.
- **Margin share against order size**: one dot per order, revenue across, margin share
  up; losses are red. Click a dot to open the order.
- **Top customers**: invoiced revenue per customer, split into costs and margin.
- **Best selling items**: the ten items (by name) with the most revenue, split into
  their costs (stock material, else the typed unit cost) and margin, with the margin
  share at the end of the bar. Order expenses are left out here, since they belong to
  the whole order.

The tiles above them sum up revenue, margin, costs and the pipeline.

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
stays in `awaiting_payment` until the last part arrives. A single payment can be removed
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
series has four formats made of text and these tokens:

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

The same workflow is available to assistants, see [Sales MCP tools](mcp.md).
