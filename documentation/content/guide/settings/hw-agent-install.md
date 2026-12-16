---
title: Installing the HW agent
description: Install the NextIntranet HW agent on the computer with the label printer or scanner, and run it as a service.
---

# Installing the HW agent

The **HW agent** is a small service that runs on the computer your label printer
(and/or serial barcode scanner) is connected to. The browser on that computer talks
to it to list printers and send print jobs. Without it, labels can only be saved
as PDF.

Printing through the agent works on **Linux** (it uses CUPS). On Windows and macOS
the agent runs, but without printing; there, use **Print to PDF** instead.

## 1. Install system packages

On Debian / Ubuntu / Raspberry Pi OS:

```bash
sudo apt update
sudo apt install -y git python3 python3-venv python3-dev gcc cups libcups2-dev
```

- `cups` — the print system the agent sends jobs to.
- `libcups2-dev`, `python3-dev`, `gcc` — needed to build the `pycups` Python package.

## 2. Add the printer to CUPS

1. Open the CUPS web page at `http://localhost:631` (or use your desktop's printer
   settings) and add the label printer. Install the vendor driver first if the
   printer needs one (e.g. Brother QL, Zebra).
2. Set the default media (paper) to the label size you use, e.g. 62 × 29 mm.
3. Print a test page.
4. Note the printer's **CUPS name** (`lpstat -p` lists them), e.g. `Brother_QL-820NWB`.

If adding printers asks for a password, add your user to the `lpadmin` group:
`sudo usermod -aG lpadmin $USER` (log out and back in).

## 3. Get the agent

The agent is the `nextintranet_agent/` folder of the NextIntranet repository.
Copy it to the computer (any way works — USB stick, `scp`, or `git clone` if you have access to the repository), for example:

```bash
sudo mkdir -p /opt/nextintranet-agent
sudo chown $USER /opt/nextintranet-agent
git clone --depth 1 https://github.com/NextIntranet/nextIntranet.git /tmp/nextintranet
cp -r /tmp/nextintranet/nextintranet_agent/* /opt/nextintranet-agent/
```

## 4. Install its Python packages

```bash
cd /opt/nextintranet-agent
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

## 5. Try it

Pick a token (any long random string, e.g. from `openssl rand -hex 16`) and start
the agent by hand:

```bash
cd /opt/nextintranet-agent
NEXT_AGENT_TOKEN=<token> \
NEXT_AGENT_ALLOWED_ORIGINS=https://<your intranet address> \
.venv/bin/python app.py
```

In another terminal:

```bash
curl -H "X-Agent-Token: <token>" http://localhost:9101/v1/status
curl -H "X-Agent-Token: <token>" http://localhost:9101/v1/print/printers
```

The second command should list your printer. Stop the agent with Ctrl+C.

### Settings

| Variable | Default | Meaning |
|----------|---------|---------|
| `NEXT_AGENT_TOKEN` | none | Token the browser must send. Always set one. |
| `NEXT_AGENT_ALLOWED_ORIGINS` | none | Address of your intranet, e.g. `https://sklad.example.com` (comma-separated for more). **Without it the browser cannot reach the agent.** |
| `NEXT_AGENT_PORT` | `9101` | Port to listen on. |
| `NEXT_AGENT_HOST` | `0.0.0.0` | Address to listen on; `127.0.0.1` lets only this computer in. |
| `NEXT_AGENT_ID` | `agent-local` | Name of this agent. |
| `NEXT_AGENT_STATION_ID` | none | Station the agent's scanner events belong to. |

## 6. Run it as a service

So that the agent starts with the computer, create
`/etc/systemd/system/nextintranet-agent.service`:

```ini
[Unit]
Description=NextIntranet HW agent
After=network-online.target cups.service

[Service]
User=<your user>
WorkingDirectory=/opt/nextintranet-agent
Environment=NEXT_AGENT_TOKEN=<token>
Environment=NEXT_AGENT_ALLOWED_ORIGINS=https://<your intranet address>
ExecStart=/opt/nextintranet-agent/.venv/bin/python app.py
Restart=always

[Install]
WantedBy=multi-user.target
```

Then:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now nextintranet-agent
systemctl status nextintranet-agent      # should say "active (running)"
journalctl -u nextintranet-agent -f      # the agent's log
```

For a serial barcode scanner, the user also needs access to serial ports:
`sudo usermod -aG dialout <your user>`.

## 7. Connect the browser

On the same computer, open NextIntranet, go to
[Settings → Hardware](hardware.md) and add an agent:

- **Base URL** — `http://localhost:9101`
- **Token** — the token from above
- **Capabilities** — `print` (and `serial`, `scanner` for a scanner), or empty

**Refresh status** should show the agent **Online**. Then set up the label template
and print as described in [Label printer](../printing/label-printer.md).

## Updating

Copy the new `nextintranet_agent/` files over `/opt/nextintranet-agent`, run
`.venv/bin/pip install -r requirements.txt` again and
`sudo systemctl restart nextintranet-agent`.

## Troubleshooting

- **Agent stays Unknown / Offline in the browser** — the service is not running
  (`systemctl status nextintranet-agent`), the address in
  `NEXT_AGENT_ALLOWED_ORIGINS` does not match the intranet address exactly (scheme
  and host, no trailing slash), or the token differs.
- **No printers listed** — the printer is not in CUPS (`lpstat -p`), or `pycups`
  failed to install (rerun step 4 and read the error; usually `libcups2-dev` is
  missing).
- **`pip install` fails on pycups** — install the packages from step 1.
