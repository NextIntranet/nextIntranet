---
title: Purchases
description: Order components from suppliers, receive them and book them into stock.
---

# Purchases

A purchase is one order to one supplier. It moves through a fixed sequence of statuses,
and each status unlocks the next part of the workflow.

## Lifecycle

| Status | What happens |
|--------|--------------|
| `draft` | The order exists; lines are being added. |
| `items_defined` | All lines are known. |
| `priced` | Unit prices are filled in. |
| `closed` | The order is final and will not change. |
| `exported` | The order was sent to the supplier. **Draft packets are created here.** |
| `receiving` | Goods are arriving; partial deliveries are recorded as they come. |
| `stocking` | Received deliveries are being booked into stock. |
| `completed` | Everything is delivered and stocked. |

## Supplier, currency and Mouser cart

In **Purchase settings** you can change the order's **supplier** (only while its
component lines belong to that supplier) and pick the **currency** from the currency
list. The list and exchange rates (value of 1 unit in the base currency, CZK) are
managed in **Settings → Currencies**, or through the MCP tools `list_currencies` and
`set_currency_rate`. The bundled rates are only rough starting values; update them.

For Mouser the cart/order API uses a different key than the search API. Put it into
the supplier's `api_config` under `order_api`:

```json
{"order_api": {"provider": "mouser", "api_key": "...", "country_code": "CZ", "currency_code": "EUR"}}
```

Then the order shows a **Mouser cart** block above the items:

- **Create cart at Mouser** sends the component lines (supplier symbol and quantity) to the
  Mouser cart API (v1). The returned cart key is stored with the purchase.
- **Update Mouser cart** (once a cart is linked) overwrites that cart with the current items.
  Lines that are no longer in the purchase are removed from the cart.
- **Check cart changes** reads the cart back from Mouser and lists differences against the
  purchase (different quantity, only in the cart, only in the purchase). Nothing is changed
  automatically.
- **Unlink** forgets the cart key; the cart itself stays at Mouser.

The cart is created through the API and identified by its cart key. It may not show up in the
cart of your logged-in mouser.com session, so use **Check cart changes** to see what is in it.
`currency_code` is optional; the purchase currency is used otherwise.

## Stock locations and expected packets

Every component line has a **stock location** — where the goods will end up. It is set while
the order is still being built, in the Location column of the item table, not only at receiving
time. This is required: exporting the order is blocked until every component line has one.

On export, each component line gets a **packet in the `expected` state**. The packet exists,
sits at its target location and can have its label printed, but it holds no stock yet:

- `count` is 0 and `is_active` is false, so it is **not** counted in inventory totals,
  location searches or BOM availability.
- Inventory shows expected packets in a separate group below the active ones.
- Receiving a delivery attaches it to that same packet — one packet per order line, even when
  the goods arrive in several partial deliveries.
- Confirming stocking books the quantity in and flips the packet to `stocked`.

Packet states are `expected`, `stocked`, `in_transit` and `retired`. `is_active` is derived
from the state and kept only for backwards compatibility.

## Receiving and stocking

Receiving records what physically arrived. Enter a quantity per line — less than ordered is
fine, the rest can be received later. Optionally queue packet labels to a print queue in the
same step.

Stocking confirms the received deliveries: it creates the `buy` stock operation with the line's
unit price, flips the packet to `stocked`, and completes the purchase automatically once every
line is fully delivered and stocked.

## Purchase requests

Purchase requests are wishes to buy something, filed independently of any order. They are items
of [lists](lists.md): the shared list **Requests** collects them, and any list marked *Counts as
purchase demand* adds to them. When you build a purchase for a supplier, open requests can be
attached to it, or you select items on a list and use **Create purchase**; either way the wish is
tracked through to delivery.

A request can name a **target location** — the warehouse or storage position where the parts
should end up. It is shown under the item on the list and changed in the item detail.

Requests can come straight from a production BOM: **Request** on a line that is short in the
BOM's warehouse (or **Request missing** for the whole BOM) files a request for the missing
quantity, targeted at the BOM's warehouse. Such requests link back to the BOM. A line keeps a
single open request, so requesting again updates it. Requests already attached to a purchase
count as ordered and are not requested again. See [BOMs](../production/boms.md#requesting-missing-parts).

## Automation

The whole flow is available over MCP — see [MCP integration](../settings/mcp.md).

## Related topics

- [Suppliers](suppliers.md) — the vendor and order-code side of an order
- [Packets & stock operations](packets.md) — the `expected`/`stocked` lifecycle in detail
- [Packet pricing](pricing.md) — how a `buy` operation's unit price feeds FIFO valuation
