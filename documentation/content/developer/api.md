---
title: API reference
description: Endpoints, fields and formats behind the features of the user guide.
---

# API reference

Technical details of what the [user guide](../guide/getting-started.md) describes from the user's side.
Assistants use the same functions over [MCP](../guide/settings/mcp.md).

## Search

Endpoint: `GET /api/v1/search/` (also accepts `POST` with the same parameters).

### Search query parameters

- `q`: required search string or scanned code.
- `context`: optional context hint (`store`, `purchases`, `production`).
- `source`: optional filter (`components`, `locations`, `packets`, `purchases`, `productions`).
- `limit`: optional max results (1-25).

### Searched fields per source

All matches are case-insensitive substring matches (`icontains`), unless noted otherwise.

| Source | Fields |
| --- | --- |
| `components` | name, description, UUID, supplier part number, supplier name |
| `locations` | name, location path, description, UUID |
| `packets` | component name, location name, description, UUID |
| `purchases` | UUID, note, supplier name |
| `productions` | name, description, folder name, UUID |

Each source returns at most a few results (default limit 6), so the global
search is broad but shallow — it is meant for jumping to an object, not for
browsing.

External identifiers are compared whole, case-insensitive, whatever `source` is given.

### Source filters

You can add a filter in the query string using the syntax:

- `source:store <value>`
- `source:packets <value>`
- `source:purchases <value>`
- `source:orders <value>`
- `source:productions <value>`

Aliases supported: `store`, `warehouse`, `component(s)`, `location(s)`, `packet(s)`, `purchase(s)`, `order(s)`, `production(s)`, `all`.

### Barcode payloads

If the scanned value includes a query string, the handler will resolve supported keys:

- `component=<uuid>`
- `packet=<uuid>`
- `location=<uuid>`
- `purchase=<uuid>` (alias: `order`)

### Search defaults

- No context: search across all sources.
- `context=store`: search components only.
- `context=purchases`: search orders only.
- `context=production`: search productions only.

The catalog search is `GET /api/v1/store/components/?search=`; it matches name, description and UUID.

## Categories

| Method & path | Purpose |
|---|---|
| `GET/POST /api/warehouse/category/` | List / create categories |
| `GET/PUT/PATCH/DELETE /api/warehouse/category/<id>/` | Single category |
| `GET /api/warehouse/category/tree/` | Full tree, all roots |
| `GET /api/warehouse/category/<id>/tree/` | Subtree rooted at one category |
| `GET /api/warehouse/category/rules-summary/` | `{category_id: [{name, template}, ...]}` for every category |
| `GET/POST /api/warehouse/category/<id>/rules/` | Parameter rules defined directly on a category |
| `GET /api/warehouse/category/<id>/rules/effective/` | Resolved rules, including inherited ones |

A category without its own `color` / `icon` reports the inherited one in `effective_color` / `effective_icon`.

## Locations

The model is called `Warehouse`; the UI and API paths say *location*.

| Method & path | Purpose |
|---|---|
| `GET/POST /api/warehouse/location/` | List / create locations |
| `GET/PUT/PATCH/DELETE /api/warehouse/location/<id>/` | Single location |
| `GET /api/warehouse/location/tree/` | Full tree, all roots (cached) |
| `GET /api/warehouse/location/<id>/tree/` | Subtree rooted at one location |
| `GET /api/warehouse/locations/` | Flat paginated list |
| `GET /api/warehouse/locations/tree/` | Top-level tree, roots only |

## Packets and stock operations

- `count` is kept in sync by stock operations; `is_active` is derived from `state` (true for `stocked` and `in_transit`) and kept only
  for older integrations.
- A `StockOperation` has `quantity` (relative, or absolute when `relative_quantity` is false; withdrawals are negative), optional `unit_price` and `metadata`.

| Type | Meaning |
|---|---|
| `add` | Manual stock increase |
| `remove` | Manual stock decrease |
| `adjust` | Correction not tied to a physical count |
| `trans_in` / `trans_out` | Transfer between locations (in/out side) |
| `buy` | Received from a purchase, carries `unit_price` |
| `sell` | Sold out of stock |
| `service` | Withdrawn for internal service/repair use |
| `inventory` | Recorded during a [stocktaking campaign](../guide/warehouse/inventory.md) |

### Packet price calculation

`Packet.calculate()` runs whenever a stock operation is saved and sets `itemValue` and `totalValue`.

The algorithm runs in three steps:

#### 1. FIFO from priced inflow operations

