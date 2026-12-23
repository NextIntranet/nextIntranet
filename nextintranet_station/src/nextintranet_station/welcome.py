"""The page a person sees when they open the station's address in a browser."""

from html import escape
from typing import Any, Dict, List, Optional

_PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="10">
<title>{title} · NextIntranet Station</title>
<style>
:root {{ color-scheme: light dark; --line: #8884; --muted: #7a7f87; }}
body {{ font: 15px/1.5 system-ui, sans-serif; max-width: 40rem; margin: 2.5rem auto; padding: 0 1rem; }}
h1 {{ font-size: 1.5rem; margin: 0; }}
h2 {{ font-size: .95rem; margin: 1.75rem 0 .25rem; }}
p {{ margin: .25rem 0; }}
ul {{ list-style: none; margin: 0; padding: 0; }}
li {{ display: flex; flex-wrap: wrap; gap: 0 .6rem; align-items: baseline; padding: .4rem 0; border-top: 1px solid var(--line); }}
li span:nth-child(2) {{ overflow-wrap: anywhere; }}
small, .muted {{ color: var(--muted); }}
li small {{ margin-left: auto; overflow-wrap: anywhere; }}
.dot {{ width: .55rem; height: .55rem; border-radius: 50%; background: #9aa0a8; }}
.on {{ background: #10b981; }}
.warning {{ border-left: 3px solid #f59e0b; padding-left: .6rem; }}
</style>
</head>
<body>
<h1>{title}</h1>
<p class="muted">NextIntranet Station {version}</p>
{warnings}
<h2>Capabilities</h2>
{capabilities}
<h2>Scanners</h2>
{scanners}
<h2>Printers</h2>
{printers}
<h2>NextIntranet addresses allowed to connect</h2>
{origins}
<h2>Connect</h2>
<p>In NextIntranet open Settings → Hardware → Add station and enter the address of this page and the station's token.</p>
</body>
</html>
"""


def _item(on: bool, text: str, note: str = "") -> str:
    dot = "dot on" if on else "dot"
    return f'<li><span class="{dot}"></span><span>{escape(text)}</span><small>{escape(note)}</small></li>'


def _list(items: List[str], empty: str) -> str:
    return f"<ul>{''.join(items)}</ul>" if items else f'<p class="muted">{escape(empty)}</p>'


def render_welcome(
    *,
    name: str,
    version: str,
    capabilities: Dict[str, bool],
    scanners: List[Dict[str, Any]],
    printers: List[Dict[str, Any]],
    printers_error: Optional[str],
    default_printer: Optional[str],
    origins: List[str],
    has_token: bool,
) -> str:
    warnings = []
    if not has_token:
        warnings.append("No token is set: anyone on the network can use this station.")
    if not origins:
        warnings.append("No NextIntranet address is allowed, so browsers cannot connect.")

    scanner_items = [
        _item(
            scanner["connected"],
            scanner["name"] or scanner["path"],
            "connected" if scanner["connected"] else scanner["error"] or "not connected",
        )
        for scanner in scanners
    ]
    printer_items = [
        _item(
            True,
            printer["info"] or printer["name"],
            printer["name"]
            + (" · default" if (printer["name"] == default_printer if default_printer else printer["isDefault"]) else ""),
        )
        for printer in printers
    ]
    return _PAGE.format(
        title=escape(name),
        version=escape(version),
        warnings="".join(f'<p class="warning">{escape(text)}</p>' for text in warnings),
        capabilities=_list(
            [_item(on, text, "available" if on else "not available") for text, on in capabilities.items()], ""
        ),
        scanners=_list(scanner_items, "No scanner is set up in the configuration file."),
        printers=_list(printer_items, printers_error or "No printers in CUPS."),
        origins=_list([_item(True, origin) for origin in origins], "None."),
    )
