---
title: Label printer
description: Set up a roll label printer (one label at a time) and print labels to it directly.
---

# Label printer

A **label printer** (Brother QL, Zebra, Dymo, …) prints from a roll, one label at a
time. NextIntranet prints to it with the **single** label format: one label per PDF
page, the page exactly the size of the label.

## How it works

1. You click **Print directly** (printer icon) on a packet, location or component,
   or **Print** on a print queue.
2. The server renders a PDF in the `single` format with the chosen
   [label template](label-templates.md). Each page takes the size of its template's
   canvas (`canvas.width_mm` × `canvas.height_mm`), so a 62 × 29 mm template gives a
   62 × 29 mm page. Portrait labels stay portrait.
3. The browser hands the PDF to **NextIntranet Station** (a small program on the
   computer with the printer, e.g. a Raspberry Pi), which sends it to the printer
   through CUPS.

## Setup

### 1. The printer and NextIntranet Station

Add the printer to CUPS and install NextIntranet Station on the computer that serves
it, and run it as a service — step by step in
[Installing NextIntranet Station](../settings/station-install.md), including a
worked example for the **TSC TE310** (installed as a Zebra-compatible printer).

### 2. The station in the browser

At **Settings → Hardware → Stations**, add the station: base URL (e.g.
`http://192.168.1.50:9101`), the token, and capability `print` (or leave capabilities
empty). Do this in every browser that prints.

Print defaults are set once, in the `[print]` section of the station's
[configuration file](../settings/station-install.md#4-write-the-configuration-file):

```toml
[print]
default_printer = "Brother_QL-820NWB"
options = { media = "Custom.62x29mm", fit-to-page = "true" }
```

- `default_printer` — the CUPS printer picked first.
- `options` — CUPS job options passed with every job (media, fit to page, …).
- `format = "raw"` — only for printers fed raw data (e.g. ZPL); leave it out for PDF.

### 3. The label template

At **Settings → Label templates**, make (or edit) a template for each label type:

- Set the canvas to the **physical size of your label** in millimetres.
- Tick the `single` format in **Supported formats**.
- Mark it **default** to have it used without choosing.

## Printing

- **One label:** on a packet, location or component, the printer button prints
  straight away. The arrow next to it chooses the printer and the template. Direct
  printing does not use a print queue and keeps no record of what was printed.
- **Several labels:** add them to a print queue (**+** button), open
  **Print → Queue** and print the queue to the station's printer. Only labels not printed
  yet are sent; afterwards they are marked **Printed**, so the queue doubles as a
  record of printed labels.

A queue can hold labels of different types; each gets the size of its own default
template.

## Troubleshooting

- **Label shrunk, stretched or cut off** — the template canvas does not match the
  label, or the CUPS media size does not match. Check both.
- **No printers in the list** — the station is offline, `pycups` is missing, or the
  printer is not in CUPS.
- **"Print render timed out"** — the background worker is not running.
