---
title: Getting started
description: Sign in, find your way around and do the first things in NextIntranet.
---

# Getting started

NextIntranet keeps track of what you have in the warehouse, what you buy, what you build from
it and what you sell. This page shows where things are. Installing the system is described
[at the end](#for-administrators-running-nextintranet).

## Sign in

Open the address of your intranet and sign in with the name and password you got from your
administrator. You can change the password later: click **Profile** at the bottom of the menu.

![Dashboard with the menu on the left and the overview of the warehouse](../img/dashboard.webp)

- **Menu on the left** — click an area to unfold its pages. You only see areas you
  [have access to](settings/permissions.md).
- **Search** above the menu, or the **/** key — finds anything, see [Search](search.md).
- **Scanner icon** at the top right — shows where a scanned barcode goes, see
  [Scanning barcodes](scanning.md).
- **Theme** at the bottom — light, dark, or the same as your computer.
- **Documentation** — this guide.

## Set your home location

In **Profile**, choose your **Home location**: the warehouse you usually work in. The
intranet then shows its stock first, and suggests it when you reserve parts or build something.

## The words you will meet

| Word | What it is |
|---|---|
| **Component** | A kind of thing: a resistor of one type, a screw, a finished product. It says nothing about how many you have. |
| **Packet** or **bag** | One physical bag, reel or box of a component, with its own label, place and count. |
| **Location** | A place where bags are: a building, room, shelf, drawer. |
| **Warehouse** | A location marked as a warehouse. Stock and reservations are counted for each one. |
| **BOM** | The list of parts needed to build a board. |

## What do you want to do?

| I want to | Go to |
|---|---|
| find out whether we have a part and where it is | [Search](search.md), [Components](warehouse/components.md) |
| take parts from a bag or add some | [Packets & stock operations](warehouse/packets.md) |
| note that something should be bought | [Lists](warehouse/lists.md) |
| order parts and put a delivery into stock | [Purchases](warehouse/purchases.md) |
| keep parts for my project | [Reservations](warehouse/reservations.md) |
| count the warehouse | [Inventory](warehouse/inventory.md) |
| build a series of boards | [BOMs](production/boms.md) |
| put a product together by a guide | [Assembly guides](production/assembly-guides.md) |
| write a quote or an invoice | [Orders & documents](sales/orders.md) |
| record income and expenses | [Accounting](accounting.md) |
| print labels | [Print queues](printing/print-queues.md) |

## For administrators: running NextIntranet

From the repository root:

```bash
docker compose up --build
```

Set the environment variables (Postgres, Redis, S3 storage, secrets) in `.env`. The intranet
then runs at `http://localhost:9000`.

Next steps: [users and permissions](settings/permissions.md), [scanners and
printers](settings/hardware.md), [service tokens](settings/service-tokens.md),
[KiCad](settings/kicad.md) and [AI assistants over MCP](settings/mcp.md).
