---
title: Suppliers
description: Where you buy components and under what order codes.
---

# Suppliers

A supplier is a shop or company you buy from. When a component has its supplier and order code, you can open its
page in the shop with one click and order it without looking the code up again.

Open **Warehouse → Suppliers** and click a supplier to see or edit it. New suppliers are added by an administrator (in the
administration at `/admin/`) or by an [AI assistant over MCP](../settings/mcp.md).

## Order codes of a component

On the [component](components.md) page click **Assign supplier**, choose the supplier and enter or
scan its order code (**Symbol**). A component can have more suppliers.

![Suppliers of a component with order codes and links to the shops](../../img/component-suppliers.webp)

The link to the shop is made from the **link template** of the supplier, where `{symbol}` stands for the order
code. If it does not work for one component, enter its own link.

## Data from the supplier

A supplier can be connected to its online catalog. On the detail of the relation you then find **Sync data**, which
loads the current price, stock and description, and **Apply mapping**, which copies them to the component.
The connection is set up by an administrator, see [Supplier API mapping](../../developer/supplier-api-mapping.md).

## Related topics

- [Purchases](purchases.md)
- [Components](components.md#add-a-component) — new component from the supplier's catalog
