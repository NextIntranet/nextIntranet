---
title: BOMs (production templates)
description: Manage BOM lines, link components, check stock availability, and lock/finalize a production run.
---

# BOMs (production templates)

**Production** (`/production`) is a manufacturing project — a product with a name,
description, and an optional link back to a warehouse component. Under a production
sit one or more **Templates**, called "BOMs" everywhere in the UI: versioned parts
lists that describe what a production run of boards actually needs.

## BOM lifecycle

A BOM (`Template`) moves through:

| Status | Meaning |
|---|---|
| `draft` | Being built or imported; freely editable. |
| `in_progress` | Actively used to source and place parts. |
| `locked` | Frozen — no more line edits, but reversible. |
| `finished` | Finalized; a summary of what was and wasn't fully placed has been captured. |

`locked` and `finished` are both **closed**: every edit, scan, split/merge, or
finalize action is rejected once a BOM is closed. The one exception is the series
header: users with the `production` area at level `admin` (and superusers) can still
change its **name**, **description** and **planned date**. Each such edit is recorded as
a note on the series. See [Production overview](overview.md).

## BOM lines

Each BOM line (`TemplateComponent`) groups one or more physical designators (e.g.
`R1`, `R2`, `R3`) that share the same part — `refs` lists the designators, and
`qty_per_board` is how many of them exist on one board. A line can be:

- **linked** to a warehouse component, or
- **unlinked** — common right after importing a netlist, before someone has matched
  the imported `value` + `footprint` to a catalog component.

### Linking, splitting, and merging

- Assigning a component to **all** refs of a line links the whole line.
- Assigning a component to a **subset** of refs splits them off into a new line,
  leaving the rest on the original line.
- Assigning a component that's already linked to another line in the same BOM
  **merges** the refs (and their scan history) into that existing line instead of
  creating a duplicate.
- Unlinking a line clears its component, so a reserved BOM stops holding that
  component for the line. Its sourced/placed progress is not reset.

## Reserving a BOM

A BOM can be planned without holding any stock. **Reserve BOM** makes it hold, in its
warehouse, what each line still needs:

`remaining = needed_total − placed_total` (zero for `dnp` lines).

Nothing is copied when you reserve. The held quantity is recalculated from the BOM every
time, so it follows changes to `qty_planned`, added or unlinked lines, and placed parts.
A finished BOM holds nothing. **Unreserve BOM** releases the hold.

- The BOM's warehouse (`stock_warehouse`) is chosen in the picker next to the button.
  When it is not set, your home location's warehouse is used, or the only warehouse
  if there is just one. Changing it moves the hold to the new warehouse.
- Reserved BOMs carry a **Reserved** badge in the product's BOM list.
- Only working series can be reserved; closed BOMs cannot be reserved.

## Availability

Each line's availability is computed for the BOM's warehouse:

- `needed_total` — `qty_per_board × qty_planned` (or a manual `qty_override_total`
  when set). `remaining` is what is still to be placed.
- `here` — in the BOM's warehouse: `on_hand` (stocked packets), `reserved_by_others`
  (manual reservations, other BOMs, and other lines of this BOM) and `free`.
  The line's own hold is not counted against it.
- `in_stock` — what the line can use there (`free`, never below zero).
- `elsewhere` — other warehouses with free stock. This is shown for information
  only and never counted.
- `incoming` (in `here`) — ordered purchases and open transfers on their way to the warehouse.
- `status` — `ok` when the warehouse covers `remaining`, `incoming` when stock on its way
  covers the rest, `elsewhere` when other warehouses could cover the shortage, `missing`
  when nothing can, `unlinked` for lines without a component.
- `shortage` — true when `remaining` exceeds `in_stock`.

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

The same computation can include `total_in_home`, stock scoped to the signed-in
user's home location subtree, useful for "do I personally have enough on my bench"
checks.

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

Scanning a barcode against a BOM line records a `TemplateComponentScan`, in one of
two modes:

- **sourced** — the parts have been pulled and are ready to place.
- **placed** — the parts have actually been soldered/assembled. Placing deducts
  stock immediately via a linked stock operation — stock is not deducted at lock or
  finalize time.

Scans can be undone (`undo-last-scan`) or removed individually.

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

- **Lock** freezes the BOM (`status = locked`) without touching stock — use it to
  stop further edits while still deciding whether to proceed.
- **Finalize** (`status = finished`) computes a final per-line summary
  (`needed_total`, `placed_total`, `deducted_total`) and returns the list of lines
  that were never fully placed, so you can see at a glance what's still outstanding
  before closing out the run.

## Duplicating and re-importing

- **Duplicate** copies a BOM (useful for starting a new revision without losing the
  original).
- BOMs can be **imported** from an uploaded netlist/XML file or from a URL, and later
  **re-imported** to refresh from the original source — this is where the
  `series_kind` distinction between a `template` (the imported reference copy) and a
  `working` copy (the one actually used for production) comes in.

## API

Endpoints live under `/api/v1/production/` (`folders`, `productions`, `templates`,
`template-components`, `realizations`, `realization-components`), with actions such
as `templates/<id>/lock/`, `templates/<id>/finalize/`, `templates/<id>/availability/`,
`templates/<id>/scan/`, and `template-components/<id>/split/` /
`.../merge/` / `.../set-component/`.

The same read/write surface is available over MCP: `list_productions`,
`get_production`, `list_boms`, `get_bom`, `get_bom_availability` (read),
`update_bom`, `set_bom_line_component`, `unlink_bom_line_component`, `lock_bom`,
`finalize_bom` (write) — see [MCP integration](../settings/mcp.md).

Over MCP, a netlist and an iBOM are attached from an HTTPS link that the server downloads
itself:

- `import_bom_netlist_from_url` follows the same rules as **Import** in the app: it imports
  into a template or empty series, creates a working copy, and makes no change when the file
  is the same as the last import.
- `set_bom_ibom_from_url` stores the iBOM page the same way as an upload.

## Related topics

- [Live iBOM viewer](ibom.md) — an interactive board view with live stock overlay
- [Reservations](../warehouse/reservations.md) — manual reservations and how stock holds are counted
- [Packet pricing](../warehouse/pricing.md) — how placed-scan stock deductions are valued
