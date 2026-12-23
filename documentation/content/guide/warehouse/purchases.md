---
title: Purchases
description: Order components from suppliers, receive them and book them into stock.
---

# Purchases

A purchase is one order at one supplier. It leads you from the first item, through sending the order, to the
parts lying in their place in the warehouse.

Open **Warehouse → Purchases**.

![List of purchases in different states](../../img/purchases.webp)

## An order step by step

1. Click **New Purchase** and choose the supplier and currency.
2. Add the parts with **Add component**, or take them from a [list](lists.md#bulk-actions). Fill in the quantity, price and the
   **location** where they will be stored.
3. Order the parts at the supplier. **Download CSV for supplier** saves the items for its web shop.
4. When the parcel arrives, open the purchase and [receive it](#receiving-and-stocking).

![Items of a purchase with quantities, prices and locations](../../img/purchase-items.webp)

A button at the top moves the order to its next status:

| Status | What it means | Next button |
|--------|---------------|-------------|
| **Draft** | You are putting the order together. | Mark items defined |
| **Items defined** | Nothing more will be added. | Mark priced |
| **Priced** | Prices are filled in. | Close order |
| **Closed** | The order is final. | Mark exported |
| **Exported** | It was sent to the supplier. The bags were created and their labels can be printed. | Start receiving |
| **Receiving** | Parcels are arriving. | |
| **Stocking** | Received parts are being put away. | Complete order |
| **Completed** | Everything arrived and is in the warehouse. | |

## Supplier and currency

In **Purchase settings** you can change the order's **supplier** (only while its
component lines belong to that supplier) and pick the **currency** from the currency
list. The list and exchange rates (value of 1 unit in the base currency, CZK) are
managed in **Settings → Currencies**. The bundled rates are only rough starting values; update them.

## Mouser cart

When an administrator has [connected the Mouser order API](../../developer/api.md#mouser-order-api), an order at Mouser shows a
**Mouser cart** block above the items:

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

## Stock locations and expected packets

Every part in the order has a **location**, where it will be stored. The order cannot be marked as exported until all parts have one.

At that moment a bag is created for each part, in the state **Expected**. It is empty and does not count as stock, but it has its place and
you can print its label in advance. When the parts arrive, they go into this bag, even when they come in several parcels.

## Receiving and stocking

![Receiving a parcel and confirming that the parts are put away](../../img/purchase-receiving.webp)

1. **Receive goods** — when a parcel comes, check it, tick the items and enter how many pieces arrived. Less than ordered is fine, the
   rest can be received later. Tick **Queue labels** to have the labels ready in a [print queue](../printing/print-queues.md).
2. Stick the labels on and carry the bags to their places. The [put-away check](put-away.md) tells you whether you are at the right shelf.
3. **Confirm stocking** — tick what is put away and click **Confirm selected as stocked**. Only now do the parts count as stock, at the
   price from the order.

When everything has arrived and is in stock, the order is completed by itself.

## Paying

With [accounting](../accounting.md) turned on, **Record payment** in the Accounting card records what you paid and connects it to the order.

## Purchase requests

A request is a wish to buy something, before anyone makes an order. Requests are items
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

## Permissions

You need the **warehouse-operations** area: `read` to look, `write` to order and receive. An assistant can do the same over
[MCP](../settings/mcp.md).

## Related topics

- [Suppliers](suppliers.md) — the vendor and order-code side of an order
- [Packets & stock operations](packets.md) — states of a bag
- [Packet pricing](pricing.md) — how the purchase price becomes the value of a bag
