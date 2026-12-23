---
title: Locations
description: Describe your buildings, rooms, shelves and drawers so that everything has its place.
---

# Locations

Locations describe where things are: a building, a room in it, a shelf, a drawer. They form a
tree, so a place is written as a path: *Prague / Lab / Shelf A / A1*.

Open **Warehouse → Locations**.

![Tree of locations with warehouses and storage places marked by icons](../../img/locations.webp)

- **Tree view** shows everything at once, **Level view** one level at a time.
- Click a location to see its details, change it or print its label.

## Add a location

Click **Create location** and fill in:

- **Name** — only its own name, e.g. `A1`. The path is put together by itself.
- **Parent** — the place it belongs to. Type to search in the tree.
- **Can store items** — see below.
- **Warehouse** — see below.
- **Map (SVG)** — optionally a drawing of the place.

## Can store items

Tick this for places where bags really lie, such as a drawer or a shelf position. Leave it off
for buildings, rooms and cabinets. A bag cannot be put into a place without the tick, so nothing
ends up just "somewhere in the lab".

## Warehouse

Tick this for a place whose stock should be counted on its own, usually a building or a site.

- Everything under it belongs to it.
- [Reservations](reservations.md) and [production](../production/boms.md) take parts only from their own
  warehouse. Stock in another one is shown, but does not count as available.
- A warehouse can be inside another one; its places then belong to the inner one.

To move parts between warehouses, use a [transfer](reservations.md#transfers).

## Labels on shelves

Print a label for each storage place (**Print label** in its details) and stick it on the shelf.
You can then scan it in the [put-away check](put-away.md) and during [inventory](inventory.md).

## Related topics

- [Packets & stock operations](packets.md)
- [Put-away check](put-away.md)
