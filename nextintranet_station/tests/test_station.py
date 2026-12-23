import asyncio
import os
import pty
import tempfile
import tty
import unittest
from pathlib import Path
from unittest import mock

from aiohttp.test_utils import TestClient, TestServer

from nextintranet_station.cli import _parser, _print_unit
from nextintranet_station.config import EXAMPLE_CONFIG, ConfigError, load_config, parse_config
from nextintranet_station.feedback import decode_feedback
from nextintranet_station.server import SerialConnection, create_app

HEADERS = {"X-Agent-Token": "secret"}


class ConfigTest(unittest.TestCase):
    def test_file(self):
        config = parse_config(
            """
            token = "t"
            origins = ["https://a.example/", "https://b.example"]
            port = 9200
            [[scanner]]
            port = "/dev/ttyACM0"
            feedback = { good = '\\e1,' }
            [[scanner]]
            port = "/dev/ttyACM1"
            baudrate = 115200
            [print]
            default_printer = "TSC"
            options = { media = "x" }
            """
        )
        self.assertEqual(config.allowed_origins, {"https://a.example", "https://b.example"})
        self.assertEqual((config.port, config.host), (9200, "0.0.0.0"))
        self.assertEqual([s.baudrate for s in config.scanners], [9600, 115200])
        self.assertEqual(config.scanners[0].feedback, {"good": "\\e1,"})
        self.assertEqual(config.printing.default_printer, "TSC")

    def test_mistakes_are_explained(self):
        for text, message in (
            ('tokn = "x"', "unknown setting 'tokn'"),
            ('port = "9101"', "must be a number"),
            ("[[scanner]]\nbaudrate = 9600", "'port' is missing"),
            ('[scanner]\nport = "x"', "must be a list"),
            ('[[scanner]]\nport = "x"\n[[scanner]]\nport = "x"', "same port"),
            ('[print]\nformat = "png"', "'format'"),
            ("token = ", "Invalid value"),
        ):
            with self.subTest(text), self.assertRaisesRegex(ConfigError, message):
                parse_config(text)

    def test_example_is_valid_also_uncommented(self):
        text = EXAMPLE_CONFIG.format(token="t", ports="#   (none found)")
        self.assertEqual(parse_config(text).token, "t")
        start = text.index("# [[scanner]]")
        section = "\n".join(line[2:] for line in text[start:].splitlines() if not line.startswith("# Print"))
        config = parse_config(text[:start] + section)
        self.assertEqual(config.scanners[0].feedback["good"], "\\e1,\\e7,")
        self.assertEqual(config.printing.format, "pdf")

    def test_environment_overrides_file(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "station.toml"
            path.write_text('token = "file"\nport = 9200\n')
            with mock.patch.dict(os.environ, {"NEXT_AGENT_TOKEN": "env"}, clear=True):
                config = load_config(str(path))
        self.assertEqual((config.token, config.port, config.path), ("env", 9200, path))

    def test_missing_file(self):
        with self.assertRaisesRegex(ConfigError, "Cannot read"):
            load_config("/nonexistent/station.toml")

    def test_unit_points_to_file_without_token(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "station.toml"
            path.write_text('token = "file-token"')
            with mock.patch("builtins.print") as output:
                _print_unit(_parser().parse_args(["systemd-unit", "--config", str(path)]))
        unit = output.call_args[0][0]
        self.assertIn(f"run --config {path}", unit)
        self.assertNotIn("file-token", unit)


class FeedbackTest(unittest.TestCase):
    def test_escapes(self):
        self.assertEqual(decode_feedback(r"\e1,\x06\r\\n\q"), b"\x1b1,\x06\r\\n\\q")


class ScannerTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.link = Path(folder.name) / "scanner"
        self.masters = []
        self.addCleanup(lambda: [os.close(fd) for fd in self.masters])
        patcher = mock.patch.object(SerialConnection, "REOPEN_SECONDS", 0.05)
        patcher.start()
        self.addCleanup(patcher.stop)

        config = parse_config(
            f"""
            token = "secret"
            [[scanner]]
            port = "{self.link}"
            name = "Table"
            feedback = {{ good = '\\x06' }}
            """
        )
        self.client = TestClient(TestServer(create_app(config)))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.ws = await self.client.ws_connect("/ws/events/?token=secret")

    def plug(self):
        master, slave = pty.openpty()
        tty.setraw(slave)
        self.link.unlink(missing_ok=True)
        self.link.symlink_to(os.ttyname(slave))
        self.masters.append(master)
        self.addCleanup(os.close, slave)
        return master

    async def event(self, event_type, **payload):
        while True:
            event = await asyncio.wait_for(self.ws.receive_json(), 3)
            if event["type"] == event_type and all(event["payload"].get(k) == v for k, v in payload.items()):
                return event

    async def scanner(self):
        response = await self.client.get("/v1/status", headers=HEADERS)
        return (await response.json())["scanners"][0]

    async def test_welcome_page(self):
        response = await self.client.get("/")
        page = await response.text()
        self.assertEqual(response.status, 200)
        self.assertIn("station-local", page)
        self.assertIn("Barcode scanners", page)
        self.assertIn("Table", page)
        self.assertNotIn("secret", page)
        self.assertEqual((await self.client.get("/v1/status")).status, 401)

    async def test_opens_reads_answers_and_reconnects(self):
        await asyncio.sleep(0.1)
        state = await self.scanner()
        self.assertFalse(state["connected"])
        self.assertTrue(state["error"])

        master = self.plug()
        await self.event("scanner.state", connected=True)
        self.assertEqual((await self.scanner())["feedback"], ["good"])

        # Line ends of all kinds, two codes at once, and a code without any.
        for data, codes in ((b"A1\r\nA2\r", ["A1", "A2"]), (b"B\n", ["B"]), (b"C", ["C"])):
            os.write(master, data)
            for code in codes:
                event = await self.event("scanner.data")
                self.assertEqual(event["payload"]["text"], code)

        device = event["deviceId"]
        for result, sent in (("good", True), ("bad", False)):
            response = await self.client.post(
                "/v1/scanner/feedback", json={"deviceId": device, "result": result}, headers=HEADERS
            )
            self.assertEqual(await response.json(), {"sent": sent})
        self.assertEqual(os.read(master, 10), b"\x06")

        response = await self.client.post("/v1/serial/open", json={"path": str(self.link)}, headers=HEADERS)
        self.assertEqual(response.status, 400)

        os.close(self.masters.pop())
        self.link.unlink()
        await self.event("scanner.state", connected=False)
        master = self.plug()
        event = await self.event("scanner.state", connected=True)
        self.assertEqual(event["deviceId"], device)
        os.write(master, b"D\r")
        self.assertEqual((await self.event("scanner.data"))["payload"]["text"], "D")


if __name__ == "__main__":
    unittest.main()
