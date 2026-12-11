---
title: Sales MCP tools
description: Every MCP tool of the sales module in detail - orders, items, stock material, reservation and issue, documents, payments and the sales overview.
---

# Sales MCP tools

The sales module registers its tools on the same MCP server as the warehouse and
production (`/mcp`). An assistant (Claude Code, Claude Desktop, Cursor, …) can do with
them everything a person does on the order page: find a customer, build an order from
the price list or the warehouse, keep its stock material, reserve and issue it, issue
quotes and invoices, record payments and read the sales overview.

How to connect a client and create a token is in [MCP integration](../settings/mcp.md).

## Access

| What | Rule |
|------|------|
| Token header | `X-Service-Token: <token>` (alias `X-Application-Key`) |
| Read tools | token scope `mcp:read` or `mcp:write` |
| Write tools | token scope `mcp:write` |
| Module switch | while **Settings → Sales → Sales module** is off, every tool answers *The sales module is turned off* |
| Acting user | the user who created the token: new orders are theirs (`created_by`, `responsible`), stock operations and payments are booked under their name |

Errors come back as a plain message, e.g. `Not enough stock in Praha. Lens: 1 of 2.` or
`items[1]: A new item needs a name, a catalog_item_id or a component_id.` (list
arguments name the entry that failed). A tool that changes several things does all of
them or none.

## Conventions

- **Order reference**: every `order` argument takes the order's UUID **or its number**
  (`2026-001`, `AM-260201`).
- **Ids**: orders, customers, sellers, documents, price list items, components and
  warehouses are UUIDs; order items, material lines, expenses, options and price list
  component links are integers.
- **Dates**: ISO `YYYY-MM-DD`; empty means today (or the documented default).
- **Money**: amounts are strings with a decimal point (`"1250.00"`). Prices are
  **without VAT** when the seller is a VAT payer. An order is in one currency; warehouse
  prices and costs are kept in the base currency and converted into it.
- **Empty means "keep"**: in `update_*` tools an empty string (or `None`) leaves the
  value as it is.
