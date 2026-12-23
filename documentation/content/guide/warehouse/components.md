---
title: Components
description: The catalog of everything you keep in stock — find a component, read its page, add a new one.
---

# Components

A component is one kind of thing you keep: a resistor of one type, a screw, an enclosure, a
finished product. Its page brings together everything about it: how many you have and where,
who holds them, who sells them and where they are used.

## Find a component

Open **Warehouse → Catalog**. Filter on the left by text, category and location; switch
between cards, list and table at the top.

![Catalog with filters on the left and components as cards](../../img/catalog.webp)

The small numbers on a card are the stock in your home location (house), the stock everywhere
(globe), the reserved quantity (lock) and the quantity asked to be bought (cart).

You can also scan the label of a bag or use [Search](../search.md).

## The component page

![Page of a component with its stock, reservations and price](../../img/component.webp)

- **Stock** — the total, how much is reserved and how much is available. Bags that were only
  ordered or are retired do not count.
- **By warehouse** — the same for each [warehouse](locations.md#warehouse), and under it who
  holds the stock: a [reservation](reservations.md) or a production.
- **Purchase** — how many pieces are ordered and how many are requested.
- **Packets** — all bags with their S-number, place, count and price. Click one to open it.
- **Parameters**, **Documents**, **Suppliers** — see below.
- **Used in manufacturing** — the BOMs that need the component.

At the top right, **Edit** changes the name, description, category, tags, unit and prices. The **⋯**
menu has:

| Action | What it does |
|---|---|
| **Duplicate** | Makes a copy, handy for a similar part. |
| **Add packet** | Adds a bag, see [Packets](packets.md#add-a-bag). |
| **Request component** | Notes that it should be bought, see [Lists](lists.md). |
| **Reserve** | Holds some pieces for you, see [Reservations](reservations.md). |

The clipboard button next to the print buttons puts the component on one of your
[lists](lists.md).

## Add a component

Search first, so that the same part is not in the catalog twice. Then:

- **New component** in the catalog — enter the name, category and description by hand.
- **From supplier API** — shown when a supplier is connected. Choose the supplier and type or scan the part
  number; the name, description and parameters are filled in from the supplier.

Choose **Unit type** *Integer* for things counted in pieces and *Float* for things measured, such
as metres of cable.

## Parameters

Parameters are properties you can compare: *Resistance = 10k*, *Package = 0603*. Add one with
**Add parameter**. Some may come from the [category](categories.md#parameter-rules).

The kinds of parameters are kept in **Warehouse → Parameter types**, where each has a name, a
unit and optionally the allowed values.

## Documents

**Add document** attaches a datasheet, manual, photo or a link. One image can be the default
one; it is shown in lists. Put links here rather than into the description.

## Suppliers

**Assign supplier** says where the part can be bought and under what order code. You can scan
the code. See [Suppliers](suppliers.md).

## Prices

- **Internal price** — what one piece is worth when no purchase price is known, see
  [Pricing](pricing.md).
- **Selling price** — offered when you add the component to a [sales order](../sales/orders.md).

## KiCad symbol

A component can be picked in KiCad once it has a parameter whose name starts with `kicad:`, most importantly `kicad:symbol` with the
name of its symbol. See [KiCad HTTP library](../settings/kicad.md).

## Related topics

- [Packets & stock operations](packets.md)
- [Categories](categories.md)
- [Search](../search.md)
