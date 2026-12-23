import asyncio
import base64
import errno
import glob
import json
import os
import tempfile
import threading
import time
import uuid
from typing import Any, Dict, Optional

from aiohttp import ClientSession, web, WSMsgType

from . import __version__
from .config import AgentConfig, load_config
from .feedback import decode_feedback
from .welcome import render_welcome

try:
    import serial
    from serial.tools import list_ports
except Exception:  # pragma: no cover - optional dependency
    serial = None
    list_ports = None

try:
    import cups
except Exception:  # pragma: no cover - optional dependency
    cups = None


def _normalize_event(event: Dict[str, Any]) -> Dict[str, Any]:
    payload = dict(event or {})
    payload.setdefault("id", str(uuid.uuid4()))
    payload.setdefault("type", "event")
    payload.setdefault("ts", int(time.time() * 1000))
    payload.setdefault("payload", {})
    return payload


class EventHub:
    def __init__(self, station_id: Optional[str] = None) -> None:
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._station_id = station_id
        self._groups: Dict[str, set] = {
            "broadcast": set(),
        }

    @staticmethod
    def _group_name(station_id: Optional[str]) -> str:
        if not station_id:
            return "broadcast"
        return f"station-{station_id}"

    async def register(self, ws: web.WebSocketResponse, station_id: Optional[str]) -> str:
        group = self._group_name(station_id)
        self._groups.setdefault(group, set()).add(ws)
        return group

    async def unregister(self, ws: web.WebSocketResponse, group: str) -> None:
        clients = self._groups.get(group)
        if not clients:
            return
        clients.discard(ws)

    async def broadcast(self, event: Dict[str, Any], station_id: Optional[str] = None) -> None:
        normalized = _normalize_event(event)
        group = self._group_name(station_id or self._station_id)
        targets = [group]
        if group != "broadcast":
            targets.append("broadcast")

        for target in targets:
            for ws in list(self._groups.get(target, set())):
                if ws.closed:
                    continue
                await ws.send_json(normalized)

    def set_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    def publish(self, event: Dict[str, Any], station_id: Optional[str] = None) -> None:
        if not self._loop:
            return
        asyncio.run_coroutine_threadsafe(self.broadcast(event, station_id), self._loop)


def serial_port_paths() -> list:
    """Serial ports of this computer, as stable /dev/serial/by-id paths where there are any."""
    if not list_ports:
        return []
    by_id = {os.path.realpath(path): path for path in glob.glob("/dev/serial/by-id/*")}
    return [by_id.get(os.path.realpath(entry.device), entry.device) for entry in list_ports.comports()]


