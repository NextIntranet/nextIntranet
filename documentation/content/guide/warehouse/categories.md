---
title: Categories
description: Sort components into a tree and give a whole group the same parameters.
---

# Categories

Categories sort components into groups, for example *Passive components / Resistors*. They help
you to browse the catalog and to fill in the same parameters for all similar parts. Each
component has at most one category.

Do not use categories for places. Where a thing is stored is a [location](locations.md).

## Browse and change

Open **Warehouse → Categories** and click a category to see its details. **Edit** there changes
its name, parent, colour and icon.

![Details of the category Resistors with its parameter rules](../../img/category.webp)

- **Abbreviation** — a short code used where there is little room, for example on labels.
- **Color** and **Icon** — a category without its own takes them from the one above it.

New categories are added by an administrator (in the administration at `/admin/`) or by an
[AI assistant over MCP](../settings/mcp.md).

## Parameter rules

A rule gives a parameter to every component in the category and in the categories under it. For
example *Tolerance = 1* on *Resistors* means that you do not have to type the tolerance for
each resistor. Rules taken from a category above are marked with its name.

## Related topics

- [Components](components.md)
- [Locations](locations.md)