- **What comes back**: tools that change an order return the whole order, the same as
  [`get_sales_order`](#get_sales_order), so the assistant always sees the new totals.

## Typical workflows

**Quote → invoice for a kit from the price list**

1. `list_customers(query="Ondřejov")` or `create_customer(...)`.
2. `list_sales_catalog_items(query="kamera", currency="CZK")` - note the item id and the
   ids of its options; `components` shows what it takes from stock.
3. `create_sales_order(customer_id=…, title=…, items=[{"catalog_item_id": …, "option_ids": [3], "quantity": 2}])`
   - the order gets the item lines **and** their stock material.
4. `issue_sales_document(order, "quote")` → send `pdf_url`.
5. Accepted: `reserve_sales_order_stock(order, warehouse_id=…)`.
6. Delivered: `issue_sales_document(order, "invoice", issue_stock=True)` - invoices
   and books the material out of the warehouse in one step.
7. Paid: `mark_sales_document_paid(document_id)`.

**Costs check**: `get_sales_order(order)` → `totals.margin`, `materials[].available`,
`stock.shortages`.

**Short of stock**: `check_sales_order_stock(order, catalog_item_id=…, quantity=3)` before
adding a line; `request_missing_sales_order_material(order)` to have the rest bought.

**Monthly report**: `get_sales_overview(months=12)`.

---

## Read tools

### `list_sellers`

`list_sellers()` - seller profiles (our issuing companies). Each has `is_vat_payer`
(decides whether documents show VAT), `default_currency`, `default_due_days`,
`default_vat_rate` and `bank_accounts` (one may be kept per currency; a document uses the
one for its currency, else the default one).

### `list_sales_payment_methods`

`list_sales_payment_methods()` - the active forms of payment. `is_transfer` methods print
the bank account and the payment QR code. Orders and documents refer to a method by its
`id`, its Czech `name` or its English `name_en`; `"transfer"` means any bank transfer.

### `list_number_series`

`list_number_series()` - number series with their formats (`{year}`, `{yy}`, `{mm}`,
`{seq}`, `{seq:03d}`, and `{order}` in document formats) and `next_order_number`.

### `list_sales_catalog_items`

`list_sales_catalog_items(query="", currency="", limit=200)` - the active price list.

| Argument | Meaning |
|----------|---------|
| `query` | text in the name or description |
| `currency` | the order's currency; adds `price` = what an order in it would use, with `converted: true` when it was computed by the exchange rate |
| `limit` | default 200, max 500 |

Each item has `id`, `name`, `description`, `unit`, `prices` (`{"CZK": "1500.0000", …}`),
`vat_rate` (null = the seller's default), `unit_cost` (base currency), `options` and
`components`:

```json
{
  "id": "6c1…", "name": "Meteor camera kit", "prices": {"CZK": "16500.0000"},
  "components": [
    {"id": 1, "component_id": "a7…", "component_name": "ZWO ASI 585MC", "option_id": null, "quantity": "1.000"},
    {"id": 2, "component_id": "b3…", "component_name": "Flash disk 64 GB", "option_id": null, "quantity": "2.000"}
  ],
  "options": [
    {"id": 3, "name": "Wide-angle lens", "prices": {"CZK": "2400.0000"},
     "components": [{"id": 4, "component_name": "Lens 2.5 mm", "option_id": 3, "quantity": "1.000"}]}
  ]
}
```

`components` are the warehouse components one unit of the item is made of; an option's
own `components` come only when the option is ticked.

### `list_customers`

`list_customers(query="", limit=100)` - the address book; `query` searches the name,
company ID (IČO), VAT ID (DIČ), city and e-mail. Max 500.

### `list_sales_orders`

`list_sales_orders(query="", status="", customer_id="", limit=100)` - one row per order
with customer, status, `totals`, `payment` and `stock_state`.

| Argument | Meaning |
|----------|---------|
| `query` | order number, title, customer name or a document number |
| `status` | one or more of `draft`, `quoted`, `in_progress`, `awaiting_payment`, `paid`, `cancelled`, separated by commas |
| `customer_id` | UUID |

### `get_sales_order`

`get_sales_order(order)` - the whole order. Besides the header (number, title, status,
currency, language, payment method, responsible, notes) it has:

| Block | Content |
|-------|---------|
| `seller`, `customer` | full profiles |
| `items` | the lines printed on documents: `id`, `name`, `description`, `quantity`, `unit`, `unit_price`, `discount_percent`, `vat_rate`, `unit_cost`, `stock_unit_cost`, `total_net`, `component_id` |
| `materials` | the stock material, see below |
| `stock` | `state` (`none` / `reserved` / `issued`), `warehouse_id`, `warehouse_name`, `reserved_at`, `reserved_by_name`, `issued_at`, `issued_by_name`, `warehouses` to choose from, and `shortages` (below) |
| `expenses` | other costs: `id`, `date`, `description`, `supplier`, `amount` |
| `documents` | issued quotes, proformas and invoices with totals, payments and `pdf_url` |
| `totals` | `total_net`, `total_vat`, `total`, `vat_breakdown`, `stock_cost`, `item_cost`, `total_cost`, `expenses`, `margin` |
| `payment` | `state` (`none` / `awaiting` / `partial` / `overdue` / `paid`), `paid_amount`, `unpaid_amount`, `next_due_date` |

A material line:

```json
{
  "id": 17, "component_id": "b3…", "component_name": "Flash disk 64 GB",
  "order_item_id": 5, "order_item_name": "Meteor camera kit",
  "quantity": "2.000", "total_quantity": "4.000",
  "unit_cost": "250.0000", "total_cost": "1000.00", "note": "",
  "issued_quantity": null,
  "available": {"on_hand": 20.0, "free": 20.0}
}
```

- `quantity` is **per unit of the item** when `order_item_id` is set, else the total;
  `total_quantity` is always the total.
- `available` is the stock in the order's warehouse not held by anything else; this
  order's own hold is not counted, and lines of the same component share it (a later
  line sees what the earlier ones left). `free < total_quantity` means issuing would fail.
- `issued_quantity` is set once the material is issued.

How the totals are put together:

- `stock_cost` = all material lines (`total_quantity × unit_cost`).
- `item_cost` = `quantity × unit_cost` of items **without** material (an item with
  material costs what its material costs; its `stock_unit_cost` is that per unit).
- `total_cost` = `stock_cost + item_cost`; `margin` = `total_net − total_cost − expenses`.

`stock.shortages` has one row per component of the material not issued yet:

| Key | Meaning |
|-----|---------|
| `needed` | the order's total of it |
| `on_hand`, `free` | in the order's warehouse (everywhere without one), `free` without this order's hold |
| `incoming` | on its way there: running purchases and open transfers |
| `missing` | `needed` minus what is free |
| `requested` | on the order's open purchase request (`request_id`) |
| `ordered` | on a purchase that is not completed yet |
| `to_request` | what a purchase request would still have to cover |

### `check_sales_order_stock`

`check_sales_order_stock(order, catalog_item_id="", option_ids=None, component_id="", quantity=1)`
- before a line is added: what it would take from stock and whether the warehouse has it.
Free stock is counted in the order's warehouse (else the acting user's home warehouse,
else everywhere), besides other holds and besides what the order already needs of the
same component. Returns `warehouse_id`, `warehouse_name`, `enough` and `lines`
(`component_id`, `component_name`, `per_unit`, `needed`, `on_hand`, `free`, `incoming`,
`enough`).