class SerialConnection:
    """
    Reads one serial port in its own thread. With `reopen` (a scanner from the configuration file)
    the port may be missing: it is opened as soon as it appears, and again after it was unplugged.
    """

    REOPEN_SECONDS = 3
    # Without a line end, a code is complete when nothing more comes for this long.
    READ_TIMEOUT = 0.1

    def __init__(
        self,
        path: str,
        baudrate: int,
        mode: str,
        hub: EventHub,
        agent_id: str,
        station_id: Optional[str],
        name: Optional[str] = None,
        feedback: Optional[Dict[str, str]] = None,
        reopen: bool = False,
    ) -> None:
        self.device_id = str(uuid.uuid4())
        self.port: Any = None
        self.path = path
        self.baudrate = baudrate
        self.mode = mode
        self.name = name
        self.feedback = feedback or {}
        self.reopen = reopen
        self.error: Optional[str] = None
        self.hub = hub
        self.agent_id = agent_id
        self.station_id = station_id
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    @property
    def connected(self) -> bool:
        return self.port is not None

    @property
    def finished(self) -> bool:
        """The port was lost and will not be opened again."""
        return not self.reopen and not self._thread.is_alive()

    def open(self) -> None:
        if not serial:
            raise RuntimeError("pyserial is not available")
        try:
            self.port = serial.Serial(self.path, baudrate=self.baudrate, timeout=self.READ_TIMEOUT)
        except Exception as exc:
            reason = {
                errno.ENOENT: "port not found, is it plugged in?",
                errno.EACCES: "permission denied, is the user in the dialout group?",
            }.get(getattr(exc, "errno", None), str(exc))
            raise RuntimeError(reason) from exc

    def start(self) -> None:
        self._thread.start()

    def close(self) -> None:
        self._stop.set()
        self._close_port()

    def write(self, data: bytes) -> None:
        port = self.port
        if port is None:
            raise RuntimeError(f"{self.path} is not connected")
        try:
            port.write(data)
        except Exception as exc:
            raise RuntimeError(str(exc)) from exc

    def describe(self) -> Dict[str, Any]:
        return {
            "deviceId": self.device_id,
            "name": self.name,
            "path": self.path,
            "baudrate": self.baudrate,
            "connected": self.connected,
            "error": self.error,
            "feedback": sorted(kind for kind, reply in self.feedback.items() if reply),
        }

    def _close_port(self) -> None:
        port, self.port = self.port, None
        if port is not None:
            try:
                port.close()
            except Exception:
                pass

    def _set_state(self, error: Optional[str]) -> None:
        """Report a change; a repeated failure of the same kind stays quiet."""
        if self._stop.is_set():
            return
        self.error = error
        label = f"{self.name} ({self.path})" if self.name else self.path
        print(f"Scanner {label}: {error or 'connected'}", flush=True)
        self._publish("scanner.state", self.describe())

    def _publish(self, event_type: str, payload: Dict[str, Any]) -> None:
        self.hub.publish(
            {"type": event_type, "deviceId": self.device_id, "payload": payload},
            station_id=self.station_id,
        )

    def _run(self) -> None:
        if self.port is not None:
            self._read_until_lost()
        while self.reopen and not self._stop.is_set():
            try:
                self.open()
            except RuntimeError as exc:
                if self.error != str(exc):
                    self._set_state(str(exc))
            else:
                if self._stop.is_set():
                    self._close_port()
                    return
                self._set_state(None)
                self._read_until_lost()
            self._stop.wait(self.REOPEN_SECONDS)

    def _read_until_lost(self) -> None:
        buffer = b""
        while not self._stop.is_set():
            port = self.port
            if port is None:
                return
            try:
                data = port.read(port.in_waiting or 1)
            except Exception:
                self._close_port()
                self._set_state("disconnected")
                return
            if not data:
                if buffer:
                    self._emit(buffer)
                    buffer = b""
                continue
            # Scanners end a code with CR, LF or both.
            *lines, buffer = (buffer + data).replace(b"\r", b"\n").split(b"\n")
            for line in lines:
                if line:
                    self._emit(line)

    def _emit(self, data: bytes) -> None:
        ts = int(time.time() * 1000)
        source = f"agent:{self.agent_id}:serial:{self.path}"
        self._publish(
            "serial.data", {"bytesBase64": base64.b64encode(data).decode("ascii"), "ts": ts, "source": source}
        )
        text = data.decode("utf-8", errors="replace").strip()
        if self.mode == "scanner" and text:
            self._publish("scanner.data", {"text": text, "ts": ts, "source": source})