Operations of type `add`, `trans_in`, and `buy` with `unit_price > 0` form price layers ordered chronologically. Outflow operations (`remove`, `trans_out`, `service`, `sell`) consume the oldest layers first (FIFO).

The remaining layers after consuming all outflows give a **FIFO value** and a **FIFO count**.

#### 2. Average price for unaccounted units

If `packet.count > FIFO count` (i.e. some units have no matching priced inflow), the gap is filled using the **average purchase price** across all priced inflow operations:

```
unaccounted = packet.count − FIFO count
average_price = Σ(quantity × unit_price) / Σ(quantity)   [over priced inflows]
total_value = FIFO value + unaccounted × average_price
```

#### 3. Internal price fallback

If there are **no priced inflow operations at all** (step 2 denominator is zero), the gap is filled using `component.internal_price`:

```
total_value = FIFO value + unaccounted × component.internal_price
```

If `internal_price` is also not set, the unaccounted units are valued at 0 and `itemValue` will be 0.

## Inventory

Counting posts an `inventory` operation with the campaign as its reference. `metadata` holds `counted_quantity`, `recorded_quantity` and
`counted_price`, the packet's `itemValue` at that moment. Operations without `counted_price` are valued by the current `itemValue`.

`GET /api/v1/store/stocktaking/<id>/report/` renders the PDF. Parameters: `show_all`, `show_packets`, `hide_zero_value`,
`show_uninventoried`, `show_warnings`, `show_links`.

## Reservations

`POST /api/v1/store/reservations/` takes `component`, `quantity`, `warehouse`, `priority` (1–5), `expiration_date`, `description` and
`sources`, a JSON list saying why the reservation exists. Reservations without a warehouse, made before warehouses existed, hold stock in
every warehouse until one is assigned.

## Mouser order API

The cart uses another key than the part search. Put it into the supplier's `api_config`:

```json
{"order_api": {"provider": "mouser", "api_key": "...", "country_code": "CZ", "currency_code": "EUR"}}
```

`currency_code` is optional; the currency of the purchase is used otherwise.

## Production

Endpoints live under `/api/v1/production/` (`folders`, `productions`, `templates`,
`template-components`, `realizations`, `realization-components`), with actions such
as `templates/<id>/lock/`, `templates/<id>/finalize/`, `templates/<id>/availability/`,
`templates/<id>/scan/`, and `template-components/<id>/split/` /
`.../merge/` / `.../set-component/`.

The same read/write surface is available over MCP: `list_productions`,
`get_production`, `list_boms`, `get_bom`, `get_bom_availability` (read),
`update_bom`, `set_bom_line_component`, `unlink_bom_line_component`, `lock_bom`,
`finalize_bom` (write) — see [MCP integration](../guide/settings/mcp.md).

Over MCP, a netlist and an iBOM are attached from an HTTPS link that the server downloads
itself:

- `import_bom_netlist_from_url` follows the same rules as **Import** in the app: it imports
  into a template or empty series, creates a working copy, and makes no change when the file
  is the same as the last import.
- `set_bom_ibom_from_url` stores the iBOM page the same way as an upload.

Availability of a line (`templates/<id>/availability/`):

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

`total_in_home` is stock in the signed-in user's home location and below it.

## Print rendering

`POST /api/v1/print/render/` creates a `PrintRenderJob` for a queue, a specific
set of items, or `targets` (`[{"type": "packet", "id": "…"}]`, signed-in users only;
direct printing uses this and touches no queue) and dispatches it asynchronously via the background worker
(django-q) — the request returns immediately with a `queued` job, so it's safe to
call for large batches. The worker renders every item to a single PDF (via
`fpdf2`) and attaches the result as a downloadable file once the job reaches
`ready` (or `failed`, with an error message, if something went wrong). Rendered
files expire automatically after a configured TTL.

Both signed-in users and [service tokens](../guide/settings/service-tokens.md) can call
the render endpoint — a service token needs the `print:render` scope and can only
render from queues listed in its `allowed_print_lists`.

Formats: `single`, `a4_2x7`, `a4_3x7`, `a4_4x10`.

## Label template definition

```json
{
  "version": 1,
  "canvas": { "width_mm": 66.04, "height_mm": 38.1 },
  "elements": [
    { "id": "title", "type": "text", "x": 2, "y": 2, "w": 62, "h": 6,
      "content": "New label", "font_size": 12, "bold": true }
  ]
}
```

- `canvas` — physical label size in millimeters.
- `elements` — an ordered list of `text`, `barcode`, `logo`, `line`, or `rect`
  elements, each positioned in millimeters (`x`, `y`, `w`, `h`) from the top-left
  corner.
