import io
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from PIL import Image
from django.test import TestCase, override_settings
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from nextintranet_warehouse.models.component import Component, Packet, StockOperation
from nextintranet_warehouse.models.warehouse import Warehouse

from .models import (
    AssemblyGuide,
    AssemblyGuideFile,
    AssemblyRun,
    Production,
    ProductionFolder,
    ProductionOutput,
    Template,
    TemplateComponent,
    TemplateComponentScan,
)
from .services import assembly as svc

GUIDE = """Printed enclosure, two halves.

## Print check
Check the parts for stringing.

```
## not a step (inside a code block)
```

## Assemble
Take {{part:%(screw)s qty=4}} and {{part:%(insert)s qty=2.5}}.
![Bottom half](file:bottom.stl)

## Label
Stick {{part:unknown-thing}} on the back.
"""


class AssemblyTestBase(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user(username="maker", password="x")
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {RefreshToken.for_user(self.user).access_token}")

        self.store = Warehouse.objects.create(name="Store", is_warehouse=True)
        self.shelf = Warehouse.objects.create(name="Shelf", parent=self.store, can_store_items=True)

        self.screw = Component.objects.create(name="M3 screw")
        self.insert = Component.objects.create(name="Heat insert", unit_type="float")
        self.box = Component.objects.create(name="Finished box")
        self.screw_packet = self._stock(self.screw, 100, 0.5)
        self.insert_packet = self._stock(self.insert, 50, 2.0)

        folder = ProductionFolder.objects.create(name="Folder")
        self.product = Production.objects.create(
            name="Box", kind="assembly", folder=folder, component_reference=self.box
        )
        self.guide = AssemblyGuide.objects.create(
            production=self.product,
            name="Box assembly",
            content=GUIDE % {"screw": self.screw.id, "insert": self.insert.id},
        )

    def _stock(self, component, qty, price):
        packet = Packet.objects.create(component=component, location=self.shelf)
        StockOperation.objects.create(
            packet=packet, operation_type="buy", quantity=qty, unit_price=price, relative_quantity=True
        )
        packet.refresh_from_db()
        return packet


class GuideParsingTests(AssemblyTestBase):
    def test_steps_parts_and_warnings(self):
        intro, steps, warnings = svc.parse_guide(self.guide.content)
        self.assertEqual(intro, "Printed enclosure, two halves.")
        self.assertEqual([s["title"] for s in steps], ["Print check", "Assemble", "Label"])
        self.assertEqual(
            [(p["component"], p["qty"]) for p in steps[1]["parts"]], [(self.screw, 4), (self.insert, Decimal("2.5"))]
        )
        self.assertIn("not a step", steps[0]["body"])
        self.assertEqual(len(warnings), 1)
        self.assertIn("unknown-thing", warnings[0])

    def test_preview_materials_and_missing_files(self):
        preview = svc.guide_preview(self.guide.content, 30, set())
        materials = {row["component_name"]: row for row in preview["materials"]}
        self.assertEqual(materials["M3 screw"]["qty_total"], 120)
        self.assertEqual(materials["M3 screw"]["missing"], 20)
        self.assertEqual(materials["Heat insert"]["missing"], 25)
        self.assertTrue(any("bottom.stl" in w for w in preview["warnings"]))

    def test_name_resolves_part(self):
        _, steps, _ = svc.parse_guide("## One\n{{part:M3 screw qty=2}} and {{ part: Heat insert }}")
        self.assertEqual(
            [(p["ref"], p["component"], p["qty"]) for p in steps[0]["parts"]],
            [("M3 screw", self.screw, 2), ("Heat insert", self.insert, 1)],
        )
        _, steps, _ = svc.parse_guide(f"## One\n{{{{part:{self.screw_packet.id}}}}}")
        self.assertEqual(steps[0]["parts"][0]["component"], self.screw)


class AssemblyRunTests(AssemblyTestBase):
    def _start(self, qty=3):
        response = self.client.post(
            f"/api/v1/production/assembly-guides/{self.guide.id}/start-run/", {"qty": qty}, format="json"
        )
        self.assertEqual(response.status_code, 201, response.content)
        return response.json()

    def test_full_run_consumes_parts_and_stocks_product(self):
        run = self._start(qty=3)
        self.assertEqual(len(run["steps"]), 3)
        assemble = run["steps"][1]
        self.assertEqual([p["qty_required"] for p in assemble["parts"]], [12.0, 7.5])

        # Edits to the guide do not change a run that has started.
        self.guide.content = "## Something else"
        self.guide.save()

        response = self.client.post(f"/api/v1/production/assembly-steps/{assemble['id']}/complete/", {}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        self.screw_packet.refresh_from_db()
        self.insert_packet.refresh_from_db()
        self.assertEqual(self.screw_packet.count, Decimal("88"))
        self.assertEqual(self.insert_packet.count, Decimal("42.5"))
        self.assertEqual(AssemblyRun.objects.get(pk=run["id"]).status, "in_progress")

        # Reopening returns the parts.
        self.client.post(f"/api/v1/production/assembly-steps/{assemble['id']}/reopen/", {}, format="json")
        self.screw_packet.refresh_from_db()
        self.assertEqual(self.screw_packet.count, Decimal("100"))

        # Complete again, with one quantity overridden.
        insert_part = assemble["parts"][1]["id"]
        self.client.post(
            f"/api/v1/production/assembly-steps/{assemble['id']}/complete/",
            {"parts": {insert_part: {"qty": 8}}},
            format="json",
        )
        self.insert_packet.refresh_from_db()
        self.assertEqual(self.insert_packet.count, Decimal("42"))

        # The unresolved label part books nothing; skip the print check.
        self.client.post(f"/api/v1/production/assembly-steps/{run['steps'][0]['id']}/skip/", {}, format="json")
        self.client.post(f"/api/v1/production/assembly-steps/{run['steps'][2]['id']}/complete/", {}, format="json")

        response = self.client.post(
            f"/api/v1/production/assembly-runs/{run['id']}/finish/",
            {"location": str(self.shelf.id), "quantity": 3},
            format="json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        data = response.json()
        self.assertEqual(data["status"], "finished")
        self.assertEqual(len(data["outputs"]), 1)
        output = ProductionOutput.objects.get()
        self.assertEqual(output.component, self.box)
        self.assertEqual(output.packet.count, Decimal("3"))
        # 12 screws × 0.5 + 8 inserts × 2 = 22 for 3 boxes.
        self.assertAlmostEqual(output.unit_price, 22 / 3, places=3)

        # Closed: no more step changes.
        response = self.client.post(f"/api/v1/production/assembly-steps/{assemble['id']}/reopen/", {}, format="json")
        self.assertEqual(response.status_code, 409)

        # Take the output back, then the run can be reopened.
        self.assertEqual(self.client.post(f"/api/v1/production/assembly-runs/{run['id']}/reopen/").status_code, 409)
        self.client.post(f"/api/v1/production/outputs/{output.id}/revert/")
        output.packet.refresh_from_db()
        self.assertEqual(output.packet.count, Decimal("0"))
        self.assertEqual(self.client.post(f"/api/v1/production/assembly-runs/{run['id']}/reopen/").status_code, 200)

    def test_finish_needs_storage_location(self):
        run = self._start()
        response = self.client.post(
            f"/api/v1/production/assembly-runs/{run['id']}/finish/", {"location": str(self.store.id)}, format="json"
        )
        self.assertEqual(response.status_code, 400)
        response = self.client.post(f"/api/v1/production/assembly-runs/{run['id']}/finish/", {"stock": False}, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertFalse(ProductionOutput.objects.exists())

    def test_guide_with_runs_cannot_be_deleted_but_product_can(self):
        self._start()
        self.assertEqual(self.client.delete(f"/api/v1/production/assembly-guides/{self.guide.id}/").status_code, 409)
        self.product.delete()
        self.assertFalse(AssemblyRun.objects.exists())

    def test_guide_without_steps_cannot_start(self):
        self.guide.content = "Just text"
        self.guide.save()
        response = self.client.post(f"/api/v1/production/assembly-guides/{self.guide.id}/start-run/", {"qty": 1}, format="json")
        self.assertEqual(response.status_code, 400)

    @override_settings(STORAGES={
        "default": {"BACKEND": "django.core.files.storage.InMemoryStorage"},
        "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
    })
    def test_file_upload_names(self):
        url = f"/api/v1/production/assembly-guides/{self.guide.id}/files/"
        first = self.client.post(url, {"file": SimpleUploadedFile("bottom.stl", b"solid x\nendsolid x\n")}, format="multipart")
        self.assertEqual(first.status_code, 201, first.content)
        self.assertEqual(first.json()["kind"], "model")
        second = self.client.post(url, {"file": SimpleUploadedFile("bottom.stl", b"solid y")}, format="multipart")
        self.assertEqual(second.json()["name"], "bottom-2.stl")
        photo = self.client.post(url, {"file": SimpleUploadedFile("step 1.jpg", b"\xff\xd8", content_type="image/jpeg")}, format="multipart")
        self.assertEqual(photo.json()["name"], "step-1.jpg")
        self.assertEqual(photo.json()["kind"], "image")
        preview = self.client.post(
            "/api/v1/production/assembly-guides/preview/",
            {"content": self.guide.content, "guide": str(self.guide.id)},
            format="json",
        ).json()
        self.assertFalse(any("bottom.stl" in w for w in preview["warnings"]))

    @override_settings(STORAGES={
        "default": {"BACKEND": "django.core.files.storage.InMemoryStorage"},
        "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
    })
    def test_traveler_pdf(self):
        png = io.BytesIO()
        Image.new("RGB", (40, 30), "red").save(png, "PNG")
        self.guide.content += "\n![Photo](file:photo.png)\n- **bold** item\n"
        self.guide.save()
        for name, data in (("photo.png", png.getvalue()), ("bottom.stl", b"solid x")):
            AssemblyGuideFile.objects.create(guide=self.guide, name=name, file=SimpleUploadedFile(name, data))
        run = svc.create_run(self.guide, qty=2)
        response = self.client.get(f"/api/v1/production/assembly-runs/{run.id}/traveler/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Content-Type"], "application/pdf")
        self.assertTrue(b"".join(response.streaming_content).startswith(b"%PDF"))


class PcbOutputTests(AssemblyTestBase):
    def test_series_stocks_finished_boards(self):
        template = Template.objects.create(production=self.product, name="Run 1", qty_planned=2, status="finished")
        line = TemplateComponent.objects.create(template=template, component=self.screw, qty_per_board=2)
        scan = TemplateComponentScan.objects.create(
            template=template, template_component=line, mode="placed", barcode="x", qty=4
        )
        scan.stock_operation = StockOperation.objects.create(
            packet=self.screw_packet, operation_type="remove", quantity=-4, unit_price=0.5
        )
        scan.save()

        url = f"/api/v1/production/templates/{template.id}/stock-output/"
        response = self.client.post(url, {"location": str(self.shelf.id)}, format="json")
        self.assertEqual(response.status_code, 201, response.content)
        output = ProductionOutput.objects.get()
        self.assertEqual(output.template, template)
        self.assertEqual(output.quantity, Decimal("2"))
        self.assertAlmostEqual(output.unit_price, 1.0)
        self.assertEqual(len(self.client.get(url).json()), 1)
        detail = self.client.get(f"/api/v1/production/templates/{template.id}/").json()
        self.assertEqual(len(detail["outputs"]), 1)

        # Whole pieces only for an int item.
        response = self.client.post(url, {"location": str(self.shelf.id), "quantity": 1.5}, format="json")
        self.assertEqual(response.status_code, 400)

    def test_template_series_cannot_stock(self):
        template = Template.objects.create(production=self.product, name="Ref", series_kind="template")
        response = self.client.post(
            f"/api/v1/production/templates/{template.id}/stock-output/", {"location": str(self.shelf.id)}, format="json"
        )
        self.assertEqual(response.status_code, 409)


class LabourCostTests(AssemblyTestBase):
    def test_labour_cost_is_added_only_when_set(self):
        template = Template.objects.create(production=self.product, name="Run 2", qty_planned=1, status="finished")
        url = f"/api/v1/production/templates/{template.id}/stock-output/"
        self.client.post(url, {"location": str(self.shelf.id)}, format="json")
        self.product.labour_cost = 150
        self.product.save()
        self.client.post(url, {"location": str(self.shelf.id)}, format="json")
        self.assertEqual(
            sorted(ProductionOutput.objects.values_list("unit_price", flat=True), key=lambda v: v or 0), [None, 150]
        )


class AssemblyGuidesSwitchTests(AssemblyTestBase):
    def test_turning_guides_off_closes_their_api_but_not_outputs(self):
        self.user.is_superuser = True
        self.user.save(update_fields=["is_superuser"])
        url = "/api/v1/production/settings/"
        self.assertTrue(self.client.get(url).data["assembly_guides_enabled"])
        response = self.client.patch(url, {"assembly_guides_enabled": False}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertFalse(response.data["assembly_guides_enabled"])

        self.assertEqual(self.client.get("/api/v1/production/assembly-guides/").status_code, 403)
        self.assertEqual(self.client.get("/api/v1/production/assembly-runs/").status_code, 403)
        self.assertEqual(self.client.get("/api/v1/production/outputs/").status_code, 200)

        self.client.patch(url, {"assembly_guides_enabled": True}, format="json")
        self.assertEqual(self.client.get("/api/v1/production/assembly-guides/").status_code, 200)

    def test_only_production_admin_may_switch(self):
        user = get_user_model().objects.create_user(username="plain", password="x")
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {RefreshToken.for_user(user).access_token}")
        self.assertFalse(client.get("/api/v1/production/settings/").data["can_manage"])
        response = client.patch("/api/v1/production/settings/", {"assembly_guides_enabled": False}, format="json")
        self.assertEqual(response.status_code, 403)


class ProductionKindTests(AssemblyTestBase):
    def test_guides_and_boms_stay_on_their_own_kind_of_product(self):
        board = Production.objects.create(name="Board", folder=self.product.folder)
        response = self.client.post(
            "/api/v1/production/assembly-guides/", {"production": str(board.id), "name": "X"}, format="json"
        )
        self.assertEqual(response.status_code, 400)
        response = self.client.post(
            "/api/v1/production/templates/", {"production": str(self.product.id), "name": "S1"}, format="json"
        )
        self.assertEqual(response.status_code, 400)

    def test_assembly_product_needs_no_folder_and_lists_apart(self):
        response = self.client.post("/api/v1/production/productions/", {"kind": "assembly", "name": "Jig"}, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        response = self.client.post("/api/v1/production/productions/", {"name": "Board"}, format="json")
        self.assertEqual(response.status_code, 400)
        names = {p["name"] for p in self._rows(self.client.get("/api/v1/production/productions/?kind=assembly").data)}
        self.assertEqual(names, {"Box", "Jig"})

    def test_product_with_guides_cannot_be_deleted(self):
        response = self.client.delete(f"/api/v1/production/productions/{self.product.id}/")
        self.assertEqual(response.status_code, 409)

    @staticmethod
    def _rows(data):
        return data["results"] if isinstance(data, dict) else data
