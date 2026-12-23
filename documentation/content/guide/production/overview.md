---
title: Production overview
description: The Overview tab of a BOM series — statistics, material cost, source files, photos, notes and PDF exports.
---

# Production overview

**Productions → PCB assembly** holds the boards you make. A product, for example *Sensor board*, has one or more **series**: one batch
with its own list of parts (BOM), number of boards and date.

![Products in folders and the series of the selected product](../../img/production.webp)

## A series from start to finish

1. **Import the BOM** from KiCad or duplicate an earlier series, and link its lines to warehouse components. See [BOMs](boms.md).
2. **Check the stock** and [request](boms.md#requesting-missing-parts) what is missing.
3. **Reserve** the parts, so that nobody takes them.
4. **Source and place** them with a scanner in the Production tab.
5. **Finalize** the series and book the finished boards into the warehouse.

Each step has its tab: **Overview**, **BOM**, **Production** and **Finalize & Lock**.

![Overview tab with statistics, progress and notes](../../img/series-overview.webp)

## Statistics

| Card | Meaning |
|---|---|
| Component types | How many different components are needed. Parts that are not fitted (DNP) are left out. |
| Parts per board | Pieces on one board, and below it the total for the series. |
| Material / board, Material total | Estimated cost. The price is taken from the bags in stock, then from the internal price, then from the last purchase. |
| Consumed from stock | Value of parts already booked out by placement scans. Returned placements are not counted. |
| Footprints | Distinct footprints and the top/bottom/both split. |

Below the cards you can see sourcing and placement progress, the availability status of
each line in the BOM's warehouse, and a warning that lists lines without a known price.
The material cost is underestimated while that warning is shown.

## Source files

These are the files the series was built from: the imported KiCad netlist (XML), its
source URL and SHA-256, and the interactive BOM (iBOM). Click a file to download or open it.

## Photos & files

Upload production photos, test reports or any other files with **Upload photos / files**,
or drop them on the card. Images appear as thumbnails and open in a viewer, where the
arrow keys switch between photos. You can add a caption to any file. Only the uploader
or a superuser can delete a file.

## Notes

Notes keep what the next person should know, for example where the stencil is. They can be formatted with Markdown.

- Type `@` to mention a user and `#` to mention a component. Pick from the list with
  the arrow keys and Enter.
- Other objects can be referenced with the shorthand `[[packet:<id>]]`. The same works
  for `location`, `production`, `template` and `purchase`.
- Use the paperclip to attach files to a note.
- Only the author can edit a note. The author or a superuser can delete it.
- Press **Ctrl+Enter** to submit.

## PDF exports

Each tab can export a PDF report:

| Tab | Export | Content |
|---|---|---|
| Overview | Export PDF | Header, statistics, source files, attachments, description and notes |
| BOM | BOM PDF | All lines, including DNP and excluded lines (shown greyed out) |
| BOM / Production | Sourcing list PDF | Every line with its warehouse locations and a suggested pick quantity, plus a pick route grouped by location |
| Production | Progress PDF | Needed, sourced, placed and remaining quantity per line |
| Finalize & Lock | Finalization PDF | Needed, placed and deducted quantity per line, with incomplete lines highlighted |

The sourcing list takes from your home warehouse first (marked ★), then from the fullest
packets.

## Editing a locked series

When a series is locked or finished, the **BOM detail** panel shows a warning. Production
administrators ([`production` area](../settings/permissions.md) at level `admin`, or superusers) can still change the
name, description and planned date. They must confirm the change, and it is logged as a note.
Everyone else sees the fields read-only.
