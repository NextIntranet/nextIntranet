---
title: Installing NextIntranet Station
description: Install NextIntranet Station on the computer with the label printer or scanner (e.g. a Raspberry Pi in production or the warehouse), set up the printer in CUPS and run it as a service.
---

# Installing NextIntranet Station

**NextIntranet Station** is a small program for the computer next to your label
printer or barcode scanner. NextIntranet in the browser talks to it to print labels
and read scanners — a web page cannot reach printers on its own.

Printing works on **Linux** (through CUPS). On Windows and macOS the station runs
without printing; use **Print to PDF** there instead.

## Where to run it: a Raspberry Pi at the workplace

The station does not need a PC. A **Raspberry Pi** (3, 4 or 5 with Raspberry Pi OS)
placed in production or in the warehouse is enough:

- One Raspberry Pi per workplace serves its label printer (USB or network) and
  barcode scanner. Everyone at that workplace prints through it, from any computer,
  tablet or phone with NextIntranet open.
- A **network printer** (connected by Ethernet/Wi-Fi) does not even have to be next to
  the Raspberry Pi — it only needs to be reachable on the network.
- Give the Raspberry Pi a **fixed IP address** (a DHCP reservation in your router) so
  its address in NextIntranet does not change.
- The Raspberry Pi must reach your NextIntranet server (it downloads the rendered
  label from it).

The steps below are the same on a Raspberry Pi and on any other Debian or Ubuntu
computer.

## 1. Install system packages

```bash
sudo apt update
sudo apt install -y python3 python3-venv python3-dev gcc cups libcups2-dev
```

- `cups` — the print system the station sends jobs to.
- `libcups2-dev`, `python3-dev`, `gcc` — needed to build the `pycups` Python package
  during installation. Without them the installation fails.

To manage CUPS from another computer's browser, allow it and add yourself as a printer
admin:

```bash
sudo usermod -aG lpadmin $USER          # log out and back in afterwards
sudo cupsctl --remote-admin --remote-any
sudo systemctl restart cups
```

The CUPS web page is then at `http://<IP of the Raspberry Pi>:631` (log in with your
Linux user name and password). Keep port 631 inside your local network.

## 2. Add the label printer to CUPS

Generic steps:

1. Open `http://<IP>:631` → **Administration → Add Printer**.
2. Pick the printer (USB, or a network printer — see the TSC example below).
3. Choose the driver (make and model).
4. In **Set Default Options**, set the **media size** to your label size and the
   media tracking (gap / black mark) to your label stock.
5. **Maintenance → Print Test Page**.
6. Note the printer's CUPS name: `lpstat -p` lists them, e.g. `TSC_TE310`.

### Example: TSC TE310 (and other TSC TE / TTP printers)

The TSC TE310 speaks TSC's own language **TSPL**, but also understands the Zebra
languages (ZPL/EPL). TSC's own CUPS driver (filter `rastertotspl`) usually is not
available for the Raspberry Pi — a print job then hangs with
*`File "/usr/lib/cups/filter/rastertotspl" not available`*. Install the printer as
**Zebra-compatible** instead; that driver is part of CUPS:

1. **Administration → Add Printer**.
2. Connection:
   - network printer: **AppSocket/HP JetDirect**, address
     `socket://<IP of the printer>:9100`;
   - USB: pick the TSC printer from **Local Printers**.

   Do not pick the "TSC TE310" entry under *Discovered Network Printers* — it offers
   the TSPL driver again.
3. Name it, e.g. `TSC_TE310`.
4. Driver: **Make: Zebra**, **Model: Zebra ZPL Label Printer**.
5. **Set Default Options**:
   - **Resolution: 300 dpi** (TE310; the TE210 is 203 dpi),
   - **Media Size**: your label size (choose *Custom* if it is not listed), e.g.
     66.04 × 38.1 mm,
   - **Media Tracking**: *Non-continuous (Web sensing)* for labels with gaps,
     *Mark sensing* for labels with a black mark.
