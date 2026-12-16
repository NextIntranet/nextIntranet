# Deliveries: delivery notes, parcels, tracking, partial delivery — plan

Status: **implemented** (steps 1–4; see *Later* for what is left). Answers taken: the address is kept per delivery (prefilled from the customer), the delivery note has no prices, deliveries have their own series (`{order}` allowed), stock is not touched yet.

## Today

- An order (`nextintranet_invoicing.Order`) has lines (`OrderItem`, optionally with sub-items
  `OrderItemExtra`), payments, and documents: quote, proforma, invoice. A document is a frozen
  snapshot rendered to PDF (`pdf.py`), numbered by the order's `NumberSeries`.
- Nothing describes what physically left the house: no delivery note, no parcel or tracking
  number, no way to say "2 of 3 cameras shipped".
- Sales does not move stock. A line may point to a warehouse `Component`, but issuing it from
  stock is manual in the warehouse.
- A customer has one address (billing). Goods often go elsewhere (observatory, site, person).

## Goals

1. An order can be delivered **in several deliveries** (partial delivery). Each delivery says
   which lines and how many units it contains.
2. One delivery can go **in several parcels**, each with its tracking number and link.
3. Each delivery has a **delivery note** (dodací list) as a PDF, in the order's language.
4. The order shows per line **ordered / delivered / left**, and a delivery state
   (none / partly delivered / delivered) next to the payment state.
5. Everything through the API and MCP, like payments.

Not in this step (see *Later*): stock issue from the warehouse, serial numbers per unit,
carrier APIs (labels, automatic tracking), invoicing per delivery.

## Worked example

Order AM-261202: 3× AMASP01 (each with glass dome and storage upgrade), 1× mounting kit,
1× installation service.

- **Delivery 1** (D2026-0001), 18. 12.: 2× AMASP01 + 1× mounting kit, carrier PPL, two
  parcels: `71234567890` and `71234567891`, links to PPL tracking. The order shows
  "partly delivered", AMASP01 2/3.
- **Delivery 2** (D2026-0002), 8. 1.: 1× AMASP01, Zásilkovna `Z 123 4567 890`. The order is
  "delivered". The installation service is not a delivered thing and is left out (see below).

## Model

All in `nextintranet_invoicing`, migration `0012_deliveries`.

### `Carrier` (Settings → Sales, like `PaymentMethod`)

| field | |
|---|---|
| `name` | "PPL", "Zásilkovna", "DPD", "Česká pošta", "GLS", "Personal pickup" |
| `tracking_url_template` | e.g. `https://www.ppl.cz/vyhledat-zasilku?shipmentId={tracking}`; empty = no link |
| `is_default`, `is_active`, `position` | |

A parcel's link = its own typed URL, else the template with `{tracking}` filled in.

### `Delivery`

| field | |
|---|---|
| `order` | FK, PROTECT |
| `number` | from the series: new `NumberSeries.delivery_format`, default `D{year}{seq:04d}`; `{order}` works like for documents (e.g. `{order}-D{seq}`) |
| `status` | `draft` → `dispatched` → `delivered`; or `cancelled` |
| `dispatch_date`, `delivered_at` | |
| `carrier` | FK `Carrier`, SET_NULL; its name is copied into the snapshot |
| delivery address | `recipient`, `contact_person`, `phone`, `street`, `city`, `zip_code`, `country` — prefilled from the customer (or its delivery address, see questions), editable |
| `note` | printed on the delivery note |
| `internal_note` | not printed |
| `snapshot` | frozen at dispatch: seller, customer, address, lines (name, sub-items, qty, unit), order number, customer reference |
| `created_by`, timestamps | |

### `DeliveryItem`

| field | |
|---|---|
| `delivery` | FK, CASCADE |
| `order_item` | FK `OrderItem`, PROTECT (a delivered line cannot be deleted from the order) |
| `quantity` | how many units of the line go in this delivery |
| `note` | free text per line, e.g. serial numbers until per-unit tracking exists |

Sub-items go with every unit of their line, so they are not delivered separately; the delivery
note lists them as bullets under the line, like the invoice.

### `DeliveryParcel`

| field | |
|---|---|
| `delivery` | FK, CASCADE |
| `tracking_number` | |
| `tracking_url` | optional; otherwise from the carrier template |
| `weight_kg`, `note` | optional |
| `position` | |

Parcels stay editable after dispatch (tracking numbers often arrive later) and are **not** part
of the frozen snapshot; the PDF always prints the current list.

## Rules (services.py)

- **Delivered quantity** of a line = sum of `DeliveryItem.quantity` over the order's deliveries
  that are `dispatched` or `delivered`. Drafts show as *planned* but do not count.
- **Left to deliver** = ordered − delivered. Dispatching more than is left is refused, unless
  the order line was raised first (no silent over-delivery).
- **New delivery** is prefilled with everything left on every deliverable line; the user lowers
  quantities or sets 0 to leave a line out. Lines with 0 are not stored.
