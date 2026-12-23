---
title: Packets & stock operations
description: Bags with parts — add one, take from it, move it and see its history.
---

# Packets & stock operations

A **packet** is one real bag, reel or box with parts of one component. In the intranet it is also
called a bag. Each has a label, a place and a count, and an **S-number** (S001, S002, …) that
tells apart the bags of the same component.

The count changes only by recording what happened: you added, took or moved something. So you can
always see who did what and when.

![Page of a bag with its count, value, place and history](../../img/packet.webp)

## Add a bag

On the [component](components.md) page click **New packet** and choose its location and count.
Tick **Buy components** when you have just bought the parts, and enter the price and
supplier. Then print its label with the printer button and stick it on.

Bags from an order do not have to be added by hand, they are made by the
[purchase](purchases.md).

## Take, add or move parts

1. Open the bag. The quickest way is to scan its label.
2. Click **Add operation**.
3. Choose the type, enter the quantity and optionally a note.

![Form for a stock operation](../../img/packet-operation.webp)

| Operation | Use it when |
|---|---|
| **Purchase** | You bought more parts and put them into this bag. Enter the price per piece. |
| **Addition** | Parts came back or were found. |
| **Service withdrawal** | You took parts for your own use, a repair or a prototype. Enter the quantity with a minus, see below. |
| **Sale** | The parts were sold. |
| **Transfer (move)** | You moved parts into another bag of the same component. |
| **Transfer (separate)** | You split part of the bag into a new one. The new bag starts in the same location. |

For most types enter a plain number, the type says whether it is added or taken.
**Service withdrawal is different:** `-5` takes five pieces out, `5` returns five, and `=10` says that ten
are left in the bag. You can also calculate, e.g. `-3*4`.

**Moving the whole bag:** click **Edit** and change its location.

**The count is wrong:** count the parts in **Warehouse → [Inventory](inventory.md)**. The
difference is recorded for you.

Taking parts in production is recorded by [scanning there](../production/boms.md#sourcing-and-placing).

## States of a bag

| State | Meaning | Counts as stock |
|---|---|---|
| **Expected** | Ordered, has not arrived yet. It already has a place and you can print its label. | no |
| **Stocked** | Normal bag in the warehouse. | yes |
| **In transit** | Being moved. | yes |
| **Retired** | Not used any more, kept for the history. | no |

## Other codes on the bag

Under **External identifiers** you can add a code already printed on the bag, for example an EAN or
an old inventory number. You can scan it into the field. The bag is then found by it, too.

## Related topics

- [Packet pricing](pricing.md) — where the value of a bag comes from
- [Put-away check](put-away.md) — is this bag on the right shelf?
- [Label printer](../printing/label-printer.md)
