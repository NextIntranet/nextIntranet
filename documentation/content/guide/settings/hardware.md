---
title: Hardware
description: Connect barcode scanners and printers via NextIntranet Station or the browser's Web Serial API.
---

# Hardware

**Settings → Hardware** (`/setting/hardware`) configures how this browser talks to
physical devices — barcode scanners and printers — either through a small local
program (**NextIntranet Station**) or directly via the browser.

Device profiles are stored in the browser's `localStorage`, so they're per-browser,
not per-user-account.

## Stations

**NextIntranet Station** is a small program you run on the computer next to your
scanner/printer hardware — often a Raspberry Pi in production or the warehouse
(installation: [Installing NextIntranet Station](station-install.md)). It bridges:

- **Serial devices** (barcode scanners) — reads lines from a serial port and, in
  scanner mode, emits each decoded line as a `scanner.data` event.
- **Printers** — via CUPS, either printing a fetched file (e.g. a rendered label
  PDF) or sending a raw payload (such as ZPL) directly to the printer.

Add a station under **Stations** with:

- **Label** — a friendly name.
- **Base URL** — where the station is reachable, e.g. `http://192.168.1.50:9101`
  (or `http://localhost:9101` on the same computer).
- **Token** — the token set on the station (`--token`), sent with every request.
- **Capabilities** — optional comma-separated filter (`serial`, `scanner`, `print`);
  leave empty to allow all.

The station's scanners, default printer and print options are not set here but in the
[configuration file](station-install.md#4-write-the-configuration-file) on its computer, so
they are the same for every browser. Open the station's address in a browser to see its
welcome page with capabilities, scanners and printers. A config stored in this browser by an
older version is still used, overrides the file and can be cleared in the station's **Edit**.

The browser talks to the station directly over HTTP for one-off calls (`/v1/status`,
`/v1/serial/*`, `/v1/print/*`) and keeps a WebSocket open to it for realtime
events. **Refresh status** checks every configured station's `/v1/status` and shows
Online/Unknown per station. The **Enabled/Disabled** toggle disconnects all stations at
once without deleting their configuration.

## Station ID

The **Station** field sets a `stationId` used to scope realtime events to "this
physical station" — for example, the [live iBOM viewer](../production/ibom.md) uses
it to target WebSocket events at the scanning station currently working on a board.

## Browser scanners (Web Serial)

On Chrome/Chromium over HTTPS or `localhost`, a USB serial barcode scanner can be
connected directly from the browser via the **Web Serial API**, with no station
required:

1. Click **Add scanner**, then **Select port** — the browser prompts for permission
   to access a specific serial device.
2. Set the baudrate (default `115200`) and save — the scanner connects immediately.

Connected/disconnected status is shown per device, with **Connect** / **Disconnect**
/ **Remove** actions. This path is not available in browsers without Web Serial
support (e.g. Firefox, Safari).

## Scanner in the header

The scanner icon in the top bar shows, on every page:

- **a dot** — green when a scanner of a station or a browser scanner is connected. An older
  station (before 1.2) does not report its scanners, so there it only means the station is online.
- **where the next scan goes** — *Lookup*, the page that uses the scanner (e.g. *Production*,
  *Inventory*), or the text field you clicked into.
- **a printer icon** — when an online station offers a printer.

Click it for the list of stations with their scanners and printers, browser scanners (with **Connect**),
the last scan, and the scanner mode:

| Mode | What a scan does |
|---|---|
| **Auto** | The page takes it when it uses the scanner, otherwise the scanned item opens. |
| **Page** | Only the page takes it; the scanned item never opens. |
| **Lookup** | The scanned item always opens, even on pages that use the scanner. |
| **Off** | Scans are ignored. |

The mode belongs to one browser tab and survives a reload; a mode other than Auto is
outlined in amber. A focused text field with a scanner icon takes the scan in every mode.

### Several tabs or windows

Each scan is handled in one tab or window; the others show *Other tab*. Choose which one in
the scanner menu. The choice is shared by all tabs of the browser:

- **This tab** — all scans go to this tab, wherever you click. Choose it in the tab that
  should take the scanner over. Connecting a browser scanner chooses it too, unless scans
  follow the focus. The choice survives a reload.
- **Other tab** — shown when another tab has taken the scanner. It cannot be clicked; to
  move the scanner, choose **This tab** in the tab that should have it.
- **Follow focus** — scans go to the tab you used last. Click into another one and the next
  scan is done there. It stays that way when you switch to another program.

Until a tab is chosen, and after it is closed, scans go to the tab you used last.

A browser scanner is connected in one tab only, which passes its scans on. When you close
that tab, connect the scanner again from the header of another one.

Tabs of other browsers and computers do not know about each other: a station's scan is
handled in each of them.

## Scanning into a text field

Fields with a scanner icon take the scanned code as text. Click into the field, or on its
icon: the icon lights up and every scan is written there instead of doing what it normally
does (opening the item, booking a part). Leave the field or click the icon again to stop.

- A scan replaces the content of the field. In the note of a delivery line it is added after
  a comma, so you can scan several serial numbers in a row.
- The code is written exactly as the scanner sent it. A 2D code from a distributor's bag is not
  split, so the field gets its whole content.
- Available in: external identifier codes of components and packets, the supplier's symbol
  (order code) on a component, when creating a component from a supplier and on purchase
  items, and parcel tracking numbers and line notes of delivery notes.
- This works with scanners connected through a station or Web Serial. A scanner in keyboard
  mode types into any focused field by itself.

## Scan replies

Many serial scanners can wait for a reply from the host after each read and pick
their tone or LED from it. After a scan in production, NextIntranet sends the
configured **good-read** or **bad-read** reply back to the scanner that produced it:

- **Browser scanners** — set *Good-read reply* and *Bad-read reply* when adding the
  scanner or with **Edit**. **Test good** / **Test bad** send them right away.
- **Station scanners** — add them to the scanner in the station's configuration file, in
  single quotes: `feedback = { good = '\x06', bad = '\x15' }`.

Replies are text with escapes: `\xHH` (any byte), `\r`, `\n`, `\t`, `\e` (ESC),
`\0`, `\\`. Which bytes your scanner expects depends on its model and setup —
check its manual for the host-acknowledgement (ACK/NAK) settings. Empty means no reply.

Scans that no page answers itself (everything outside the production scanner) get an
automatic good-read reply, so a scanner waiting for the host never runs into its timeout.

### Honeywell Voyager 1472g (Host ACK)

Use the **Honeywell Host ACK** preset in the scanner dialog — good `\e1,\e7,` (green
LED, good-read beep), bad `\e8,\e8,` (error tone). On the scanner:

1. The cordless base must be in **RS232** (terminal ID 000) or **USB COM Emulation**
   (terminal ID 130) mode — USB keyboard mode cannot receive replies.
2. Scan **Host ACK On** (menu command `HSTACK1`, user guide page 71).
3. Optionally shorten the wait with **Host ACK Timeout** (`HSTATO`, 1–90 s, default 10).

With Host ACK on, the scanner stays silent after a read and is blocked until the reply
arrives; if none comes before the timeout it sounds an error tone. Use at least 9600 baud.
For a station-connected scanner put the same values in its configuration file:
`feedback = { good = '\e1,\e7,', bad = '\e8,\e8,' }`.

## Related topics

- [Print queues](../printing/print-queues.md) — queueing and rendering the labels a
  printer ultimately prints
- [Put-away check](../warehouse/put-away.md) — a page that consumes scanner input
  from either a station or a browser-connected scanner
