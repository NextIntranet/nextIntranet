---
title: Lists
description: Shopping lists, working parts lists, pick lists and the shared Requests list.
---

# Lists

A list holds components (or free-text items) with a quantity and a note: a shopping list for a
project, a working parts list, a pick list for moving parts between warehouses. Open it under
**Warehouse → Lists**. The shared list **Requests** replaces the former request page: every
purchase request lands there unless it names another list, including requests from production BOMs.

![A shared list with parts to buy, their stock, notes and states](../../img/list.webp)

**Example:** you prepare the January series. Create the list `Sensor/Parts for January`, add what is missing, let a colleague approve it,
and turn the selected items into an order.

## Folders and sharing

The name of a list is a path. `SpaceDOS/Purchase Rev B` shows as the list *Purchase Rev B* in the
folder *SpaceDOS*; the folders are built from the names, so there is nothing to create first.
Double-click a folder to rename it, which renames every list under it that you may change.

A list is **private** (only you see it) or **shared with everyone**. Only its owner or a warehouse
admin changes its settings; items of a shared list can be edited by anyone with warehouse access.
Old lists can be **archived**: they are hidden and read-only, and can be brought back.

Each user has one **default list**, created as a private *My list* on first use. The button with
the clipboard icon next to the print buttons on a component page adds the component to it; the
arrow beside it picks any other list.

## Items, states and the checkbox

Every item has a **checkbox** (done, have it) that is saved. Quantity and note are edited in place:
click into them and type; a long note wraps (Enter saves, Shift+Enter starts a new line). A list can also define its own
**states** in its settings, e.g. *Requested / Approved / Rejected* for purchases or
*Prepared / Picked / Stocked* for a transfer; a list without states has only the checkbox. When an
item moves to another list it gets that list's first (default) state.

The green badge next to a component shows how many pieces are in stock in your default warehouse
(set in your user settings; the total stock when none is set). Click it to see the **stock
locations**: the location tree with the quantity and number of bags on every level, and under each
position its bags, one row per bag with its S-number (S001, S002…) and quantity. Three bags in one
position are three rows; a bag row opens the bag.

The clock icon opens the item detail: the target location (where the parts should end up), where the
item came from (e.g. a BOM), and its history: added, moved, state changes, checked, put into a
purchase, transfer requested.

## Purchase demand

Only lists marked **Counts as purchase demand** add to the *requested* quantity of a component, the
dashboard and the purchase page. Requests and lists made from the former request folders have it on;
a new list does not, so a working list does not look like a wish to buy. Turn it on in the list settings.

## Bulk actions

Select items with the checkboxes on the left:

- **Move to list** — to another list.
- **Create purchase** — into a new draft purchase for a supplier, or into an open draft. Items of one
  component become one purchase line with the supplier's symbol; free-text items become non-stock
  lines. The items stay on the list; their item detail links the purchase and shows its state
  (*In purchase*, *Ordered*, *Purchased*).
- **Transfer** — one transfer request per component from a warehouse to a warehouse or position.
- **Remove** — delete the items.

Purchases and transfers need write access to warehouse operations.

## Scanning

The scan switch at the top of a list decides what a barcode scan does there: **Scan adds** adds the
scanned component (or the component of a scanned packet) with quantity 1, **Scan checks** ticks the
first unticked item of that component. It works with the scanners and the camera set up for the
whole intranet.

## Over MCP

An MCP token belongs to the user who generated it. Through it an AI assistant sees the shared lists
and that user's private lists, never other people's private lists: `list_item_lists` lists them,
`list_purchase_requests` with `list_id` reads one, and `create_purchase_request` with `list_id`
adds to one (`default` is your default list). A token without a user sees shared lists only.

## Related topics

- [Purchases](purchases.md)
- [BOMs: requesting missing parts](../production/boms.md#requesting-missing-parts)
