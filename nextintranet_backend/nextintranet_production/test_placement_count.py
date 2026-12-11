from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from nextintranet_warehouse.models.component import Component, Packet, StockOperation
from nextintranet_warehouse.models.warehouse import Warehouse

from .models import Production, ProductionFolder, Template, TemplateComponent, TemplateComponentScan


class PlacementBagCountTests(TestCase):
    """A placement may carry what was counted in the bag afterwards; the difference is booked."""

    def setUp(self):
        user = get_user_model().objects.create_superuser("admin", "admin@example.com", "pw")
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {RefreshToken.for_user(user).access_token}")
        shelf = Warehouse.objects.create(name="Shelf", can_store_items=True)
        part = Component.objects.create(name="R 10k")
        self.packet = Packet.objects.create(component=part, location=shelf)
        StockOperation.objects.create(packet=self.packet, operation_type="add", quantity=10)
        product = Production.objects.create(name="Board", folder=ProductionFolder.objects.create(name="F"))
        self.bom = Template.objects.create(production=product, name="Series", qty_planned=8)
        self.line = TemplateComponent.objects.create(template=self.bom, component=part, refs=["R1"], qty_per_board=1)

    def place(self, qty, **extra):
        return self.client.post(
            f"/api/v1/production/templates/{self.bom.id}/scan/",
            {"mode": "PLACED", "barcode": str(self.packet.id), "line_id": str(self.line.id), "qty": qty, **extra},
            format="json",
        )

    def corrections(self):
        return StockOperation.objects.filter(packet=self.packet, metadata__count_correction=True)

    def test_fewer_left_is_a_negative_adjustment(self):
        response = self.place(4, bag_count_after=5)

        self.assertEqual(response.status_code, 200, response.content)
        stock = response.data["stock"]
        self.assertEqual(stock["expected_count"], 6.0)
        self.assertEqual(stock["packet_count_after"], 5.0)
        self.assertEqual(stock["correction"], -1.0)
        self.assertEqual(stock["correction_type"], "adjust")
        correction = self.corrections().get()
        self.assertEqual(correction.operation_type, "adjust")
        self.assertEqual(correction.quantity, -1.0)
        self.assertEqual(correction.metadata["scan_id"], response.data["scan_id"])
        self.packet.refresh_from_db()
        self.assertEqual(float(self.packet.count), 5.0)

    def test_more_left_is_an_adjustment(self):
        response = self.place(4, bag_count_after=7)

        self.assertEqual(response.data["stock"]["correction_type"], "adjust")
        self.assertEqual(self.corrections().get().quantity, 1.0)
        self.packet.refresh_from_db()
        self.assertEqual(float(self.packet.count), 7.0)

    def test_matching_count_books_nothing(self):
        response = self.place(4, bag_count_after=6)

        self.assertEqual(response.data["stock"]["correction"], 0.0)
        self.assertFalse(self.corrections().exists())

    def test_without_a_count_nothing_changes(self):
        response = self.place(4)

        self.assertNotIn("correction", response.data["stock"])
        self.assertFalse(self.corrections().exists())

    def test_invalid_count_is_rejected_before_anything_is_booked(self):
        response = self.place(4, bag_count_after=-1)

        self.assertEqual(response.status_code, 400)
        self.assertEqual(StockOperation.objects.filter(packet=self.packet).count(), 1)
        self.assertFalse(TemplateComponentScan.objects.filter(template=self.bom).exists())


class KitPlacementTests(TestCase):
    """A BOM line linked to a kit: placing takes assembled kits first, then the parts."""

    def setUp(self):
        from nextintranet_warehouse.services import kits

        self.user = get_user_model().objects.create_superuser("admin", "admin@example.com", "pw")
        self.praha = Warehouse.objects.create(name="Praha", is_warehouse=True)
        shelf = Warehouse.objects.create(name="Shelf", parent=self.praha, can_store_items=True)
        self.screw = Component.objects.create(name="Screw M1")
        self.nut = Component.objects.create(name="Nut M1")
        self.kit = Component.objects.create(name="M1 set", is_kit=True)
        kits.set_part(self.kit, self.screw, 1)
        kits.set_part(self.kit, self.nut, 2)
        self.packets = {}
        for component, count in ((self.kit, 1), (self.screw, 10), (self.nut, 10)):
            packet = Packet.objects.create(component=component, location=shelf)
            StockOperation.objects.create(packet=packet, operation_type="add", quantity=count)
            self.packets[component.name] = packet
        product = Production.objects.create(name="Board", folder=ProductionFolder.objects.create(name="F"))
        self.bom = Template.objects.create(production=product, name="Series", qty_planned=1, stock_warehouse=self.praha)
        self.line = TemplateComponent.objects.create(template=self.bom, component=self.kit, refs=["H1"], qty_per_board=3)

    def count(self, name):
        packet = self.packets[name]
        packet.refresh_from_db()
        return float(packet.count)

    def test_kit_placement_and_undo(self):
        from .services.bom import consume_for_placed_scan, line_deducted_total, revert_placed_scan_stock

        scan = TemplateComponentScan.objects.create(
            template=self.bom, template_component=self.line, mode="placed", barcode="x", qty=3
        )
        consume_for_placed_scan(scan, self.bom, self.line, None, self.user)
        self.assertEqual((self.count("M1 set"), self.count("Screw M1"), self.count("Nut M1")), (0, 8, 6))
        self.assertEqual(line_deducted_total(self.line), 3)

        revert_placed_scan_stock(scan, self.user)
        self.assertEqual((self.count("M1 set"), self.count("Screw M1"), self.count("Nut M1")), (1, 10, 10))
        self.assertEqual(line_deducted_total(self.line), 0)
