"""Stock material of sales orders: kits from the price list, reservation, issue, the overview."""
import datetime
from decimal import Decimal
from types import SimpleNamespace

from django.core.exceptions import ValidationError
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from nextintranet_backend.models.serviceToken import ServiceToken
from nextintranet_warehouse.models.component import Component, Packet, StockOperation
from nextintranet_warehouse.models.warehouse import Warehouse
from nextintranet_warehouse.services.availability import component_availability

from . import services, stock
from .analytics import sales_overview
from .mcp_tools import SalesReadToolset, SalesWriteToolset
from .models import CatalogItem, CatalogItemComponent, CatalogItemOption, OrderExpense, OrderItem, OrderStatus
from .tests import SalesTestCase

D = Decimal


class StockTestCase(SalesTestCase):
    def setUp(self):
        self.praha = Warehouse.objects.create(name="Praha", is_warehouse=True)
        self.shelf = Warehouse.objects.create(name="Shelf A", parent=self.praha, can_store_items=True)
        self.brno = Warehouse.objects.create(name="Brno", is_warehouse=True)
        self.brno_shelf = Warehouse.objects.create(name="Shelf B", parent=self.brno, can_store_items=True)
        self.camera = Component.objects.create(name="Camera", internal_price=1000)
        self.flash = Component.objects.create(name="Flash disk", internal_price=100)
        self.lens = Component.objects.create(name="Lens", internal_price=300)

    def stock_up(self, component, count, location=None, unit_price=None) -> Packet:
        packet = Packet.objects.create(component=component, location=location or self.shelf)
        StockOperation.objects.create(
            packet=packet, operation_type="buy", quantity=count, relative_quantity=True, unit_price=unit_price
        )
        packet.refresh_from_db()
        return packet

    def kit(self) -> CatalogItem:
        item = CatalogItem.objects.create(name="Camera kit", prices={"CZK": "5000"})
        option = CatalogItemOption.objects.create(item=item, name="Extra lens", prices={"CZK": "800"})
        CatalogItemComponent.objects.create(item=item, component=self.camera, quantity=1)
        CatalogItemComponent.objects.create(item=item, component=self.flash, quantity=2)
        CatalogItemComponent.objects.create(item=item, option=option, component=self.lens, quantity=1)
        return item, option

    def add_kit(self, order, quantity=1, option_ids=()):
        item, _option = self.kit() if not hasattr(self, "_kit") else self._kit
        self._kit = (item, _option)
        fields = services.new_item_fields(order, {"quantity": D(quantity)}, item, option_ids)
        line = OrderItem.objects.create(order=order, **fields)
        stock.add_item_materials(order, line, item, option_ids)
        return line

    def free(self, component, warehouse) -> float:
        return component_availability([component.id])[component.id].in_warehouse(warehouse.id).free


class MaterialTests(StockTestCase):
    def test_price_list_kit_brings_its_components_per_unit_of_the_item(self):
        order = services.create_order(customer=self.customer, user=self.user)
        _item, option = self.kit()
        self._kit = (_item, option)
        line = self.add_kit(order, quantity=3, option_ids=[option.id])

        materials = {m.component.name: m for m in order.materials.select_related("component", "order_item")}
        self.assertEqual(set(materials), {"Camera", "Flash disk", "Lens"})
        self.assertEqual(materials["Flash disk"].total_quantity, D("6"))
        self.assertEqual(materials["Camera"].order_item, line)

        # The item costs what its material costs: (1000 + 2 * 100 + 300) per kit.
        totals = services.order_totals(order)
        self.assertEqual(totals["stock_cost"], D("4500.00"))
        self.assertEqual(totals["total_cost"], D("4500.00"))
        self.assertEqual(totals["margin"], D("17400.00") - D("4500.00"))

        # Doubling the kits doubles the material, without touching the lines.
        line.quantity = 6
        line.save()
        self.assertEqual(services.order_totals(order)["stock_cost"], D("9000.00"))

    def test_untick_option_leaves_its_component_out(self):
        order = services.create_order(customer=self.customer, user=self.user)
        self.add_kit(order)
        self.assertEqual(sorted(order.materials.values_list("component__name", flat=True)), ["Camera", "Flash disk"])

    def test_material_of_no_item_and_expenses_lower_the_margin(self):
        order = self.make_order()  # 1000 + 900 net, Montáž costs 400
        stock.add_material(order, self.flash, 3, unit_cost=D("50"))
        OrderExpense.objects.create(order=order, date=datetime.date(2026, 3, 1), description="Doprava", amount=D("100"))

        totals = services.order_totals(order)
        self.assertEqual((totals["item_cost"], totals["stock_cost"], totals["expenses"]),
                         (D("400.00"), D("150.00"), D("100.00")))
        self.assertEqual(totals["margin"], D("1900.00") - D("650.00"))


