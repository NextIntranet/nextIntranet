# Serial numbers and per-unit tracking — plan

Status: **planned, not implemented.** A large change across warehouse, production and sales;
kept out of the assembly-guides branch on purpose.

## Today

- `Packet.serial_number` (S001, S002, …) numbers **packets** (batches) of one item, not pieces.
- `Packet.is_trackable` exists (API, MCP) but nothing acts on it.
- Number series exist only in sales (`nextintranet_invoicing.NumberSeries`), bound to orders and
  documents; its format engine (`{year}`, `{yy}`, `{mm}`, `{seq:04d}`, reset when the rest of the
  number changes) is worth sharing.
- Production outputs (`ProductionOutput`) book a whole build as one packet.

## Goals

- Track individual pieces of selected items: our products **and** purchased items
  (equipment, devices).
- Purchased pieces keep the manufacturer's serial; pieces without one get ours.
- Know for every piece where it is, what it went into (genealogy) and whom it was sold to.
- Per-piece notes, attachments and measured values.

## Why not one packet per piece

A packet is a quantity bucket with FIFO pricing and stock operations. One per piece would mean
hundreds of single-unit packets, no place for a manufacturer serial, and no way to say "piece A is
inside piece B" or "sold to customer C". Pieces become their own records **inside** ordinary
packets instead; locations, prices, reservations and labels keep working unchanged.

## Serial number series

- `SerialSeries`: name, unique **prefix**, format template, yearly reset or continuous, optional
  check digit, counter rows allocated under `select_for_update` (no duplicates under concurrency).
- Default format `{prefix}-{yy}-{seq:05d}`, e.g. `SB-26-00042`; with a check digit
  `SB-26-00042-7`.
- Rules: our serials are unique system-wide (so a scan alone identifies the piece), never reused
  (gaps are fine), uppercase letters, digits and dashes only; avoid O and I in prefixes; no
  changing meaning (revision, variant, customer) encoded in the number — that lives on the piece.
- Assignment: a series is referenced by components — several components may share one series, or
  a component has its own. A category may set a default series, overridden per component.
- Pre-allocation: "reserve N numbers" and send their labels (QR + human-readable) to the print
  queue, so pieces can be labelled before they are built.
- Format engine moved from `nextintranet_invoicing` to a shared module; sales keeps its own model.

## Component settings

- `track_units` (on/off): taking stock out of such an item requires naming the piece(s).
- `serial_series` (optional; falls back to the category default).
- Series option "always assign ours": also give our serial to pieces that have a manufacturer one
  (uniform labels for equipment).

## Data model

- `Unit`: component, `serial` (ours, may be empty), `manufacturer_serial` (may be empty, unique per
  component), origin (purchase / production / manual), current packet, status (in stock, consumed,
  sold, in repair/RMA, scrapped), `parent` unit (genealogy), notes target, attachments.
- `UnitEvent` ledger: received, moved, consumed into …, built from …, sold on …, returned,
  scrapped — each with a link to the purchase, build, BOM series or sales order, and the user.
- `UnitMeasurement`: name, unit, value (number / yes-no / text), limits, pass/fail, step and build
  it came from.
- Packet with `is_trackable`: its count equals the pieces currently in it.
- Scanner lookup resolves either serial.

## Phases

1. **Base** — series and settings, `Unit` + events, receiving purchases with serials (scan or paste
   a list, count must match), our serials for pieces without one, pre-printed labels, scan a piece,
   piece detail page with history and notes.
2. **Production** — a build step that takes a tracked part asks which piece (scan); finished
   products get serials from their series (assigned at build start or on demand) and their
   consumed pieces as children; per-piece measurements from `{{measure:name unit=V min=4.9
   max=5.1}}` tokens in the guide (types number / yes-no / text, *Insert measurement* in the
   editor); PCB series boards likewise.
3. **Sales and service** — pick serials on order items, "where did serial X go", returns and RMA,
   recall by batch of a consumed part.

## Open questions

- Assign product serials at build start (label while building) or at finish? Proposal: start.
- Should measurements out of limits block finishing a piece, or only flag it?
- Which existing items should be switched to `track_units`, and how to import serials of pieces
  already in stock?
