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

## Which way to connect a scanner

| | Browser scanner | Station |
|---|---|---|
| Plugged into | the computer you work on | a small computer at the workplace, e.g. a Raspberry Pi |
| Used by | one browser on that computer | everyone at the workplace, also from tablets and phones |
| Label printer | no | yes |
| Set up | a few clicks here | installed once by an administrator |

![Hardware page with one station online and one connected browser scanner](../../img/hardware.webp)

## Stations

**NextIntranet Station** is a small program you run on the computer next to your
scanner/printer hardware — often a Raspberry Pi in production or the warehouse
(installation: [Installing NextIntranet Station](station-install.md)). It bridges:

- **Serial devices** (barcode scanners) — reads lines from a serial port and, in
  scanner mode, emits each decoded line as a `scanner.data` event.
- **Printers** — via CUPS, either printing a fetched file (e.g. a rendered label
  PDF) or sending a raw payload (such as ZPL) directly to the printer.

Click **Add station** and fill in:

![Add station dialog](../../img/add-station.webp)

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
/ **Remove** actions. After you reload the page or open a new one, connect the scanner again,
here or in the scanner menu in the top bar. This path is not available in browsers without Web Serial
support (e.g. Firefox, Safari).

Once a scanner is connected, see [Scanning barcodes](../scanning.md) for how to use it: where
a scan goes, scanning into text fields, scanner modes and several tabs.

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
- [Scanning barcodes](../scanning.md) — using the scanner every day
- [Put-away check](../warehouse/put-away.md) — a page that consumes scanner input
  from either a station or a browser-connected scanner
