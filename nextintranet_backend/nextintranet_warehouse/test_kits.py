"""Kits: parts, what they can make, reservations pushed onto parts, assembling, using."""
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.test import TestCase
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from .models.component import Component, Packet, Reservation, StockOperation
from .models.kit import KitPart
from .models.warehouse import Warehouse
from .services import kits
from .services.availability import component_availability


class KitTestCase(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("kit", "kit@example.com", "pw")
        self.praha = Warehouse.objects.create(name="Praha", is_warehouse=True)
        self.shelf = Warehouse.objects.create(name="Shelf", parent=self.praha, can_store_items=True)
        self.brno = Warehouse.objects.create(name="Brno", is_warehouse=True)
        self.brno_shelf = Warehouse.objects.create(name="Shelf B", parent=self.brno, can_store_items=True)
        self.screw = Component.objects.create(name="Screw M1", internal_price=2)
        self.nut = Component.objects.create(name="Nut M1", internal_price=1)
        self.washer = Component.objects.create(name="Washer M1", internal_price=0.5)
        self.m1 = Component.objects.create(name="M1 set", is_kit=True)
        kits.set_part(self.m1, self.screw, 1)
        kits.set_part(self.m1, self.nut, 2)

    def stock_up(self, component, count, location=None, unit_price=None) -> Packet:
        packet = Packet.objects.create(component=component, location=location or self.shelf)
        StockOperation.objects.create(
            packet=packet, operation_type="buy", quantity=count, relative_quantity=True, unit_price=unit_price
        )
        packet.refresh_from_db()
        return packet

    def stock(self, component, warehouse=None):
        availability = component_availability([component.pk])[component.pk]
        return availability.in_warehouse((warehouse or self.praha).pk)


class PartsTests(KitTestCase):
    def test_a_kit_cannot_contain_itself(self):
        with self.assertRaises(ValidationError):
            kits.set_part(self.m1, self.m1, 1)
        outer = Component.objects.create(name="Mount", is_kit=True)
        kits.set_part(outer, self.m1, 4)
        with self.assertRaisesMessage(ValidationError, "contain itself"):
            kits.set_part(self.m1, outer, 1)

    def test_nested_kits_expand_to_plain_parts(self):
        outer = Component.objects.create(name="Mount", is_kit=True)
        kits.set_part(outer, self.m1, 4)
        kits.set_part(outer, self.washer, 2)
        graph = kits.KitGraph()
        self.assertEqual(graph.leaves(outer.pk), {self.screw.pk: 4, self.nut.pk: 8, self.washer.pk: 2})

    def test_cost_is_the_parts(self):
        self.assertEqual(kits.component_cost(self.m1), Decimal("4"))
        self.m1.internal_price = 10
        self.m1.save()
        self.assertEqual(kits.component_cost(self.m1), Decimal("10"))


class AvailabilityTests(KitTestCase):
    def test_stock_is_assembled_plus_what_the_parts_can_make(self):
        self.stock_up(self.screw, 10)
        self.stock_up(self.nut, 7)
        self.stock_up(self.m1, 2)
        stock = self.stock(self.m1)
        self.assertEqual(stock.on_hand, 2)
        self.assertEqual(stock.buildable, 3)  # 7 nuts make 3 sets
        self.assertEqual(stock.limited_by, self.nut.pk)
        self.assertEqual(stock.free, 5)
        self.assertEqual(self.stock(self.m1, self.brno).free, 0)

    def test_a_kit_reservation_takes_assembled_kits_first_then_the_parts(self):
        self.stock_up(self.screw, 10)
        self.stock_up(self.nut, 20)
        self.stock_up(self.m1, 2)
        Reservation.objects.create(component=self.m1, warehouse=self.praha, quantity=5, reserved_by="test")

        self.assertEqual(self.stock(self.m1).free, 2 + 10 - 5)
        screws = self.stock(self.screw)
        self.assertEqual(screws.reserved, 3)  # 5 sets: 2 assembled, 3 from parts
        self.assertEqual(self.stock(self.nut).reserved, 6)
        self.assertIn("kit M1 set", screws.reservations[0].label)

    def test_nested_kits(self):
        outer = Component.objects.create(name="Mount", is_kit=True)
        kits.set_part(outer, self.m1, 2)
        kits.set_part(outer, self.washer, 1)
        self.stock_up(self.screw, 100)
        self.stock_up(self.nut, 9)
        self.stock_up(self.washer, 100)
        self.stock_up(self.m1, 1)
        # 1 assembled set + 4 from 9 nuts = 5 sets = 2 mounts.
        self.assertEqual(self.stock(outer).free, 2)
        Reservation.objects.create(component=outer, warehouse=self.praha, quantity=2, reserved_by="test")
        self.assertEqual(self.stock(self.m1).reserved, 4)
        self.assertEqual(self.stock(self.nut).reserved, 6)  # 3 sets beyond the assembled one
        self.assertEqual(self.stock(outer).free, 0)


class AssembleTests(KitTestCase):
    def test_assemble_and_take_apart(self):
        screws = self.stock_up(self.screw, 10, unit_price=3)
        nuts = self.stock_up(self.nut, 10, unit_price=1)

        packet = kits.assemble(self.m1, 4, self.shelf, self.user)
        self.assertEqual(packet.count, 4)
        self.assertEqual(packet.itemValue, Decimal("5.0000"))
        screws.refresh_from_db()
        nuts.refresh_from_db()
        self.assertEqual((screws.count, nuts.count), (6, 2))
        with self.assertRaisesMessage(ValidationError, "Nut M1: 4"):
            kits.assemble(self.m1, 3, self.shelf, self.user)

        kits.disassemble(packet, 1, self.user)
        packet.refresh_from_db()
        self.assertEqual(packet.count, 3)
        nuts.refresh_from_db()
        self.assertEqual(nuts.count, 4)

    def test_planner_uses_assembled_kits_first(self):
        self.stock_up(self.screw, 10)
        self.stock_up(self.nut, 10)
        self.stock_up(self.m1, 2)
        planner = kits.ConsumptionPlanner(self.praha)
        takes, missing = planner.plan(self.m1.pk, Decimal(3))
        self.assertEqual(missing, {})
        taken = {packet.component_id: qty for packet, qty in takes}
        self.assertEqual(taken, {self.m1.pk: 2, self.screw.pk: 1, self.nut.pk: 2})
        _takes, missing = planner.plan(self.m1.pk, Decimal(5))
        self.assertEqual(missing, {self.nut.pk: Decimal(2)})


class ApiTests(KitTestCase):
    def setUp(self):
        super().setUp()
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {RefreshToken.for_user(self.user).access_token}")

    def test_parts_assemble_and_detail(self):
        self.stock_up(self.screw, 5)
        self.stock_up(self.nut, 10)
        kit = Component.objects.create(name="Fixing kit")
        url = f"/api/v1/store/component/{kit.id}/"
        added = self.client.post(f"{url}kit-parts/", {"part_id": str(self.m1.id), "quantity": "2"}, format="json")
        self.assertEqual(added.status_code, 201, added.content)
        self.assertTrue(added.data["is_kit"])
        self.assertEqual(added.data["kit"]["parts"][0]["part_name"], "M1 set")
        self.assertEqual(added.data["kit"]["warehouses"][0]["can_make"], 2)

        part_id = added.data["kit"]["parts"][0]["id"]
        patched = self.client.patch(f"{url}kit-parts/{part_id}/", {"quantity": "1"}, format="json")
        self.assertEqual(patched.data["kit"]["warehouses"][0]["can_make"], 5)

        assembled = self.client.post(f"{url}assemble/", {"count": 2, "location_id": str(self.shelf.id)}, format="json")
        self.assertEqual(assembled.status_code, 200, assembled.content)
        self.assertEqual(assembled.data["kit"]["warehouses"][0]["assembled"], 2)
        self.assertEqual(assembled.data["kit"]["warehouses"][0]["can_make"], 3)

        packet = Packet.objects.get(component=kit)
        apart = self.client.post(f"/api/v1/store/packet/{packet.id}/disassemble/", {"count": 2}, format="json")
        self.assertEqual(apart.status_code, 200, apart.content)
        self.assertEqual(apart.data["kit"]["warehouses"][0]["can_make"], 5)

        cycle = self.client.post(f"/api/v1/store/component/{self.m1.id}/kit-parts/", {"part_id": str(kit.id)}, format="json")
        self.assertEqual(cycle.status_code, 400)
        removed = self.client.delete(f"{url}kit-parts/{part_id}/")
        self.assertEqual(removed.data["kit"]["parts"], [])
        self.assertTrue(KitPart.objects.filter(kit=self.m1).exists())


class McpTests(KitTestCase):
    def test_kit_tools(self):
        from types import SimpleNamespace

        from nextintranet_backend.models.serviceToken import ServiceToken

        from .mcp_tools import WarehouseReadToolset, WarehouseWriteToolset

        request = SimpleNamespace(auth=ServiceToken(scopes=["mcp:write"], created_by=self.user))
        write = WarehouseWriteToolset(request=request)
        self.stock_up(self.screw, 4)
        self.stock_up(self.nut, 8)
        washer_set = Component.objects.create(name="Washer set")

        result = write.set_kit_parts(str(washer_set.id), parts=[{"part_id": str(self.m1.id), "quantity": 2}, {"part_id": str(self.washer.id)}])
        self.assertTrue(result["is_kit"])
        praha = result["kit"]["warehouses"][0]
        self.assertEqual((praha["can_make"], praha["limited_by_name"]), (0, "Washer M1"))  # no washers
        self.stock_up(self.washer, 5)
        with self.assertRaisesMessage(ValueError, "contain itself"):
            write.set_kit_parts(str(self.m1.id), parts=[{"part_id": str(washer_set.id)}])

        assembled = write.assemble_kit(str(washer_set.id), 1, str(self.shelf.id))
        self.assertEqual(assembled["packet_count"], 1)
        self.assertEqual(assembled["kit"]["warehouses"][0]["can_make"], 1)
        apart = write.disassemble_kit(assembled["packet_id"], 1)
        self.assertEqual(apart["kit"]["warehouses"][0]["can_make"], 2)

        read = WarehouseReadToolset(request=SimpleNamespace(auth=ServiceToken(scopes=["mcp:read"], created_by=self.user)))
        detail = read.get_component_detail(str(washer_set.id))
        self.assertEqual(detail["quantity"], 2.0)
        self.assertEqual(len(detail["kit"]["parts"]), 2)