class SerialManager:
    def __init__(self, hub: EventHub, config: AgentConfig) -> None:
        self._hub = hub
        self._config = config
        self._connections: Dict[str, SerialConnection] = {}

    def _add(self, **kwargs: Any) -> SerialConnection:
        return SerialConnection(
            hub=self._hub, agent_id=self._config.agent_id, station_id=self._config.station_id, **kwargs
        )

    def start_configured(self) -> None:
        for scanner in self._config.scanners:
            connection = self._add(
                path=scanner.port,
                baudrate=scanner.baudrate,
                mode="scanner",
                name=scanner.name,
                feedback=scanner.feedback,
                reopen=True,
            )
            self._connections[connection.device_id] = connection
            connection.start()

    def close_all(self) -> None:
        for connection in self._connections.values():
            connection.close()
        self._connections.clear()

    def scanners(self) -> list:
        return [
            connection.describe()
            for connection in self._connections.values()
            if connection.mode == "scanner" and not connection.finished
        ]

    def list_ports(self) -> list:
        if not list_ports:
            return []
        ports = []
        for entry in list_ports.comports():
            ports.append(
                {
                    "path": entry.device,
                    "description": entry.description,
                    "hwid": entry.hwid,
                    "manufacturer": entry.manufacturer,
                    "serialNumber": entry.serial_number,
                }
            )
        return ports

    def open_port(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        path = payload.get("path")
        if not path:
            raise ValueError("Missing serial path")
        # A second reader on the same port would steal parts of the codes.
        for connection in self._connections.values():
            if not connection.finished and os.path.realpath(connection.path) == os.path.realpath(path):
                raise ValueError(f"{path} is already open")

        connection = self._add(
            path=path, baudrate=int(payload.get("baudrate", 9600)), mode=payload.get("mode", "scanner")
        )
        connection.open()
        self._connections = {
            device_id: other for device_id, other in self._connections.items() if not other.finished
        }
        self._connections[connection.device_id] = connection
        connection.start()
        return {
            "deviceId": connection.device_id,
            "path": path,
            "baudrate": connection.baudrate,
            "mode": connection.mode,
        }

    def _get(self, payload: Dict[str, Any]) -> SerialConnection:
        device_id = payload.get("deviceId")
        if not device_id:
            raise ValueError("Missing deviceId")
        connection = self._connections.get(device_id)
        if not connection:
            raise ValueError("Unknown deviceId")
        return connection

    def write(self, payload: Dict[str, Any]) -> None:
        connection = self._get(payload)
        if payload.get("dataBase64"):
            data = base64.b64decode(payload["dataBase64"])
        else:
            text = payload.get("text", "")
            if payload.get("appendNewline", False):
                text += "\n"
            data = text.encode(payload.get("encoding", "utf-8"))
        connection.write(data)

    def feedback(self, payload: Dict[str, Any]) -> bool:
        """Send the configured good / bad reply; False when the scanner has none."""
        connection = self._get(payload)
        result = payload.get("result")
        if result not in {"good", "bad"}:
            raise ValueError("result must be good or bad")
        data = decode_feedback(connection.feedback.get(result, ""))
        if not data:
            return False
        connection.write(data)
        return True

    def close(self, payload: Dict[str, Any]) -> None:
        connection = self._get(payload)
        del self._connections[connection.device_id]
        connection.close()


class PrintManager:
    def __init__(self, hub: EventHub, agent_id: str, station_id: Optional[str]) -> None:
        self._hub = hub
        self._agent_id = agent_id
        self._station_id = station_id

    def list_printers(self) -> list:
        if not cups:
            return []
        conn = cups.Connection()
        printers = conn.getPrinters() or {}
        default_printer = None
        try:
            default_printer = conn.getDefault()
        except Exception:
            default_printer = None

        result = []
        for name, meta in printers.items():
            result.append(
                {
                    "name": name,
                    "info": meta.get("printer-info"),
                    "location": meta.get("printer-location"),
                    "isDefault": name == default_printer,
                }
            )
        return result

    async def submit_job(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        if not cups:
            raise RuntimeError("pycups is not available")

        printer = payload.get("printer")
        if not printer:
            raise ValueError("Missing printer")

        file_bytes = None
        if payload.get("dataBase64"):
            file_bytes = base64.b64decode(payload["dataBase64"])
        elif payload.get("fileUrl"):
            file_bytes = await self._fetch_file(payload["fileUrl"], payload.get("headers"))
        else:
            raise ValueError("Missing dataBase64 or fileUrl")

        options = payload.get("options") or {}
        if payload.get("format") == "raw":
            options["raw"] = "true"

        job_name = payload.get("title") or f"NextIntranet {int(time.time())}"

        with tempfile.NamedTemporaryFile(delete=False, suffix=".bin") as temp:
            temp.write(file_bytes)
            temp_path = temp.name

        conn = cups.Connection()
        try:
            job_id = conn.printFile(printer, temp_path, job_name, options)
        finally:
            try:
                os.unlink(temp_path)
            except OSError:
                pass

        self._hub.publish(
            {
                "type": "print.job",
                "payload": {
                    "jobId": str(job_id),
                    "state": "submitted",
                    "ts": int(time.time() * 1000),
                },
            },
            station_id=self._station_id,
        )

        return {"jobId": str(job_id)}

    async def _fetch_file(self, url: str, headers: Optional[Dict[str, str]]) -> bytes:
        async with ClientSession() as session:
            async with session.get(url, headers=headers or {}) as response:
                if response.status >= 400:
                    raise ValueError(f"Failed to fetch file: {response.status}")
                return await response.read()


def _extract_token_from_request(request: web.Request) -> Optional[str]:
    token = request.headers.get("X-Agent-Token")
    if token:
        return token
    auth = request.headers.get("Authorization", "")
    if auth.startswith("Agent "):
        return auth.split(" ", 1)[1]
    return None


def _authorize_request(request: web.Request, config: AgentConfig) -> bool:
    if not config.token:
        return True
    return _extract_token_from_request(request) == config.token


def _authorize_ws(request: web.Request, config: AgentConfig) -> bool:
    if not config.token:
        return True
    token = request.query.get("token")
    if token == config.token:
        return True
    auth = request.headers.get("Authorization", "")
    if auth.startswith("Agent ") and auth.split(" ", 1)[1] == config.token:
        return True
    return False


def _origin_allowed(origin: Optional[str], config: AgentConfig) -> bool:
    if not origin:
        return True
    if not config.allowed_origins:
        return False
    return origin in config.allowed_origins


def _capabilities() -> Dict[str, bool]:
    return {"serial": serial is not None, "scanner": serial is not None, "print": cups is not None}


async def _handle_welcome(request: web.Request) -> web.Response:
    """Shown without the token, so it must not contain anything secret."""
    config: AgentConfig = request.app["config"]
    printers, printers_error = [], None if cups else "Printing is not available: pycups is not installed."
    try:
        printers = request.app["print_manager"].list_printers()
    except RuntimeError as exc:
        printers_error = f"CUPS is not available: {exc}"
    available = _capabilities()
    page = render_welcome(
        name=config.agent_id,
        version=__version__,
        capabilities={
            "Barcode scanners": available["scanner"],
            "Serial ports": available["serial"],
            "Printing": available["print"],
        },
        scanners=request.app["serial_manager"].scanners(),
        printers=printers,
        printers_error=printers_error,
        default_printer=config.printing.default_printer,
        origins=sorted(config.allowed_origins),
        has_token=bool(config.token),
    )
    return web.Response(text=page, content_type="text/html", headers={"Cache-Control": "no-store"})


async def _handle_status(request: web.Request) -> web.Response:
    config: AgentConfig = request.app["config"]
    start_ts: float = request.app["start_ts"]
    payload = {
        "agentId": config.agent_id,
        "version": __version__,
        "capabilities": [name for name, available in _capabilities().items() if available],
        "stationId": config.station_id,
        "scanners": request.app["serial_manager"].scanners(),
        "print": {
            "defaultPrinter": config.printing.default_printer,
            "format": config.printing.format,
            "options": config.printing.options,
        },
        "uptimeSec": int(time.time() - start_ts),
        "ts": int(time.time() * 1000),
    }
    return web.json_response(payload)


async def _handle_serial_ports(request: web.Request) -> web.Response:
    manager: SerialManager = request.app["serial_manager"]
    return web.json_response(manager.list_ports())


async def _handle_serial_open(request: web.Request) -> web.Response:
    manager: SerialManager = request.app["serial_manager"]
    payload = await request.json()
    try:
        data = manager.open_port(payload)
    except (ValueError, RuntimeError) as exc:
        return web.json_response({"error": str(exc)}, status=400)
    return web.json_response(data)


async def _handle_serial_write(request: web.Request) -> web.Response:
    manager: SerialManager = request.app["serial_manager"]
    payload = await request.json()
    try:
        manager.write(payload)
    except (ValueError, RuntimeError) as exc:
        return web.json_response({"error": str(exc)}, status=400)
    return web.json_response({"ok": True})


async def _handle_serial_close(request: web.Request) -> web.Response:
    manager: SerialManager = request.app["serial_manager"]
    payload = await request.json()
    try:
        manager.close(payload)
    except (ValueError, RuntimeError) as exc:
        return web.json_response({"error": str(exc)}, status=400)
    return web.json_response({"ok": True})


async def _handle_scanner_feedback(request: web.Request) -> web.Response:
    manager: SerialManager = request.app["serial_manager"]
    payload = await request.json()
    try:
        sent = manager.feedback(payload)
    except (ValueError, RuntimeError) as exc:
        return web.json_response({"error": str(exc)}, status=400)
    return web.json_response({"sent": sent})


async def _handle_printers(request: web.Request) -> web.Response:
    manager: PrintManager = request.app["print_manager"]
    try:
        return web.json_response(manager.list_printers())
    except RuntimeError as exc:
        # pycups raises RuntimeError when the CUPS service is not reachable.
        return web.json_response({"error": f"CUPS is not available: {exc}"}, status=503)


async def _handle_print_job(request: web.Request) -> web.Response:
    manager: PrintManager = request.app["print_manager"]
    payload = await request.json()
    try:
        result = await manager.submit_job(payload)
    except (ValueError, RuntimeError) as exc:
        return web.json_response({"error": str(exc)}, status=400)
    return web.json_response(result)


async def _handle_ws_events(request: web.Request) -> web.StreamResponse:
    config: AgentConfig = request.app["config"]
    if not _authorize_ws(request, config):
        return web.Response(status=401)

    origin = request.headers.get("Origin")
    if not _origin_allowed(origin, config):
        return web.Response(status=403)

    hub: EventHub = request.app["event_hub"]
    ws = web.WebSocketResponse()
    await ws.prepare(request)

    group = await hub.register(ws, None)

    async for msg in ws:
        if msg.type != WSMsgType.TEXT:
            continue
        try:
            payload = json.loads(msg.data)
        except json.JSONDecodeError:
            continue
        station_id = payload.get("stationId") or config.station_id
        await hub.broadcast(payload, station_id=station_id)

    await hub.unregister(ws, group)
    return ws


async def _handle_ws_station(request: web.Request) -> web.StreamResponse:
    config: AgentConfig = request.app["config"]
    if not _authorize_ws(request, config):
        return web.Response(status=401)

    origin = request.headers.get("Origin")
    if not _origin_allowed(origin, config):
        return web.Response(status=403)

    hub: EventHub = request.app["event_hub"]
    station_id = request.match_info.get("station_id")

    ws = web.WebSocketResponse()
    await ws.prepare(request)

    group = await hub.register(ws, station_id)

    async for msg in ws:
        if msg.type != WSMsgType.TEXT:
            continue
        try:
            payload = json.loads(msg.data)
        except json.JSONDecodeError:
            continue
        await hub.broadcast(payload, station_id=station_id)

    await hub.unregister(ws, group)
    return ws


def _make_cors_middleware(config: AgentConfig):
    @web.middleware
    async def cors_middleware(request: web.Request, handler):
        if request.method == "OPTIONS":
            response = web.Response(status=204)
        else:
            response = await handler(request)

        origin = request.headers.get("Origin")
        if _origin_allowed(origin, config) and origin:
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Vary"] = "Origin"
            response.headers["Access-Control-Allow-Headers"] = (
                "Content-Type, X-Agent-Token, Authorization"
            )
            response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"

        return response

    return cors_middleware


def _make_auth_middleware(config: AgentConfig):
    @web.middleware
    async def auth_middleware(request: web.Request, handler):
        if request.path == "/" or request.path.startswith("/ws/"):
            return await handler(request)
        if not _authorize_request(request, config):
            return web.json_response({"error": "Unauthorized"}, status=401)
        return await handler(request)

    return auth_middleware


def create_app(config: Optional[AgentConfig] = None) -> web.Application:
    config = config or load_config()
    hub = EventHub(station_id=config.station_id)

    app = web.Application(middlewares=[_make_cors_middleware(config), _make_auth_middleware(config)])
    app["config"] = config
    app["event_hub"] = hub
    app["serial_manager"] = SerialManager(hub, config)
    app["print_manager"] = PrintManager(hub, config.agent_id, config.station_id)
    app["start_ts"] = time.time()

    app.router.add_get("/", _handle_welcome)
    app.router.add_get("/v1/status", _handle_status)
    app.router.add_get("/v1/serial/ports", _handle_serial_ports)
    app.router.add_post("/v1/serial/open", _handle_serial_open)
    app.router.add_post("/v1/serial/write", _handle_serial_write)
    app.router.add_post("/v1/serial/close", _handle_serial_close)
    app.router.add_post("/v1/scanner/feedback", _handle_scanner_feedback)
    app.router.add_get("/v1/print/printers", _handle_printers)
    app.router.add_post("/v1/print/job", _handle_print_job)

    app.router.add_get("/ws/events/", _handle_ws_events)
    app.router.add_get("/ws/station/{station_id}/", _handle_ws_station)

    async def _on_startup(app: web.Application) -> None:
        hub.set_loop(asyncio.get_running_loop())
        app["serial_manager"].start_configured()

    async def _on_cleanup(app: web.Application) -> None:
        app["serial_manager"].close_all()

    app.on_startup.append(_on_startup)
    app.on_cleanup.append(_on_cleanup)

    return app


def run(config: AgentConfig) -> None:
    if config.path:
        print(f"Settings: {config.path}")
    if not config.allowed_origins:
        print("Warning: no allowed origins set; browsers will not be able to connect.")
    if not config.token:
        print("Warning: no token set; anyone on the network can use this station.")
    if not cups:
        print("Note: pycups is not available, printing is disabled.")
    web.run_app(create_app(config), host=config.host, port=config.port)
