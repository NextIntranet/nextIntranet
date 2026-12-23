---
title: Reservations
description: Hold parts for a project, and move stock between warehouses.
---

# Reservations

A reservation says "these parts are mine". They stay where they are, but others no longer see them as available.
Use it when you know that you will need parts for a project, a workshop or a repair.

A reservation holds a quantity, not a particular bag, and only in one [warehouse](locations.md#warehouse).

![List of reservations](../../img/reservations.webp)

## Make a reservation

1. On the component page open **⋯ → Reserve**, or click **New reservation** in **Warehouse → Reservations**.
2. Enter the **quantity**.
3. Choose the **warehouse**. By default it is the one of your home location.
4. Set the **priority** (1 is the highest) and write what it is for.
5. Optionally choose when it **expires**. After that day the parts are available again, so nothing stays blocked by
   mistake.

Open a reservation in the list to change it, and delete it when you have taken the parts.

## What else holds stock

The *reserved* number on a component also includes:

- **productions** — a [BOM](../production/boms.md#reserving-a-bom) or an [assembly build](../production/assembly-guides.md#running-a-build)
  that was reserved. It holds what it still needs, so the number goes down as parts are used;
- **open transfers** — see below.

On the component page you can see who holds how much, with a link.

## Transfers

A transfer asks to move parts from one warehouse to another, for example from Brno to Prague.

![Open transfer from Brno to Prague](../../img/transfers.webp)

1. Create it from a short line of a [BOM](../production/boms.md#requesting-missing-parts) or from a [list](lists.md#bulk-actions). The
   parts are now held in the first warehouse and shown as incoming in the second.
2. Move the parts and change the location of the bags, see [Packets](packets.md#take-add-or-move-parts).
3. In **Warehouse → Transfers** click **Done**. **Cancel** releases the parts.

Marking a transfer as done does not move the bags by itself.

## Incoming stock

Availability also shows what is on its way: ordered purchases that are not in stock yet and open transfers. It is only information,
incoming parts do not count as available.

## Permissions

To open Reservations and Transfers you need access to the **warehouse-operations** area; to change them you also need **write** in the
**warehouse** area. See [Permissions](../settings/permissions.md).
