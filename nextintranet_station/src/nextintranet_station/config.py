"""Station settings: configuration file, environment variables and their defaults."""

import os
import sys
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

if sys.version_info >= (3, 11):
    import tomllib
else:  # pragma: no cover - depends on the Python version
    import tomli as tomllib

DEFAULT_CONFIG_PATHS = (
    Path("~/.config/nextintranet-station.toml"),
    Path("/etc/nextintranet-station.toml"),
)

EXAMPLE_CONFIG = """\
# NextIntranet Station settings. Restart the station after a change.
# This file holds the token: keep it readable only by the user the station runs as.

# Token the browser must send. Always set one.
token = "{token}"

# NextIntranet addresses allowed to connect; one station can serve several.
origins = ["https://sklad.example.com"]

# port = 9101
# host = "0.0.0.0"          # 127.0.0.1 lets only this computer in
# id = "station-local"      # name of this station
# station_id = "line-1"     # station that scanner events belong to

# Serial barcode scanners. The station opens them on start and again after they are
# plugged back in. Repeat the whole section for more scanners.
# Serial ports of this computer now:
{ports}
#
# [[scanner]]
# port = "/dev/ttyACM0"     # better a path from /dev/serial/by-id, it does not change
# name = "Packing table"
# baudrate = 9600
# # Replies to a good / bad read, in single quotes. Honeywell in Host ACK mode:
# feedback = {{ good = '\\e1,\\e7,', bad = '\\e8,\\e8,' }}

# Print defaults offered by NextIntranet.
#
# [print]
# default_printer = "TSC_TE310"   # CUPS name, see: lpstat -p
# format = "pdf"                  # or "raw"
# options = {{ media = "Custom.66.04x38.1mm" }}
"""


class ConfigError(Exception):
    """The configuration file cannot be used; the message is for the user."""


@dataclass(frozen=True)
class ScannerConfig:
    port: str
    name: Optional[str] = None
    baudrate: int = 9600
    feedback: Dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class PrintConfig:
    default_printer: Optional[str] = None
    format: Optional[str] = None
    options: Dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class AgentConfig:
    agent_id: str = "station-local"
    token: Optional[str] = None
    allowed_origins: frozenset = frozenset()
    station_id: Optional[str] = None
    host: str = "0.0.0.0"
    port: int = 9101
    scanners: Tuple[ScannerConfig, ...] = ()
    printing: PrintConfig = PrintConfig()
    # The file the settings were read from.
    path: Optional[Path] = None


def _env(name: str) -> Optional[str]:
    """NEXT_STATION_<name>, falling back to the old NEXT_AGENT_<name>."""
    value = os.getenv(f"NEXT_STATION_{name}")
    return os.getenv(f"NEXT_AGENT_{name}") if value is None else value


def parse_origins(value: str) -> frozenset:
    # Browsers send Origin without a trailing slash; accept one in the config.
    return frozenset(origin.strip().rstrip("/") for origin in (value or "").split(",") if origin.strip())


def _take(table: Dict[str, Any], where: str, types: Dict[str, type]) -> Dict[str, Any]:
    """The table's values, after checking that every key is known and has the right type."""
    for key, value in table.items():
        expected = types.get(key)
        if expected is None:
            raise ConfigError(f"unknown setting '{key}' in {where}; known: {', '.join(types)}")
        if not isinstance(value, expected) or (expected is int and isinstance(value, bool)):
            names = {str: "a text in quotes", int: "a number", list: "a list", dict: "a table"}
            raise ConfigError(f"'{key}' in {where} must be {names[expected]}")
    return dict(table)


def _text_table(table: Dict[str, Any], where: str, keys: Optional[Tuple[str, ...]] = None) -> Dict[str, str]:
    return _take(table, where, {key: str for key in (keys or table)})


def _parse_scanner(table: Any, index: int) -> ScannerConfig:
    where = f"[[scanner]] number {index}"
    if not isinstance(table, dict):
        raise ConfigError("scanners must be written as [[scanner]] sections")
    values = _take(table, where, {"port": str, "name": str, "baudrate": int, "feedback": dict})
    if not values.get("port"):
        raise ConfigError(f"'port' is missing in {where}")
    if values.get("baudrate", 9600) <= 0:
        raise ConfigError(f"'baudrate' in {where} must be a positive number")
    values["feedback"] = _text_table(values.get("feedback", {}), f"feedback of {where}", ("good", "bad"))
    return ScannerConfig(**values)


def _parse_print(table: Dict[str, Any]) -> PrintConfig:
    values = _take(table, "[print]", {"default_printer": str, "format": str, "options": dict})
    if values.get("format", "pdf") not in {"pdf", "raw"}:
        raise ConfigError("'format' in [print] must be \"pdf\" or \"raw\"")
    values["options"] = _text_table(values.get("options", {}), "options of [print]")
    return PrintConfig(**values)


def parse_config(text: str) -> AgentConfig:
    try:
        data = tomllib.loads(text)
    except tomllib.TOMLDecodeError as exc:
        raise ConfigError(str(exc)) from exc
    values = _take(
        data,
        "the file",
        {
            "token": str,
            "origins": list,
            "port": int,
            "host": str,
            "id": str,
            "station_id": str,
            "scanner": list,
            "print": dict,
        },
    )
    origins = values.pop("origins", [])
    if not all(isinstance(origin, str) for origin in origins):
        raise ConfigError("'origins' must be a list of addresses in quotes")
    scanners = tuple(_parse_scanner(table, index) for index, table in enumerate(values.pop("scanner", []), 1))
    ports = [scanner.port for scanner in scanners]
    if len(set(ports)) != len(ports):
        raise ConfigError("two [[scanner]] sections have the same port")
    printing = _parse_print(values.pop("print", {}))
    if "id" in values:
        values["agent_id"] = values.pop("id")
    if not values.get("token"):
        values.pop("token", None)
    return AgentConfig(
        allowed_origins=parse_origins(",".join(origins)), scanners=scanners, printing=printing, **values
    )


def _config_path(path: Optional[str]) -> Optional[Path]:
    chosen = path or _env("CONFIG")
    if chosen:
        return Path(chosen).expanduser().absolute()
    for candidate in DEFAULT_CONFIG_PATHS:
        candidate = candidate.expanduser()
        if candidate.exists():
            return candidate
    return None


def load_config(path: Optional[str] = None) -> AgentConfig:
    """Settings from the file, overridden by environment variables."""
    config = AgentConfig()
    file = _config_path(path)
    if file:
        try:
            config = replace(parse_config(file.read_text(encoding="utf-8")), path=file)
        except (OSError, UnicodeDecodeError) as exc:
            raise ConfigError(f"Cannot read {file}: {exc}") from exc
        except ConfigError as exc:
            raise ConfigError(f"{file}: {exc}") from exc

    changes: Dict[str, Any] = {}
    for name, key in (("ID", "agent_id"), ("TOKEN", "token"), ("STATION_ID", "station_id"), ("HOST", "host")):
        if _env(name):
            changes[key] = _env(name)
    if _env("ALLOWED_ORIGINS"):
        changes["allowed_origins"] = parse_origins(_env("ALLOWED_ORIGINS"))
    if _env("PORT"):
        try:
            changes["port"] = int(_env("PORT"))
        except ValueError as exc:
            raise ConfigError("NEXT_STATION_PORT must be a number") from exc
    return replace(config, **changes)
