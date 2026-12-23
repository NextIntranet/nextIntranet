---
title: Scanning barcodes
description: Use a barcode scanner in NextIntranet — see where a scan goes, scan into text fields, switch scanner modes and work in several tabs.
---

# Scanning barcodes

With a barcode scanner you do not have to search or type: scan the label on a bag and its
page opens, scan a part during production and it is booked, scan a tracking number and it is
written into the form.

The scanner has to be connected first. Someone does it once at each workplace, see
[Hardware](settings/hardware.md). You can also scan with the camera of a phone, or type
a code into [Search](search.md).

## What happens after a scan

It depends on where you are:

| Where you are | What a scan does |
|---|---|
| Most pages | Opens the scanned component, bag or location. |
| A page that works with the scanner | The page uses the scan, see [below](#pages-that-use-the-scanner). |
| A text field with a scanner icon | The code is written into the field. |

You do not have to guess: the scanner icon at the top right of every page always says where
the next scan goes.

## The scanner icon in the top bar

Click the icon to open the scanner menu.

![Scanner menu with a station, its scanner and printers, a USB scanner, and the Mode and Tab switches](../img/scanner-menu.webp)

In the bar itself you see:

- **a dot on the icon** — green when a scanner is connected and ready, grey when not;
- **where the next scan goes** — *Lookup* means the scanned item opens, otherwise it is the
  name of the page or field that takes the scan;
- **a printer** — when a label printer is available.

The menu lists the connected devices, shows the last scanned code and lets you change what
scans do. If your scanner is plugged into this computer and is not connected, click **Connect**
next to it.

## Scanning into a text field

Fields with a small scanner icon can be filled by scanning. Click into the field and scan. While
the icon in the field is lit, every scan is written there and does nothing else.

![Part number field with a lit scanner icon and a scanned code](../img/scan-field.webp)

To stop, click elsewhere or on the icon. A new scan replaces the text in the field. Only in the
note of a delivery line is it added after a comma, so you can scan several serial numbers in a row.

You will find such fields for:

- the supplier's symbol (order code) on a component, on purchase items and when creating a
  component from a supplier;
- external identifiers of components and bags;
- tracking numbers of parcels and line notes on delivery notes.

The code is written exactly as the scanner reads it. The 2D code on a distributor's bag often
holds more data than the order code, and all of it is written.

## Pages that use the scanner

These pages take the scans while you have them open, and their name is shown next to the
scanner icon:

- **[Production](production/boms.md#production-tab)** — finds the scanned part in the BOM or books it as sourced or placed;
- **[Put-away check](warehouse/put-away.md)** — tells whether a bag belongs on a shelf;
- **[Inventory](warehouse/inventory.md)** — finds the bag you are counting;
- **[Lists](warehouse/lists.md#scanning)** — adds or ticks off the scanned component, when scanning is switched on there.

![Production tab with the word Production next to the scanner icon](../img/production-tab.webp)

## Changing what a scan does

Usually leave **Mode** on *Auto*. Switch it when you want something else for a while:

| Mode | What a scan does | When it helps |
|---|---|---|
| **Auto** | The page uses it if it can, otherwise the scanned item opens. | Normal work. |
| **Page** | Only the page uses it, nothing ever opens. | You do not want a stray scan to take you away from the page. |
| **Lookup** | Always opens the scanned item. | You are in production and want to look at a bag. |
| **Off** | Nothing. | You do not want this tab to react to the scanner. |

A mode other than *Auto* outlines the icon in amber, so you do not forget about it. The mode
applies only to the current browser tab. A text field you clicked into takes the scan in every mode.

## Working in several tabs or windows

A scan is always handled in one tab only. **Tab** in the scanner menu says which one:

- **This tab** — all scans come here, wherever you click. Choose it in the tab that should
  take the scanner over. Connecting a USB scanner chooses it by itself.
- **Other tab** — lit when another tab has the scanner. To bring it here, click **This tab**.
- **Follow focus** — scans go to the tab or window you used last. Choose it when you move
  between windows and want the scanner to follow you.

![Scanner menu in a tab that does not get the scans, Other tab is lit](../img/scanner-other-tab.webp)

**Example:** you have the production of a board in one window and the warehouse in another. To
scan only into production, click **This tab** there. To scan into whichever window you
clicked last, choose **Follow focus**.

Until you choose a tab, and after you close the chosen one, scans go to the tab you used last.
Different browsers and computers do not know about each other: when two computers use the
same shared scanner, both react. Set **Off** on the one that should not.

## When scanning does not work

| What you see | What to do |
|---|---|
| Grey dot on the scanner icon | Open the menu. For a USB scanner click **Connect**; it is needed again after you reload or close the tab it was connected in. |
| *Station offline* | The computer with the scanner is off or not reachable. Ask whoever takes care of it. |
| *Not connected* next to a scanner of a station | The scanner is unplugged. It connects by itself a few seconds after you plug it back in. |
| *Other tab* next to the icon | Another tab takes the scans. Click **This tab** in the menu. |
| *Not used here* or *Off* next to the icon | Switch **Mode** back to *Auto*. |
| The code appears in a field as if typed, and the icon does not react | The scanner is in keyboard mode. It works, but only types into the field you are in; see [Hardware](settings/hardware.md) for connecting it properly. |

## Related topics

- [Hardware](settings/hardware.md) — connecting scanners and printers
- [Installing NextIntranet Station](settings/station-install.md) — a shared scanner and printer at a workplace
- [Search](search.md) — finding things without a scanner