### `list_sales_documents`

`list_sales_documents(doc_type="", status="", order="", limit=200)` - issued documents
with totals, `payments`, `paid_amount`, `remaining_amount`, `is_overdue` and `pdf_url`.
`doc_type`: `quote`, `proforma`, `invoice`; `status`: `issued` (unpaid), `paid`,
`cancelled`, `replaced` (a quote a newer version took the place of).

### `get_sales_overview`

`get_sales_overview(months=12, responsible="", seller_id="", customer_id="")` - the
figures behind the charts on the Orders page, **in the base currency** (other currencies
converted with today's rates).

| Argument | Meaning |
|----------|---------|
| `months` | how many months back, the current one included (1-60) |
| `responsible` | username: only that user's orders |
| `seller_id`, `customer_id` | UUID filters |

An order counts in the month of its **first invoice that is not cancelled**; orders
without one are the pipeline. Returns:

| Key | Content |
|-----|---------|
| `currency`, `since`, `until`, `months` | the frame |
| `totals` | `orders`, `revenue` (excl. VAT), `stock_cost`, `item_cost`, `expenses`, `margin`, `margin_percent` |
| `monthly` | one row per month (`month` = `YYYY-MM`) with the same figures |
| `margin_buckets` | `label` (`Loss`, `0–10 %`, … `50 % +`), `orders`, `revenue`: how the margin share spreads |
| `top_customers` | up to 8 by revenue: `name`, `orders`, `revenue`, `margin` |
| `products`, `products_count` | the 10 items (by name) with most revenue: `orders`, `quantity`, `revenue`, `cost` (stock material, else the typed unit cost), `margin`, `margin_percent`, before order expenses; how many items there are |
| `pipeline` | `draft`, `quoted`, `in_progress`: `orders` and net `revenue` |
| `orders` | every invoiced order (largest first, max 300): `number`, `customer`, `month`, `revenue`, `margin`, `margin_percent` |
| `unconverted_currencies` | currencies without a rate, added up unconverted |

---

## Write tools

### Customers

`create_customer(name, company_id="", vat_id="", street="", city="", zip_code="", country="", contact_person="", email="", phone="", note="")`
adds an address book entry; `update_customer(customer_id, …)` changes the fields given
(empty keeps).

### Price list

`create_sales_catalog_item(name, unit_price=0, currency="", description="", unit="ks", vat_rate=None, unit_cost=None)`
adds an item with a price in `currency` (the base currency when empty). `vat_rate` None
uses the seller's default; `unit_cost` is in the base currency.

`update_sales_catalog_item(catalog_item_id, name="", unit_price=None, currency="", description="", unit="", vat_rate=None, unit_cost=None, is_active=None)`
- a price given here is set for its currency only; the other currencies stay.
`is_active=False` hides the item. Orders keep their copy.

#### `set_sales_catalog_item_components`

`set_sales_catalog_item_components(catalog_item_id, components, remove_component_ids=None)`
says which warehouse components the item is made of.

| Key of a `components` entry | Meaning |
|----------------------------|---------|
| `component_link_id` | int, to change an existing link; omit to add one |
| `component_id` | warehouse component UUID (see `search_components`) |
| `quantity` | per unit of the item, default 1 |
| `option_id` | int: the component comes only with that option ticked; `null` makes it unconditional |

```json
{"catalog_item_id": "6c1…",
 "components": [{"component_id": "a7…"}, {"component_id": "b3…", "quantity": 2},
                {"component_id": "c9…", "option_id": 3}]}
```

Returns the item. Options themselves (name and price) are kept in the UI.

### Orders

#### `create_sales_order`

`create_sales_order(customer_id, title="", seller_id="", series_id="", currency="", language="", customer_reference="", note="", internal_note="", items=None, payment_method="", responsible="")`

Creates a `draft`. Defaults: the default seller, the series that seller used last
(else the default series), the seller's currency, Czech, the default payment method,
the acting user as responsible. `items` takes the same entries as
[`set_sales_order_items`](#set_sales_order_items).

#### `update_sales_order`

`update_sales_order(order, title="", status="", customer_id="", seller_id="", currency="", language="", customer_reference="", note="", internal_note="", payment_method="", responsible="", stock_warehouse_id="")`

Changes the header. `status` corrects or reopens an order (documents move it forward by
themselves; items are editable in `draft`, `quoted`, `in_progress`). `currency` does not
convert prices already entered. `responsible` is a username of a user with write access
to sales. `stock_warehouse_id` is the warehouse the material is reserved in and issued
from (`stock.warehouses` of the order lists them); it cannot change once the material is
issued.

#### `set_sales_order_items`

`set_sales_order_items(order, items, remove_item_ids=None)` adds or changes lines.

| Key | Meaning |
|-----|---------|
| `item_id` | int, to change a line; omit to add one |
| `catalog_item_id` | price list item: fills name, unit, price (in the order currency), VAT and cost |
| `option_ids` | with `catalog_item_id`: the ticked options; their prices are added and they are listed in the description |
| `option_prices` | `{option id: price}` over the price list ones |
| `component_id` | warehouse component: fills name, selling price and cost |
| `name` | a manual line |
| `description`, `quantity`, `unit`, `unit_price`, `discount_percent`, `vat_rate`, `unit_cost` | given values win over the source's defaults |

A **new** line also brings its stock material: a warehouse item one unit of its
component per unit, a price list item its `components` plus those of the ticked
options, linked to the line (per unit). Removing a line removes its material. Once the
material is issued, a line that has material can be neither removed nor change its
quantity.

#### `set_sales_order_materials`

`set_sales_order_materials(order, materials, remove_material_ids=None)` keeps the stock
material by hand: extra parts, a different quantity, a cost correction.

| Key | Meaning |
|-----|---------|
| `material_id` | int, to change a line; omit to add one |
| `component_id` | warehouse component UUID (required for a new line) |
| `order_item_id` | int: tie the line to an item, `quantity` then counts per unit of it |
| `quantity` | default 1; more than zero |
| `unit_cost` | per unit in the order currency; default the last purchase price, else the internal price, converted |
| `note` | free text |

Refused once the material is issued (`return_sales_order_stock` first) or when the order
is cancelled.

#### Reserve and issue

| Tool | What it does |
|------|--------------|
| `reserve_sales_order_stock(order, warehouse_id="")` | the order holds its material in the warehouse (given, else the order's, else the acting user's home warehouse or the only one; with several warehouses one must be chosen). The hold is computed from the material list, so later lines are held too; it ends with issue, release or cancelling the order. Reservations show it as source `sales`. |
| `release_sales_order_stock(order)` | drops the hold, issues nothing |
| `issue_sales_order_stock(order, warehouse_id="")` | books every line out of the warehouse: a `sell` stock operation per packet, oldest stocked packets first, `reference` = the order UUID. All or nothing: a shortage is reported per component (`Lens: 1 of 2`). Each line's `unit_cost` becomes the real stock price. |
| `return_sales_order_stock(order)` | undoes the issue: the operations are set to 0 (kept in the history), the packets get their stock back, a reserved order holds again |
| `request_missing_sales_order_material(order)` | a purchase request for every component the warehouse is short of (`to_request` > 0), delivered to the order's warehouse, tagged `source = {"type": "sales", "order_id", "order_number", "component_id"}`. One open request per component: asking again updates it. Fails when nothing is missing. |

#### Expenses

`add_sales_order_expense(order, description, amount, expense_date="", supplier="", note="")`
records a non-stock cost (net, order currency); `delete_sales_order_expense(order, expense_id)`
removes one.

### Documents and payments

#### `issue_sales_document`

`issue_sales_document(order, doc_type, number="", issue_date="", due_date="", taxable_date="", valid_until="", payment_method="", bank_account_id="", issue_stock=False)`

Issues a frozen snapshot of the order and returns it with `pdf_url`.

| Argument | Meaning |
|----------|---------|
| `doc_type` | `quote`, `proforma` or `invoice` |
| `number` | the next number of the order's series when empty; a further quote is a version of the first (`N20260001-2`) and replaces it |
| `due_date` | proforma / invoice; default issue date + the seller's due days |
| `taxable_date` | invoice of a VAT payer; default the issue date |
| `valid_until` | quote; default + 30 days |
| `payment_method` | name or id; the order's method when empty |
| `bank_account_id` | one of the seller's accounts; default the one for the order's currency, else the default. The amount is never converted. |
| `issue_stock` | with an invoice: also issue the stock material, in the same step - when stock is short, neither the invoice nor the issue happens |

An invoice deducts what was paid on the order's proformas. Issuing moves the order
forward: quote → `quoted`, proforma → `in_progress`, invoice → `awaiting_payment`.

#### `mark_sales_document_paid`

`mark_sales_document_paid(document_id, paid_at="", amount="", note="")` records money
received for a proforma or an invoice. Without `amount` everything left is paid; a
smaller amount leaves the document partly paid. Paying the last open invoice in full
moves the order to `paid`.

#### `cancel_sales_document`

`cancel_sales_document(document_id)` cancels a document; it keeps its number. A
proforma settled by an invoice is cancelled only after the invoice.

## What is UI-only

Seller profiles and their bank accounts, number series, payment methods, the module
switch, price list **options** (their names and prices), files and notes of an order,
and taking back a single payment are managed in the intranet UI.

## Deployment note

After deploying changed MCP tools, restart **all** `web` replicas together; mixed
versions answer `Unknown tool` intermittently.
