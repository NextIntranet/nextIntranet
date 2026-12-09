import tempfile

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from .ibom_bridge import _BLOCK_START, _DETECTION_MARKER, inject_ni_bridge
from .models import Production, ProductionFolder, Template, TemplateComponent

User = get_user_model()

IBOM = "<html><head></head><body><div id='bomdiv'></div></body></html>"
_MEDIA = tempfile.mkdtemp(prefix="ni-ibom-test-")
_FS_STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
}


@override_settings(MEDIA_ROOT=_MEDIA, STORAGES=_FS_STORAGES)
class IbomViewTests(TestCase):
    """The bridge is injected when the iBOM page is opened, not baked into the stored file."""

    def setUp(self):
        self.user = User.objects.create_user(email="user@example.com", username="user", password="x")
        self.token = str(RefreshToken.for_user(self.user).access_token)
        self.client = APIClient()
        product = Production.objects.create(name="Board", folder=ProductionFolder.objects.create(name="F"))
        self.bom = Template.objects.create(production=product, name="Series 1", qty_planned=2)

    def upload(self, html=IBOM):
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {self.token}")
        response = self.client.post(
            f"/api/v1/production/templates/{self.bom.id}/ibom/",
            {"ibom_file": SimpleUploadedFile("board.html", html.encode(), content_type="text/html")},
            format="multipart",
        )
        self.client.credentials()
        self.assertEqual(response.status_code, 200, response.content)
        self.bom.refresh_from_db()

    def view_url(self, token=None):
        url = f"/api/v1/production/templates/{self.bom.id}/ibom-view/"
        return f"{url}?token={token}&template_id={self.bom.id}" if token else url

    def test_upload_is_stored_without_the_bridge(self):
        self.upload(inject_ni_bridge(IBOM))  # an old, already bridged file

        with self.bom.ibom_file.open("rb") as fh:
            stored = fh.read().decode()
        self.assertNotIn(_DETECTION_MARKER, stored)

    def test_view_injects_the_current_bridge_once(self):
        self.upload(inject_ni_bridge(IBOM))

        response = self.client.get(self.view_url(self.token))

        self.assertEqual(response.status_code, 200)
        self.assertTrue(response["Content-Type"].startswith("text/html"))
        body = response.content.decode()
        self.assertEqual(body.count(_BLOCK_START), 1)
        self.assertEqual(body, inject_ni_bridge(IBOM))
        self.assertEqual(response["X-Frame-Options"], "SAMEORIGIN")
        self.assertEqual(response["Cache-Control"], "no-store")
        self.assertEqual(response["Referrer-Policy"], "no-referrer")

    def test_view_requires_a_valid_token(self):
        self.upload()

        self.assertEqual(self.client.get(self.view_url()).status_code, 401)
        self.assertEqual(self.client.get(self.view_url("not-a-jwt")).status_code, 401)

    def test_view_without_a_stored_file_is_404(self):
        self.assertEqual(self.client.get(self.view_url(self.token)).status_code, 404)

    def test_query_token_is_not_accepted_by_other_endpoints(self):
        response = self.client.get(f"/api/v1/production/templates/{self.bom.id}/?token={self.token}")

        self.assertEqual(response.status_code, 401)


class IbomStateHeaderTests(TestCase):
    """ibom-state carries the series as NextIntranet has it, for the iBOM page header."""

    def setUp(self):
        self.user = User.objects.create_user(email="user@example.com", username="user", password="x")
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {RefreshToken.for_user(self.user).access_token}")
        product = Production.objects.create(name="Detector", folder=ProductionFolder.objects.create(name="F"))
        self.bom = Template.objects.create(
            production=product, name="Series 3", version="v1.2", qty_planned=2, status="in_progress"
        )

    def line(self, refs, **kwargs):
        return TemplateComponent.objects.create(
            template=self.bom, refs=refs, qty_per_board=len(refs), **kwargs
        )

    def test_header_has_series_data_and_progress_of_fitted_lines(self):
        self.line(["R1", "R2"], sourced_total=4, placed_total=1)
        self.line(["C1"], sourced_total=5, placed_total=0)  # over-sourced: counts only what it needs
        self.line(["D1"], dnp=True, sourced_total=2)  # not fitted: left out

        response = self.client.get(f"/api/v1/production/templates/{self.bom.id}/ibom-state/")

        self.assertEqual(response.status_code, 200)
        header = response.json()["header"]
        self.assertEqual(header["production"], "Detector")
        self.assertEqual(header["series"], "Series 3")
        self.assertEqual(header["version"], "v1.2")
        self.assertEqual(header["status"], "in_progress")
        self.assertEqual(header["status_label"], "In progress")
        self.assertEqual(header["qty_planned"], 2)
        self.assertIsNone(header["planned_date"])
        self.assertEqual(header["parts_needed"], 6.0)
        self.assertEqual(header["parts_sourced"], 6.0)
        self.assertEqual(header["parts_placed"], 1.0)
