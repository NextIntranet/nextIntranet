---
title: BOMs (production templates)
description: Manage BOM lines, link components, check stock availability, and lock/finalize a production run.
---

# BOMs (production templates)

A BOM is the list of parts needed for a series of boards. NextIntranet compares it with the warehouse, so you can see what you have,
what is missing and where each part lies.

![BOM tab with lines, linked components and their stock](../../img/bom.webp)

## Status of a series

| Status | Meaning |
|---|---|
| **draft** | The list is being prepared. |
| **in progress** | Boards are being built. |
| **locked** | Nothing can be changed any more. |
| **finished** | Done and closed, with a summary of what was placed. |

A locked or finished series cannot be edited or scanned into. Only its name, description and planned date can still be changed by a production
administrator, see [Production overview](overview.md#editing-a-locked-series).

## Import a BOM

In the **BOM** tab import the netlist (XML) exported from KiCad: **Import file**, or its web address. The imported list is the **template**;
for building, make a **working** copy of it with **Create working series**. When the board changes, import the new netlist into the template and
make a new working series.

You can also add single lines by hand with **Add manual line**.

## Link lines to the warehouse

A line is one part with all its positions on the board, e.g. *R1, R2, R7 = 10k*. Before it can be compared with the stock, you have to say which
warehouse component it is. Lines without a component are marked **Unlinked**.

- Choose the component on the line and it is linked for all its positions.
- Choose it only for **some positions** and they are split into a line of their own.
- Choose a component that another line already has and the two lines are joined, with everything scanned so far.
- Removing the link keeps the progress of the line.

## Reserving a BOM

**Reserve BOM** holds the parts for this series, so that others do not count on them. It holds what still has to be placed: as you place
parts, the hold gets smaller, and when you change the number of boards, it follows.

- Choose the warehouse in the picker next to the button. By default it is the one of your home location.
- A reserved series has the **Reserved** badge. **Unreserve BOM** releases the parts, finishing the series does so too.
- Only a working series that is not closed can be reserved.

## Availability

What is available is counted in the warehouse of the BOM: stock there, minus what is held by others. The hold of this series is not subtracted.
Stock in other warehouses and parts on the way are shown, but not counted.

In the BOM table the **Warehouse** column leads with the number available for the line
(box icon) and the number still needed (target icon). Below are icons for the warehouse,
on hand, reserved in total, incoming and storage positions, then free stock in other
warehouses, open transfers and purchase requests. Hover an icon for its meaning. Colours:
green available, amber exact, orange covered by incoming stock or another warehouse, red
missing.

Next to each linked component, in both the BOM and the Production tab, a warehouse badge
shows how many pieces are on hand in the BOM's warehouse. Hover it to see where the component
is stored: a tree of locations across all warehouses with the bags in each. Click the badge to
keep the list open. A bag or a position in the list is a link to its page.

![Stock locations of a component: two bags on a shelf in Prague and one in Brno](../../img/stock-locations.webp)

The list icon beside it works the same way and shows every BOM that uses the component,
grouped by product, with its status, planned date and the quantity it still reserves. Use it
to see who else needs the part before you take the last bag.

![BOMs that use a component, grouped by product](../../img/used-in-boms.webp)

## Requesting missing parts

When a line is short in the BOM's warehouse, its Warehouse cell offers **Request N**: it files a
[purchase request](../warehouse/purchases.md#purchase-requests) for the missing quantity. You can
change the quantity and the target warehouse or position, which defaults to the BOM's
warehouse. **Request missing** in the toolbar does this for every short line at once.

- The quantity is the shortage in the BOM's warehouse minus what is already ordered for the line.
- Each line has one open request. Requesting again updates it ("Update request").
- The cell shows what is requested (and where it goes) and what is already ordered.
- When another warehouse has free stock, **Transfer N** creates a [transfer](../warehouse/reservations.md#transfers)
  from the warehouse with the most free stock. It holds the parts there and shows them as
  incoming here. Transferring again updates the open transfer.
- Ordered requests and open transfers are subtracted from what still needs requesting.

## Sourcing and placing

Building has two steps and each is recorded by scanning the label of the bag:

- **Sourced** — you took the parts out of the shelf and they are ready.
- **Placed** — the parts are on the board. **Only now are they taken from the stock.**

A mistake is fixed by **Undo last scan**, or by removing a single scan on the line. Placed parts are then returned to the bag.

![Production tab with the progress of each line](../../img/production-lines.webp)

### Production tab

- **Scanner** — while the tab is open it takes all scans, see
  [Scanning barcodes](../scanning.md) for looking at a bag without leaving production.
- **Scanner mode** — **Find** only locates the line, **Source** books parts as sourced,
  **Place** books them as placed.
- **Source: Packets / Count** — in Source mode, choose how a scanned bag is booked:
  - **Packets** — you carry whole bags to a work bin. Each scanned bag is booked as
    sourced right away (its content, at most what the line still needs), with no
    quantity popup.
  - **Count** — you take an exact number of pieces out; a popup asks for the quantity.
- **Count the bag after placing** — the Place popup has a collapsible section at the
  bottom where you can enter how many pieces are left in the bag once you have placed.
  The bag is set to that count. If it differs from what NextIntranet expected, the
  difference (fewer or more pieces) is booked on the bag as a **stock adjustment**.
  Leave it empty to skip the count. The expected number is shown for the scanned bag;
  if you pick another bag with **Use**, the count applies to that bag. Undoing the
  placement returns the placed parts but keeps the correction.
- **Finished lines** — the **Sourced/Placed** filter (*In place*, *At end*, *Hidden*)
  follows the scanner mode: in Source mode a line is finished once it is fully sourced,
  in Find and Place mode once it is fully placed.
- **Scan feedback** — every scan plays a short tone (good or bad; mute with the speaker
  button) and shows a banner that disappears after a few seconds. In Source mode a
  wrong part, an already sourced bag or a fully sourced line is only reported — you can
  scan the next bag straight away, even while a quantity popup is open. Serial scanners
  can also get a reply to sound their own tone, see
  [Hardware](../settings/hardware.md#scan-replies).
- **Tick boxes** — each row has a checkbox for your own notes. Ticks are stored only in
  this browser and are never sent to the server.

## Lock and finalize

The **Finalize & Lock** tab shows what was needed, placed and taken from the stock. Lines that are not complete are highlighted.

![Finalize tab with incomplete lines highlighted](../../img/finalize.webp)

- **Lock** stops all changes and scanning, also returning placed parts to stock. It cannot be unlocked in the app, so lock only when
  you are sure.
- **Finalize** closes the series. What was not placed stays in the warehouse.
- **Finished product into the warehouse** books the finished boards as stock, see
  [Assembly guides](assembly-guides.md#pcb-series-end-in-the-warehouse-too).

## For the next series

**Duplicate** a series to build the same board again. An assistant can prepare BOMs over [MCP](../settings/mcp.md); the API is described
[for developers](../../developer/api.md#production).

## Related topics

- [Live iBOM viewer](ibom.md) — an interactive board view with live stock overlay
- [Reservations](../warehouse/reservations.md) — manual reservations and how stock holds are counted
- [Packet pricing](../warehouse/pricing.md) — how placed-scan stock deductions are valued
