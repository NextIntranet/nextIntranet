import tempfile
from types import SimpleNamespace
from unittest import mock

from django.contrib.auth import get_user_model
from rest_framework.exceptions import PermissionDenied
from django.test import TestCase, override_settings

from nextintranet_backend.models.serviceToken import ServiceToken

from .ibom_bridge import _DETECTION_MARKER, inject_ni_bridge
from .mcp_tools import ProductionWriteToolset
from .models import Production, ProductionFolder, Template

NETLIST = b"""<?xml version="1.0"?>
<export version="E"><components>
  <comp ref="R1"><value>10k</value><footprint>R_0603</footprint></comp>
  <comp ref="R2"><value>10k</value><footprint>R_0603</footprint></comp>
  <comp ref="C1"><value>100n</value><footprint>C_0603</footprint></comp>
</components></export>"""
IBOM = "<!DOCTYPE html><html><head></head><body>board</body></html>"
FETCH = "nextintranet_production.views.production._fetch_https_bytes"
_FS = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
}


@override_settings(MEDIA_ROOT=tempfile.mkdtemp(prefix="ni-mcp-import-"), STORAGES=_FS)
class McpImportFromUrlTests(TestCase):
    """Netlist and iBOM are downloaded by the server from an HTTPS link, not sent through MCP."""

    def setUp(self):
        self.user = get_user_model().objects.create_user(email="u@example.com", username="u", password="x")
        product = Production.objects.create(name="Board", folder=ProductionFolder.objects.create(name="F"))
        self.bom = Template.objects.create(production=product, name="Rev A")

    def toolset(self, scope="mcp:write"):
        token = ServiceToken(scopes=[scope], created_by=self.user)
        return ProductionWriteToolset(request=SimpleNamespace(auth=token))

    def test_netlist_import_creates_lines_and_a_working_copy(self):
        with mock.patch(FETCH, return_value=(NETLIST, "application/xml")) as fetch:
            result = self.toolset().import_bom_netlist_from_url(str(self.bom.id), "https://example.com/board.xml")

        fetch.assert_called_once_with("https://example.com/board.xml")
        self.assertTrue(result["changed"])
        self.assertEqual(result["series_kind"], "template")
        self.assertIsNotNone(result["working_copy_id"])
        self.bom.refresh_from_db()
        self.assertEqual(self.bom.source_url, "https://example.com/board.xml")
        refs = sorted(r for line in self.bom.components.all() for r in line.refs)
        self.assertEqual(refs, ["C1", "R1", "R2"])

    def test_same_netlist_again_changes_nothing(self):
        with mock.patch(FETCH, return_value=(NETLIST, "application/xml")):
            self.toolset().import_bom_netlist_from_url(str(self.bom.id), "https://example.com/board.xml")
            again = self.toolset().import_bom_netlist_from_url(
                str(self.bom.id), "https://example.com/board.xml", mode="replace"
            )

        self.assertFalse(again["changed"])

    def test_netlist_needs_https_and_write_scope(self):
        with self.assertRaises(ValueError):
            self.toolset().import_bom_netlist_from_url(str(self.bom.id), "http://example.com/board.xml")
        with self.assertRaises(PermissionDenied):
            self.toolset("mcp:read").import_bom_netlist_from_url(str(self.bom.id), "https://example.com/b.xml")

    def test_ibom_is_stored_without_the_bridge(self):
        with mock.patch(FETCH, return_value=(inject_ni_bridge(IBOM).encode(), "text/html")):
            result = self.toolset().set_bom_ibom_from_url(str(self.bom.id), "https://example.com/out/ibom")

        self.bom.refresh_from_db()
        self.assertEqual(result["ibom_url"], "https://example.com/out/ibom")
        self.assertTrue(self.bom.ibom_file.name.endswith(".html"))
        with self.bom.ibom_file.open("rb") as fh:
            stored = fh.read().decode()
        self.assertIn("board", stored)
        self.assertNotIn(_DETECTION_MARKER, stored)

    def test_ibom_url_must_return_html(self):
        with mock.patch(FETCH, return_value=(b"PK\x03\x04", "application/zip")):
            with self.assertRaisesMessage(ValueError, "did not return an HTML document"):
                self.toolset().set_bom_ibom_from_url(str(self.bom.id), "https://example.com/ibom.zip")
        self.bom.refresh_from_db()
        self.assertFalse(self.bom.ibom_file)