6. **Print Test Page**.

If *Zebra* is not in the list of makes, install the drivers:
`sudo apt install -y printer-driver-all` and add the printer again.

For thermal transfer labels (with a ribbon) nothing else needs setting in CUPS; the
printer detects the ribbon itself.

## 3. Install NextIntranet Station

Install it into its own Python environment (venv) with pip:

```bash
sudo mkdir -p /opt/nextintranet-station
sudo chown $USER /opt/nextintranet-station
python3 -m venv /opt/nextintranet-station
/opt/nextintranet-station/bin/pip install "git+https://github.com/NextIntranet/nextIntranet.git#subdirectory=nextintranet_station"
```

Check it:

```bash
/opt/nextintranet-station/bin/nextintranet-station --version
```

## 4. Write the configuration file

Everything about the station is set in one file on its computer. Let the station write
one to start from; it contains a new random token and the serial ports it found:

```bash
/opt/nextintranet-station/bin/nextintranet-station example-config > /tmp/station.toml
sudo install -m 600 -o $USER /tmp/station.toml /etc/nextintranet-station.toml
rm /tmp/station.toml
nano /etc/nextintranet-station.toml
```

`-m 600 -o $USER` makes the file, which holds the token, readable only by you, the user
the station runs as. A complete file:

```toml
token = "<long random text>"
origins = ["https://sklad.example.com", "https://sklad.example.org"]

[[scanner]]
port = "/dev/serial/by-id/usb-Honeywell_Voyager_1472g-if00"
name = "Packing table"
baudrate = 9600
feedback = { good = '\e1,\e7,', bad = '\e8,\e8,' }

[print]
default_printer = "TSC_TE310"
```

| Setting | Default | Meaning |
|---------|---------|---------|
| `token` | none | Token the browser must send. Always set one. |
| `origins` | none | NextIntranet addresses allowed to connect; one station can serve several. **Without it the browser cannot connect.** |
| `port` | `9101` | Port to listen on. |
| `host` | `0.0.0.0` | Address to listen on; `127.0.0.1` lets only this computer in. |
| `id` | `station-local` | Name of this station. |
| `station_id` | none | Station that scanner events belong to. |

**`[[scanner]]`** — a serial barcode scanner; repeat the section for more of them.

