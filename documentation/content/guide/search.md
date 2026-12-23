---
title: Search
description: Find components, bags, locations, purchases and productions by name or code.
---

# Search

There are two searches. Use the first one when you look for a particular thing, the second one
to browse the catalog.

| | Search | Catalog search |
|---|---|---|
| Where | **Search** above the menu, or the **/** key on any page | The field on the left in **Warehouse → Catalog** |
| Finds | Components, bags, locations, purchases, productions | Components only |
| Good for | Getting to one thing quickly | Going through many components, with filters |

## Search from any page

Press **/** , type a part of the name or a code and pick a result. The label on the right says
what kind of thing it is.

![Search window with two resistors found](../img/search.webp)

You can type:

- a part of a **name** or **description**;
- a **supplier's part number** or the supplier's name;
- the **path of a location**, e.g. `Shelf A`;
- the content of a **label** or another code. It opens the thing the code belongs to;
- an **external identifier**: an EAN, an old inventory number or another code added on the page
  of a component or a bag under *External identifiers*. It has to be typed whole.

Only the best few matches of each kind are shown. When the thing you need is not among them,
type more of its name.

### Searching only one kind of thing

Write `source:` with the kind before the text: `source:packets sensor` looks only for bags.
You can use `components`, `locations`, `packets`, `purchases` and `productions`.

## Catalog search

In **Warehouse → Catalog** the field on the left filters the list by name and description.
Combine it with a **category** and a **location**, for example all capacitors in Shelf A.
See [Components](warehouse/components.md#find-a-component).

Supplier part numbers and external identifiers are not searched here, use the search above the
menu for them.

## Related topics

- [Scanning barcodes](scanning.md) — scan a label instead of typing
- [Components](warehouse/components.md)