class ReservationTests(StockTestCase):
    def test_reserved_order_holds_its_material_until_issue(self):
        self.stock_up(self.camera, 10, unit_price=900)
        self.stock_up(self.flash, 10)
        order = services.create_order(customer=self.customer, user=self.user)
        self.add_kit(order, quantity=2)

        self.assertEqual(self.free(self.camera, self.praha), 10)
        with self.assertRaises(ValidationError):
            stock.reserve_stock(order, self.user)  # two warehouses: it has to be told which
        stock.reserve_stock(order, self.user, self.praha.id)
        self.assertEqual(self.free(self.camera, self.praha), 8)
        self.assertEqual(self.free(self.flash, self.praha), 6)
        self.assertEqual(self.free(self.camera, self.brno), 0)

        # A line added later is held too; the order's own hold does not count against it.
        stock.add_material(order, self.camera, 1)
        self.assertEqual(self.free(self.camera, self.praha), 7)
        order.refresh_from_db()
        # Lines see the stock without the order's own hold; a later line of the same
        # component sees what the earlier ones left.
        availability = stock.material_availability(order)
        cameras = [availability[m.id]["free"] for m in order.materials.filter(component=self.camera).order_by("position")]
        self.assertEqual(cameras, [10.0, 8.0])

        order.status = OrderStatus.CANCELLED
        order.save()
        self.assertEqual(self.free(self.camera, self.praha), 10)

    def test_release_drops_the_hold(self):
        self.stock_up(self.camera, 5)
        order = services.create_order(customer=self.customer, user=self.user)
        stock.add_material(order, self.camera, 2)
        stock.reserve_stock(order, self.user, self.praha.id)
        stock.release_stock(order, self.user)
        self.assertEqual(self.free(self.camera, self.praha), 5)


class IssueTests(StockTestCase):
    def test_issue_books_material_out_oldest_packet_first_and_takes_its_cost(self):
        old = self.stock_up(self.camera, 1, unit_price=800)
        new = self.stock_up(self.camera, 5, unit_price=1000)
        self.stock_up(self.flash, 10, unit_price=50)
        order = services.create_order(customer=self.customer, user=self.user)
        self.add_kit(order, quantity=2)
        stock.reserve_stock(order, self.user, self.praha.id)

        stock.issue_stock(order, self.user)
        order.refresh_from_db()
        old.refresh_from_db()
        new.refresh_from_db()
        self.assertEqual((old.count, new.count), (0, 4))
        self.assertIsNotNone(order.stock_issued_at)
        self.assertEqual(stock.stock_state(order), "issued")
        # Issued material is no longer held: the stock itself is gone.
        self.assertEqual(self.free(self.camera, self.praha), 4)

        camera = order.materials.get(component=self.camera)
        self.assertEqual((camera.issued_quantity, camera.unit_cost), (D("2"), D("900.00")))
        with self.assertRaises(ValidationError):
            stock.add_material(order, self.lens, 1)

        stock.return_stock(order, self.user)
        old.refresh_from_db()
        new.refresh_from_db()
        self.assertEqual((old.count, new.count), (1, 5))
        order.refresh_from_db()
        self.assertEqual(stock.stock_state(order), "reserved")
        self.assertEqual(self.free(self.camera, self.praha), 4)

    def test_nothing_is_issued_when_stock_is_short(self):
        packet = self.stock_up(self.camera, 1)
        self.stock_up(self.camera, 5, location=self.brno_shelf)  # another warehouse does not help
        order = services.create_order(customer=self.customer, user=self.user, stock_warehouse=self.praha)
        stock.add_material(order, self.camera, 2)
        stock.add_material(order, self.flash, 1)

        with self.assertRaisesMessage(ValidationError, "Camera: 1 of 2"):
            stock.issue_stock(order, self.user)
        packet.refresh_from_db()
        self.assertEqual(packet.count, 1)
        self.assertFalse(StockOperation.objects.filter(operation_type="sell").exists())