- **Deliverable lines**: everything except lines marked as a service. New flag
  `OrderItem.is_service` (copied from a new `CatalogItem.is_service`, default false); a service
  line never appears on a delivery and does not count toward the delivery state.
- **Dispatch** assigns the number, freezes the snapshot, sets `dispatch_date`. A draft has no
  number and its PDF is a preview (like documents).
- **Delivered** (optional) records when the customer got it.
- **Cancel**: a dispatched delivery can be cancelled (it keeps its number, its quantities stop
  counting); a draft is simply deleted.
- **Order delivery state** (computed like `payment_summary`): `none` / `partial` / `delivered`,
  plus per line `delivered_quantity`, `planned_quantity`, `left_quantity`.
- Order status is **not** changed by deliveries in this step; the state shows next to it. (A
  later rule could be "paid and delivered → done".)
- Order lines that are part of a dispatched delivery can still be edited, but the quantity
  cannot drop below what was delivered.

## API

- `GET/POST /orders/{id}/deliveries/` — list, create a draft (`items: [{order_item_id, quantity, note}]`, address, carrier, note).
- `PATCH/DELETE /deliveries/{id}/` — edit a draft (lines, address, carrier, notes); delete a draft.
- `POST /deliveries/{id}/dispatch/`, `/delivered/`, `/cancel/`.
- `POST/PATCH/DELETE /deliveries/{id}/parcels/[{pid}/]` — parcels, also after dispatch.
- `GET /deliveries/{id}/pdf/` — the delivery note (preview for a draft).
- The order detail gains `deliveries` and `delivery` (state + per-line quantities).
- Carriers under Settings → Sales: `/carriers/`.

## Delivery note PDF

Same look as the other documents (`pdf.py`), titled *Dodací list* / *Delivery note*:

- seller; customer (billing) and **delivery address** side by side;
- delivery number, dispatch date, order number, customer reference, carrier;
- parcels: tracking numbers, and a small QR code with the tracking link when there is one;
- lines: name with sub-items as bullets, **quantity in this delivery**, unit; for a partial
  delivery also *ordered* and *still to deliver*, so the customer sees the rest is coming;
- no prices (see questions);
- note; "Received by / date / signature" field at the bottom.

## UI

- **Order → new card "Deliveries"**, after Payments:
  - state line, e.g. "Partly delivered · 3 of 4 units";
  - list of deliveries: number, date, carrier, status, parcels with clickable tracking links;
    a click opens the delivery (modal), like a payment;
  - "New delivery" → dialog with the lines and quantities to deliver (prefilled with what is
    left), delivery address (prefilled), carrier, date, note → saves a draft; buttons Preview
    PDF and Dispatch;
  - parcels edited in the delivery modal: rows of tracking number + optional link; adding a
    parcel after dispatch is allowed.
- **Items card**: per line a small "2/3 delivered" mark; service lines marked as service.
- **Orders list**: a delivery state column/badge and a filter "not delivered yet".
- **Settings → Sales**: carriers editor (name, tracking URL template), delivery number format
  in number series.
- **Price list**: "Service (not delivered)" checkbox.

## MCP

- `list_sales_deliveries(order)`, `get_sales_delivery(delivery)`
- `create_sales_delivery(order, items=[{item_id, quantity, note}], carrier, address…, note, dispatch=False)`
- `update_sales_delivery(delivery, …)` (draft), `dispatch_sales_delivery`, `mark_sales_delivery_delivered`, `cancel_sales_delivery`
- `set_sales_delivery_parcels(delivery, parcels=[{parcel_id?, tracking_number, tracking_url?, weight_kg?, note?}], remove_parcel_ids)`
- `list_sales_carriers()`
- `get_sales_order` returns the delivery state and per-line quantities.

## Steps

1. Model, migration, services (quantities, numbering, dispatch/cancel), API, tests.
2. Delivery note PDF (cs/en), preview for drafts.
3. UI: Deliveries card and modal, items marks, orders list column, carriers and series settings,
   service flag.
4. MCP tools and their tests; docs (`CLAUDE.md`, user documentation).

## Later

- **Stock issue on dispatch**: for lines with a warehouse component, take the units out of
  stock (from the order's reservation when there is one) with a `StockOperation`; cancelling
  the delivery puts them back.
- **Serial numbers per unit** on delivery lines, once `serial-tracking-plan.md` is in place
  (the per-line note covers it until then).
- **Carrier integration**: create the shipment and label at the carrier, fill tracking numbers
  and states automatically.
- **Invoice per delivery** (partial invoicing) and "delivery note no." printed on the invoice.
- **E-mail to the customer** with the tracking links on dispatch.

## Questions

1. **Delivery address**: is a delivery address per delivery enough (prefilled from the customer),
   or should customers keep a default delivery address (or several) in the address book?
2. **Prices on the delivery note**: without prices (usual), or a switch to print them?
3. **Numbering**: own series (`D2026-0001`) or derived from the order (`AM-261202-D1`)?
4. **Stock**: should dispatch already take component lines out of the warehouse in this step,
   or later as planned above?
