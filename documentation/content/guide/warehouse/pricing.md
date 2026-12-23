---
title: Packet pricing
description: Where the unit price and the total value of a bag come from.
---

# Packet pricing

Each bag shows its **unit value** and **total value**. Both are worked out from what you paid for
the parts; you never type them in. The coloured badge under the unit value says where it comes from.

## How the value is found

1. **From purchases.** Every purchase or addition with a price is remembered. When parts are taken, the oldest
   are used first, so the value is what you paid for those still in the bag.
2. **Average.** If the bag holds more pieces than its priced purchases explain, the rest get the average price of
   those purchases.
3. **Internal price.** If no price was ever recorded, the **internal price** of the component is used. You set it
   with **Edit** on the component page.

**Example:** you bought 100 pieces for 2 CZK and later 100 for 3 CZK, and used 150. The 50 left are from the second
purchase, so they are worth 150 CZK, 3 CZK each.

## The badge

| Badge | Meaning | What to do |
|---|---|---|
| **Purchase (FIFO)** | From real purchase prices. | — |
| **Internal price** | No purchase price, the internal price is used. | Fine for things you make or have had for years. |
| **⚠ Internal price (not applied)** | There is an internal price, but the value is still 0. | The bag may be empty. Otherwise an administrator can run **Settings → Packet recalculation**. |
| **No price** | No price is known. | Fill in the internal price, or the price of the purchase. |

## Where the values are used

- the material cost of a [production](../production/overview.md);
- the cost and profit of a [sales order](../sales/orders.md#expenses-and-profit);
- the value of the warehouse in the inventory report.

## Inventory PDF report

The [inventory report](inventory.md#valuation-report) uses the price at the time of counting. A purchase made later does
not change the value of a finished inventory. Bags that were not counted have their current value.

## Related topics

- [Packets & stock operations](packets.md)
- [Purchases](purchases.md)
- [Developer details of the calculation](../../developer/api.md#packet-price-calculation)
