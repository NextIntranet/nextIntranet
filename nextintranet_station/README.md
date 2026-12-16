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

## Run

```bash
~/nextintranet-station/bin/nextintranet-station --token <long random token> --origin https://<your NextIntranet address>
```

Run it as a service: `nextintranet-station systemd-unit --token … --origin …` prints
a systemd service file for this installation (see the user guide, *Installing
NextIntranet Station*).

## Options

Each option can also be set as an environment variable (the old `NEXT_AGENT_*`
names still work):

| Option | Variable | Default |
|--------|----------|---------|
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
`POST /v1/serial/write`, `POST /v1/serial/close`, `GET /v1/print/printers`,
`POST /v1/print/job`.

WebSocket: `/ws/events/`, `/ws/station/{station_id}/`. Events follow the realtime
shape `{ id, type, stationId, deviceId, ts, payload }`.

Scanner replies: the web UI answers a scan (good/bad read) by writing the bytes
configured in the station profile (`config.scanner.feedback`) through
`POST /v1/serial/write` with the `deviceId` from the `scanner.data` event.

## Develop

```bash
pip install -e .
python -m nextintranet_station --token dev --origin http://localhost:9000
```
