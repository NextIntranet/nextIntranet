"""Command line entry point: ``nextintranet-station``."""

import argparse
import secrets
import shlex
import shutil
import sys
from dataclasses import replace
from pathlib import Path

from . import __version__
from .config import EXAMPLE_CONFIG, ConfigError, load_config, parse_origins
from .server import run, serial_port_paths

SYSTEMD_UNIT = """[Unit]
Description=NextIntranet Station (label printers and scanners for NextIntranet)
After=network-online.target cups.service
Wants=network-online.target

[Service]
User={user}
{settings}
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
"""


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="nextintranet-station",
        description="Lets NextIntranet in the browser print labels and read barcode scanners "
        "on this computer. Options override NEXT_STATION_* environment variables, which override the configuration file.",
    )
    parser.add_argument("--version", action="version", version=__version__)
    sub = parser.add_subparsers(dest="command")

    def common(p):
        p.add_argument(
            "--config",
            help="configuration file (NEXT_STATION_CONFIG); default ~/.config/nextintranet-station.toml, "
            "then /etc/nextintranet-station.toml",
        )
        p.add_argument("--token", help="token the browser must send (NEXT_STATION_TOKEN)")
        p.add_argument(
            "--origin",
            action="append",
            help="NextIntranet address allowed to connect, e.g. https://sklad.example.com; "
            "repeat for more (NEXT_STATION_ALLOWED_ORIGINS)",
        )
        p.add_argument("--port", type=int, help="port to listen on, default 9101 (NEXT_STATION_PORT)")
        p.add_argument("--host", help="address to listen on, default 0.0.0.0 (NEXT_STATION_HOST)")
        p.add_argument("--id", dest="agent_id", help="name of this station (NEXT_STATION_ID)")
        p.add_argument("--station-id", help="station for scanner events (NEXT_STATION_STATION_ID)")

    common(sub.add_parser("run", help="run the station (default)"))
    unit = sub.add_parser("systemd-unit", help="print a systemd service file for this installation")
    common(unit)
    unit.add_argument("--user", help="user the service runs as (default: current user)")
    sub.add_parser("example-config", help="print a configuration file to start from, with a new token")
    return parser


def _config(args):
    config = load_config(args.config)
    changes = {}
    if args.token:
        changes["token"] = args.token
    if args.origin:
        changes["allowed_origins"] = parse_origins(",".join(args.origin))
    if args.port:
        changes["port"] = args.port
    if args.host:
        changes["host"] = args.host
    if args.agent_id:
        changes["agent_id"] = args.agent_id
    if args.station_id:
        changes["station_id"] = args.station_id
    return replace(config, **changes)


def _print_unit(args) -> None:
    import getpass

    config = _config(args)
    # Prefer the script installed next to this Python (inside a venv it is not
    # on PATH), then one on PATH, then "python -m".
    beside = Path(sys.executable).parent / "nextintranet-station"
    exe = (
        str(beside)
        if beside.exists()
        else shutil.which("nextintranet-station") or f"{shlex.quote(sys.executable)} -m nextintranet_station"
    )
    if config.path:
        # Everything is in the file; the unit must not keep a second copy that would override it.
        settings = f"ExecStart={exe} run --config {shlex.quote(str(config.path))}"
    else:
        settings = "\n".join(
            [
                f"Environment=NEXT_STATION_TOKEN={config.token or '<choose a long random token>'}",
                "Environment=NEXT_STATION_ALLOWED_ORIGINS="
                + (",".join(sorted(config.allowed_origins)) or "https://<your NextIntranet address>"),
                f"Environment=NEXT_STATION_PORT={config.port}",
                f"ExecStart={exe} run",
            ]
        )
    print(SYSTEMD_UNIT.format(user=args.user or getpass.getuser(), settings=settings), end="")


def _print_example_config() -> None:
    ports = "\n".join(f"#   {path}" for path in serial_port_paths()) or "#   (none found)"
    print(EXAMPLE_CONFIG.format(token=secrets.token_hex(16), ports=ports), end="")


def main(argv=None) -> None:
    argv = list(sys.argv[1:] if argv is None else argv)
    # "run" is the default command: `nextintranet-station --port 9101` runs it.
    if not argv or argv[0] not in {"run", "systemd-unit", "example-config", "-h", "--help", "--version"}:
        argv = ["run", *argv]
    args = _parser().parse_args(argv)
    if args.command == "example-config":
        _print_example_config()
        return
    try:
        if args.command == "systemd-unit":
            _print_unit(args)
            return
        config = _config(args)
    except ConfigError as exc:
        sys.exit(f"Configuration error: {exc}")
    run(config)