class ApiStockTests(StockTestCase):
    def setUp(self):
        super().setUp()
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {RefreshToken.for_user(self.user).access_token}")

    def test_kit_reserve_and_invoice_with_issue_over_the_api(self):
        self.stock_up(self.camera, 3, unit_price=900)
        self.stock_up(self.flash, 10, unit_price=40)
        item, option = self.kit()

        created = self.client.post(
            "/api/v1/invoicing/orders/", {"customer_id": str(self.customer.id)}, format="json"
        )
        url = f"/api/v1/invoicing/orders/{created.data['id']}/"
        added = self.client.post(f"{url}items/", {"catalog_item_id": str(item.id)}, format="json")
        self.assertEqual(added.status_code, 201, added.content)
        self.assertEqual(len(added.data["materials"]), 2)
        # The camera's last purchase price (900) wins over its internal price, plus two flash disks.
        self.assertEqual(added.data["items"][0]["stock_unit_cost"], "980.0000")
        self.assertEqual(added.data["stock"]["state"], "none")
        self.assertEqual(len(added.data["stock"]["warehouses"]), 2)

        extra = self.client.post(f"{url}materials/", {"component_id": str(self.flash.id), "quantity": "1"}, format="json")
        self.assertEqual(extra.status_code, 201, extra.content)
        material = extra.data["materials"][-1]
        self.assertIsNone(material["order_item_id"])
        changed = self.client.patch(f"{url}materials/{material['id']}/", {"quantity": "2", "unit_cost": "60"}, format="json")
        self.assertEqual(changed.data["materials"][-1]["total_cost"], "120.00")

        warehouse = self.client.patch(url, {"stock_warehouse_id": str(self.praha.id)}, format="json")
        self.assertEqual(warehouse.data["stock"]["warehouse_name"], "Praha")
        reserved = self.client.post(f"{url}stock/reserve/")
        self.assertEqual(reserved.data["stock"]["state"], "reserved")
        self.assertEqual(reserved.data["materials"][0]["available"], {"on_hand": 3.0, "free": 3.0})

        invoiced = self.client.post(f"{url}documents/", {"doc_type": "invoice", "issue_stock": True}, format="json")
        self.assertEqual(invoiced.status_code, 201, invoiced.content)
        self.assertEqual(invoiced.data["stock"]["state"], "issued")
        # Issuing replaces the typed 60 with what the flash disks cost in stock: 900 + 2 * 40 + 2 * 40.
        self.assertEqual(invoiced.data["totals"]["stock_cost"], "1060.00")

        locked = self.client.delete(f"{url}materials/{material['id']}/")
        self.assertEqual(locked.status_code, 400)
        returned = self.client.post(f"{url}stock/return/")
        self.assertEqual(returned.data["stock"]["state"], "reserved")

    def test_invoice_is_not_issued_when_stock_is_short(self):
        order = services.create_order(customer=self.customer, user=self.user, stock_warehouse=self.praha)
        OrderItem.objects.create(order=order, name="Camera", unit_price=D("2000"), vat_rate=21)
        stock.add_material(order, self.camera, 1)

        response = self.client.post(
            f"/api/v1/invoicing/orders/{order.id}/documents/", {"doc_type": "invoice", "issue_stock": True}, format="json"
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("Not enough stock", response.data["detail"])
        self.assertFalse(order.documents.exists())

    def test_price_list_item_components_over_the_api(self):
        item = CatalogItem.objects.create(name="Kit", prices={"CZK": "100"})
        option = CatalogItemOption.objects.create(item=item, name="Lens", prices={"CZK": "10"})
        url = f"/api/v1/invoicing/catalog-items/{item.id}/components/"

        self.client.post(url, {"component_id": str(self.camera.id), "quantity": "1"}, format="json")
        added = self.client.post(url, {"component_id": str(self.lens.id), "option_id": option.id}, format="json")
        self.assertEqual(added.status_code, 201, added.content)
        self.assertEqual([link["component_name"] for link in added.data["components"]], ["Camera"])
        self.assertEqual(added.data["options"][0]["components"][0]["component_name"], "Lens")

        link_id = added.data["components"][0]["id"]
        patched = self.client.patch(f"{url}{link_id}/", {"quantity": "2"}, format="json")
        self.assertEqual(patched.data["components"][0]["quantity"], "2.000")
        removed = self.client.delete(f"{url}{link_id}/")
        self.assertEqual(removed.data["components"], [])

    def test_analytics(self):
        order = self.make_order()
        services.issue_document(order, "invoice")
        services.create_order(customer=self.customer, user=self.user)  # a draft: pipeline only

        response = self.client.get("/api/v1/invoicing/orders/analytics/?months=3")
        self.assertEqual(response.status_code, 200, response.content)
        data = response.data
        self.assertEqual(len(data["monthly"]), 3)
        self.assertEqual(data["totals"]["orders"], 1)
        self.assertEqual(data["totals"]["revenue"], D("1900.00"))
        self.assertEqual(data["totals"]["margin"], D("1500.00"))
        self.assertEqual(data["totals"]["margin_percent"], 78.9)
        self.assertEqual(sum(bucket["orders"] for bucket in data["margin_buckets"]), 1)
        self.assertEqual(data["margin_buckets"][-1]["orders"], 1)
        self.assertEqual(data["top_customers"][0]["name"], "Odběratel a.s.")
        self.assertEqual({row["status"]: row["orders"] for row in data["pipeline"]}["draft"], 1)


class OverviewTests(StockTestCase):
    def test_months_are_by_first_invoice_and_amounts_in_base_currency(self):
        order = self.make_order()
        services.issue_document(order, "invoice", issue_date=datetime.date(2026, 1, 20))
        overview = sales_overview(months=12, today=datetime.date(2026, 3, 10))
        self.assertEqual([row["month"] for row in overview["monthly"]][-3:], ["2026-01", "2026-02", "2026-03"])
        self.assertEqual(overview["monthly"][-3]["revenue"], D("1900.00"))
        self.assertEqual(overview["since"], datetime.date(2025, 4, 1))


class McpStockTests(StockTestCase):
    def _toolset(self, cls, *scopes):
        return cls(request=SimpleNamespace(auth=ServiceToken(scopes=list(scopes), created_by=self.user)))

    def test_material_reservation_and_issue_through_mcp(self):
        self.stock_up(self.camera, 4)
        self.stock_up(self.flash, 4)
        write = self._toolset(SalesWriteToolset, "mcp:write")
        item = CatalogItem.objects.create(name="Kit", prices={"CZK": "3000"})

        kit = write.set_sales_catalog_item_components(
            str(item.id), components=[{"component_id": str(self.camera.id)}, {"component_id": str(self.flash.id), "quantity": 2}]
        )
        self.assertEqual([link["component_name"] for link in kit["components"]], ["Camera", "Flash disk"])

        order = write.create_sales_order(customer_id=str(self.customer.id), items=[{"catalog_item_id": str(item.id)}])
        self.assertEqual(len(order["materials"]), 2)
        order = write.set_sales_order_materials(order["number"], materials=[{"component_id": str(self.flash.id), "quantity": 1}])
        self.assertEqual(order["materials"][-1]["total_quantity"], "1.000")

        order = write.reserve_sales_order_stock(order["number"], warehouse_id=str(self.praha.id))
        self.assertEqual(order["stock"]["state"], "reserved")
        self.assertEqual(self.free(self.flash, self.praha), 1)

        order = write.issue_sales_order_stock(order["number"])
        self.assertEqual(order["stock"]["state"], "issued")
        with self.assertRaisesMessage(ValueError, "already issued"):
            write.set_sales_order_materials(order["number"], materials=[], remove_material_ids=[order["materials"][0]["id"]])
        order = write.return_sales_order_stock(order["number"])
        order = write.release_sales_order_stock(order["number"])
        self.assertEqual(order["stock"]["state"], "none")

        write.issue_sales_document(order["number"], "invoice", issue_stock=True)
        read = self._toolset(SalesReadToolset, "mcp:read")
        self.assertEqual(read.get_sales_order(order["number"])["stock"]["state"], "issued")
        overview = read.get_sales_overview(months=1)
        self.assertEqual(overview["totals"]["orders"], 1)


class ShortageTests(StockTestCase):
    def test_shortages_and_purchase_requests(self):
        from nextintranet_warehouse.models.component import Supplier
        from nextintranet_warehouse.models.purchase import Purchase, PurchaseRequest

        self.stock_up(self.camera, 1)
        order = services.create_order(customer=self.customer, user=self.user, stock_warehouse=self.praha)
        self.add_kit(order, quantity=3)  # 3 cameras, 6 flash disks

        rows = {row["component_name"]: row for row in stock.material_shortages(order)}
        self.assertEqual(rows["Camera"]["missing"], 2)
        self.assertEqual(rows["Flash disk"]["missing"], 6)
        self.assertEqual(rows["Camera"]["to_request"], 2)

        created = stock.request_missing_material(order, self.user)
        self.assertEqual(len(created), 2)
        camera_request = PurchaseRequest.objects.get(component=self.camera)
        self.assertEqual(camera_request.quantity, 2)
        self.assertEqual(camera_request.target_location, self.praha)
        self.assertEqual(camera_request.source["order_number"], order.number)

        # Asking again updates the open request instead of adding one.
        OrderItem.objects.filter(order=order).update(quantity=4)
        stock.request_missing_material(order, self.user)
        self.assertEqual(PurchaseRequest.objects.filter(component=self.camera).count(), 1)
        camera_request.refresh_from_db()
        self.assertEqual(camera_request.quantity, 3)

        # Once on a purchase, the request counts as ordered and is not asked for again.
        camera_request.purchase = Purchase.objects.create(supplier=Supplier.objects.create(name="Shop"))
        camera_request.save()
        rows = {row["component_name"]: row for row in stock.material_shortages(order)}
        self.assertEqual(rows["Camera"]["ordered"], 3)
        self.assertEqual(rows["Camera"]["to_request"], 0)

        PurchaseRequest.objects.filter(component=self.flash).update(purchase=camera_request.purchase)
        with self.assertRaisesMessage(ValidationError, "Nothing is missing"):
            stock.request_missing_material(order, self.user)

    def test_check_before_adding(self):
        self.stock_up(self.camera, 3)
        self.stock_up(self.flash, 3)
        item, option = self.kit()
        order = services.create_order(customer=self.customer, user=self.user, stock_warehouse=self.praha)
        stock.add_material(order, self.flash, 2)  # the order already needs two of the three

        result = stock.check_parts(order, stock.item_parts(item, [option.id]), quantity=2, user=self.user)
        lines = {line["component_name"]: line for line in result["lines"]}
        self.assertEqual(result["warehouse_name"], "Praha")
        self.assertTrue(lines["Camera"]["enough"])
        self.assertEqual(lines["Flash disk"]["free"], 1)
        self.assertEqual(lines["Flash disk"]["needed"], 4)
        self.assertFalse(lines["Flash disk"]["enough"])
        self.assertFalse(lines["Lens"]["enough"])
        self.assertFalse(result["enough"])

    def test_check_and_request_over_the_api_and_mcp(self):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {RefreshToken.for_user(self.user).access_token}")
        order = services.create_order(customer=self.customer, user=self.user, stock_warehouse=self.praha)
        url = f"/api/v1/invoicing/orders/{order.id}/"

        checked = client.post(f"{url}stock/check/", {"component_id": str(self.lens.id), "quantity": "2"}, format="json")
        self.assertEqual(checked.status_code, 200, checked.content)
        self.assertEqual(checked.data["lines"][0]["needed"], 2)
        self.assertFalse(checked.data["enough"])

        client.post(f"{url}items/", {"component_id": str(self.lens.id), "quantity": "2"}, format="json")
        requested = client.post(f"{url}stock/request-missing/")
        self.assertEqual(requested.status_code, 200, requested.content)
        self.assertEqual(requested.data["stock"]["shortages"][0]["requested"], 2)
        again = client.post(f"{url}stock/request-missing/")
        self.assertEqual(again.status_code, 200)

        tools = SalesWriteToolset(request=SimpleNamespace(auth=ServiceToken(scopes=["mcp:write"], created_by=self.user)))
        read = SalesReadToolset(request=SimpleNamespace(auth=ServiceToken(scopes=["mcp:read"], created_by=self.user)))
        check = read.check_sales_order_stock(order.number, component_id=str(self.camera.id))
        self.assertEqual(check["lines"][0]["component_name"], "Camera")
        payload = tools.request_missing_sales_order_material(order.number)
        self.assertEqual(payload["stock"]["shortages"][0]["requested"], 2)

    def test_overview_by_product(self):
        self.stock_up(self.camera, 5, unit_price=1000)
        self.stock_up(self.flash, 10, unit_price=100)
        order = services.create_order(customer=self.customer, user=self.user, stock_warehouse=self.praha)
        self.add_kit(order, quantity=2)
        OrderItem.objects.create(order=order, name="Installation", quantity=1, unit_price=D("1000"), unit_cost=D("400"))
        services.issue_document(order, "invoice")

        overview = sales_overview(months=1)
        products = {row["name"]: row for row in overview["products"]}
        self.assertEqual(overview["products_count"], 2)
        self.assertEqual(products["Camera kit"]["revenue"], D("10000.00"))
        self.assertEqual(products["Camera kit"]["cost"], D("2400.00"))  # 2 × (1000 + 2 × 100)
        self.assertEqual(products["Camera kit"]["quantity"], 2.0)
        self.assertEqual(products["Installation"]["margin_percent"], 60.0)
        self.assertIsNotNone(overview["monthly"][-1]["margin_percent"])


class KitMaterialTests(StockTestCase):
    def setUp(self):
        from nextintranet_warehouse.services import kits

        super().setUp()
        self.set = Component.objects.create(name="Camera set", is_kit=True)
        kits.set_part(self.set, self.camera, 1)
        kits.set_part(self.set, self.flash, 2)

    def test_kit_material_issues_assembled_first_then_parts_and_requests_parts(self):
        from nextintranet_warehouse.models.purchase import PurchaseRequest

        assembled = self.stock_up(self.set, 1, unit_price=1500)
        self.stock_up(self.camera, 1, unit_price=1000)
        flash = self.stock_up(self.flash, 10, unit_price=100)
        order = services.create_order(customer=self.customer, user=self.user, stock_warehouse=self.praha)
        stock.add_material(order, self.set, 3)

        rows = {row["component_name"]: row for row in stock.material_shortages(order)}
        self.assertEqual(rows["Camera set"]["free"], 2)  # 1 assembled + 1 from parts
        self.assertTrue(rows["Camera set"]["is_kit"])
        stock.request_missing_material(order, self.user)
        # Kits are not bought: 2 sets beyond the assembled one need 2 cameras, 1 is free.
        self.assertEqual(list(PurchaseRequest.objects.values_list("component__name", "quantity")), [("Camera", 1)])

        with self.assertRaisesMessage(ValidationError, "Camera set (missing Camera: 1)"):
            stock.issue_stock(order, self.user)

        order.materials.update(quantity=2)
        stock.issue_stock(order, self.user)
        assembled.refresh_from_db()
        flash.refresh_from_db()
        self.assertEqual((assembled.count, flash.count), (0, 8))
        material = order.materials.get()
        self.assertEqual(material.unit_cost, D("1350.0000"))  # (1500 + 1000 + 2 × 100) / 2

        stock.return_stock(order, self.user)
        flash.refresh_from_db()
        self.assertEqual(flash.count, 10)
