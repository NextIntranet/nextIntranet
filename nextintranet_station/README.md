# NextIntranet Station

A small program for the computer next to your label printer or barcode scanner
(often a Raspberry Pi in production or the warehouse). NextIntranet in the browser
talks to it to print labels through CUPS and to read serial barcode scanners.

## Install

```bash
sudo apt install -y python3-venv python3-dev gcc cups libcups2-dev   # Debian / Ubuntu / Raspberry Pi OS
python3 -m venv ~/nextintranet-station
~/nextintranet-station/bin/pip install "git+https://github.com/NextIntranet/nextIntranet.git#subdirectory=nextintranet_station"
```

## Set up and run

```bash
~/nextintranet-station/bin/nextintranet-station example-config > ~/.config/nextintranet-station.toml   # then edit it
chmod 600 ~/.config/nextintranet-station.toml
~/nextintranet-station/bin/nextintranet-station
```

The file holds the token, the allowed NextIntranet addresses (one station can serve several),
the serial scanners, which the station opens itself and reopens after they were unplugged, and
the print defaults. It is looked for in `~/.config/nextintranet-station.toml`, then in
`/etc/nextintranet-station.toml`; `--config` or `NEXT_STATION_CONFIG` picks another one. All
settings are described in the user guide, *Installing NextIntranet Station*.

Run it as a service: `nextintranet-station systemd-unit` prints a systemd service file for
this installation.

`http://<this computer>:9101/` is a welcome page with the capabilities, scanners and printers;
it needs no token.

## Options

They override environment variables (the old `NEXT_AGENT_*` names still work), which override
the file:

| Option | Variable | Default |
|--------|----------|---------|
| `--config` | `NEXT_STATION_CONFIG` | see above |
| `--token` | `NEXT_STATION_TOKEN` | none |
| `--origin` (repeat) | `NEXT_STATION_ALLOWED_ORIGINS` (comma-separated) | none |
| `--port` | `NEXT_STATION_PORT` | `9101` |
| `--host` | `NEXT_STATION_HOST` | `0.0.0.0` |
| `--id` | `NEXT_STATION_ID` | `station-local` |
| `--station-id` | `NEXT_STATION_STATION_ID` | none |

Auth: HTTP header `X-Agent-Token: <token>` (or `Authorization: Agent <token>`),
WebSocket `?token=<token>`.

## API (v1)

HTTP: `GET /v1/status`, `GET /v1/serial/ports`, `POST /v1/serial/open`,
`POST /v1/serial/write`, `POST /v1/serial/close`, `POST /v1/scanner/feedback`, `GET /v1/print/printers`,
`POST /v1/print/job`.

WebSocket: `/ws/events/`, `/ws/station/{station_id}/`. Events follow the realtime
shape `{ id, type, stationId, deviceId, ts, payload }`.

`/v1/status` reports the scanners with their state (`scanners`) and the print defaults
(`print`). A change of a scanner's state is sent as a `scanner.state` event.

Scanner replies: the web UI answers a scan with `POST /v1/scanner/feedback`
`{ "deviceId": …, "result": "good" | "bad" }` and the station writes the reply configured for
that scanner.

## Develop

```bash
pip install -e .
python -m nextintranet_station --token dev --origin http://localhost:9000
python -m unittest discover -s tests
```