| Setting | Default | Meaning |
|---------|---------|---------|
| `port` | required | Serial port. A path from `/dev/serial/by-id/` stays the same after replugging, `/dev/ttyACM0` may change. |
| `name` | the port | Name shown in NextIntranet. |
| `baudrate` | `9600` | Speed set in the scanner. |
| `feedback` | none | [Replies](hardware.md#scan-replies) to a good and a bad read. Write them in single quotes, so backslashes stay as they are. |

The scanner must be in a serial (USB COM) mode, not in keyboard mode. The station opens it
on start and again whenever it is plugged back in. The user also needs access to serial
ports: `sudo usermod -aG dialout $USER`, then log out and in.

**`[print]`** — what NextIntranet offers when printing.

| Setting | Default | Meaning |
|---------|---------|---------|
| `default_printer` | CUPS default | CUPS name of the printer picked first (`lpstat -p`). |
| `format` | `pdf` | `pdf` or `raw`. |
| `options` | none | CUPS options, e.g. `{ media = "Custom.66.04x38.1mm" }`. |

Then run the station by hand; a mistake in the file is reported right away:

```bash
/opt/nextintranet-station/bin/nextintranet-station
```

Open `http://<IP of the Raspberry Pi>:9101` in a browser. The **welcome page** shows what
the station can do, its scanners and whether they are connected, and its printers. It needs
no token and does not show it, but anyone on the network can open it. Stop the station with Ctrl+C.

![Welcome page of a station with its capabilities, a connected scanner and two printers](../../img/station-welcome.webp)

After every change of the file restart the station.

### Other ways to set it

The file is looked for in `~/.config/nextintranet-station.toml`, then in
`/etc/nextintranet-station.toml`; `--config <file>` or `NEXT_STATION_CONFIG` picks another one.
The basic settings can also be given as options or environment variables. Options override
variables, and variables override the file:

| Option | Variable |
|--------|----------|
| `--token` | `NEXT_STATION_TOKEN` |
| `--origin` (repeat for more) | `NEXT_STATION_ALLOWED_ORIGINS` (separate with commas) |
| `--port` | `NEXT_STATION_PORT` |
| `--host` | `NEXT_STATION_HOST` |
| `--id` | `NEXT_STATION_ID` |
| `--station-id` | `NEXT_STATION_STATION_ID` |

The older `NEXT_AGENT_*` variable names still work.

## 5. Start it automatically (systemd service)

Let the station write its own service file:

```bash
/opt/nextintranet-station/bin/nextintranet-station systemd-unit \
  | sudo tee /etc/systemd/system/nextintranet-station.service
```

It looks like this:

```ini
[Unit]
Description=NextIntranet Station (label printers and scanners for NextIntranet)
After=network-online.target cups.service
Wants=network-online.target

[Service]
User=pi
ExecStart=/opt/nextintranet-station/bin/nextintranet-station run --config /etc/nextintranet-station.toml
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

`User=` is the user who ran the command; it must be a real user on this computer.
Then enable and start it:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now nextintranet-station
systemctl status nextintranet-station            # should say "active (running)"
sudo journalctl -u nextintranet-station -n 50    # the station's log
```

## 6. Connect NextIntranet

In NextIntranet, go to [Settings → Hardware](hardware.md) → **Stations** → **Add
station** (in every browser that prints — the setting is stored per browser):

- **Base URL** — `http://<IP of the Raspberry Pi>:9101`, or its name in the network, e.g.
  `http://raspberrypi.local:9101`; `http://localhost:9101` when the browser runs on the same
  computer.
- **Token** — the token from the configuration file.
- **Capabilities** — leave empty (everything), or e.g. `print`.

**Refresh status** should show the station **Online**. Then set up the label template
and print as described in [Label printer](../printing/label-printer.md).

## Updating

```bash
/opt/nextintranet-station/bin/pip install --upgrade "git+https://github.com/NextIntranet/nextIntranet.git#subdirectory=nextintranet_station"
sudo systemctl restart nextintranet-station
```

### Moving the settings into the configuration file

Settings of an older installation keep working: the token and addresses in the service file,
and the station config (JSON) stored in browsers. To move them, write the configuration file
(step 4) with the same token, create the service file again (step 5) and restart. Then clear
**Station config stored in this browser** in the station's settings in each browser; until
then it overrides the file.

## Moving from the old HW agent

If you installed the earlier `nextintranet_agent` (`python app.py`), install the
station as above, stop and disable the old service
(`sudo systemctl disable --now nextintranet-agent`) and enable the new one. Your
token, address and the settings in the browser stay the same.

## Troubleshooting

- **`systemctl status` shows `status=217/USER`** — the `User=` in the service file
  does not exist; put your real user name there, then `daemon-reload` and restart.
- **Station stays Unknown / Offline in the browser, or the browser console shows a
  CORS error** — the service is not running, the token differs, or the `--origin`
  address does not match the NextIntranet address (scheme and host must match
  exactly).
- **The print button stays grey** — no printer is selected: the station lists no
  see its welcome page, `http://<IP>:9101`.
- **"Configuration error" in the log** — the message names the setting to fix.
- **The scanner is "Not connected"** — the welcome page says why: a wrong `port`, or
  *Permission denied* when the user is not in the `dialout` group.
- **"CUPS is not available"** — CUPS is not running: `sudo systemctl start cups`.
- **`pip install` fails on pycups** — install the packages from step 1.
- **Print job hangs, `rastertotspl` not available** — install the TSC printer as
  Zebra-compatible (step 2).
- **Labels come out shrunk** — the CUPS media size differs from the label template's
  canvas; set both to the real label size.
