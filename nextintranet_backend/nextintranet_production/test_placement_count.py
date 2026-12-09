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

    def test_fewer_left_is_a_service_withdrawal(self):
        response = self.place(4, bag_count_after=5)

        self.assertEqual(response.status_code, 200, response.content)
        stock = response.data["stock"]
        self.assertEqual(stock["expected_count"], 6.0)
        self.assertEqual(stock["packet_count_after"], 5.0)
        self.assertEqual(stock["correction"], -1.0)
        self.assertEqual(stock["correction_type"], "service")
        correction = self.corrections().get()
        self.assertEqual(correction.operation_type, "service")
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
