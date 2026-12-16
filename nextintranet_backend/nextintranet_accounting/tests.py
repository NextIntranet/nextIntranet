import datetime
from decimal import Decimal
from types import SimpleNamespace

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.test import TestCase
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from nextintranet_backend.models.serviceToken import ServiceToken
from nextintranet_backend.models.userAccessPermission import UserAccessPermission
from nextintranet_invoicing import services as sales
from nextintranet_invoicing.models import Customer, OrderItem, Seller
from nextintranet_warehouse.models.currency import Currency

from . import services
from .mcp_tools import AccountingReadToolset, AccountingWriteToolset
from .models import AccountingSettings, Direction, Entry, EntryStatus

D = Decimal


class AccountingTestCase(TestCase):
    @classmethod
    def setUpTestData(cls):
        AccountingSettings.objects.create(enabled=True)
        cls.user = get_user_model().objects.create_user(username="ucetni", email="u@example.com", password="x")
        UserAccessPermission.objects.create(user=cls.user, area="accounting", level="write")
        UserAccessPermission.objects.create(user=cls.user, area="sales", level="write")
        cls.seller = Seller.objects.create(name="Roman Dvořák", is_default=True, default_currency="CZK")
        cls.customer = Customer.objects.create(name="Hvězdárna")
        cls.book = services.create_book(cls.seller)

    def category(self, code):
        return self.book.categories.get(code=code)


class BookTests(AccountingTestCase):
    def test_book_has_default_categories_and_fiscal_years(self):
        self.assertEqual(self.book.name, "Roman Dvořák")
        self.assertEqual(self.book.categories.filter(direction=Direction.INCOME).count(), 3)
        self.assertFalse(self.category("non_tax_expense").tax_relevant)
        self.assertEqual(services.fiscal_year(self.book, 2026), (datetime.date(2026, 1, 1), datetime.date(2026, 12, 31)))
        self.book.fiscal_year_start = 7
        self.assertEqual(services.fiscal_year(self.book, 2026), (datetime.date(2026, 7, 1), datetime.date(2027, 6, 30)))
        self.assertEqual(services.fiscal_year_of(self.book, datetime.date(2027, 3, 1)), 2026)
        with self.assertRaises(ValidationError):
            services.create_book(self.seller, mode="double_entry")


class EntryTests(AccountingTestCase):
    def test_entries_are_numbered_per_direction_and_year(self):
        first = services.create_entry(self.book, date=datetime.date(2026, 3, 1), direction="income", amount="1000",
                                      category=self.category("sales").id)
        second = services.create_entry(self.book, date=datetime.date(2026, 3, 2), direction="income", amount="500",
                                       category=self.category("sales").id)
        cost = services.create_entry(self.book, date=datetime.date(2026, 3, 2), direction="expense", amount="300",
                                     category=self.category("material").id)
        next_year = services.create_entry(self.book, date=datetime.date(2027, 1, 5), direction="income", amount="1",
                                          category=self.category("sales").id)
        self.assertEqual([first.number, second.number, cost.number, next_year.number],
                         ["P20260001", "P20260002", "V20260001", "P20270001"])

        draft = services.create_entry(self.book, date=datetime.date(2026, 3, 3), direction="income", amount="50",
                                      category=self.category("other_income").id, post=False)
        self.assertEqual((draft.number, draft.status), ("", EntryStatus.DRAFT))
        [posted] = services.post_entries([draft])
        self.assertEqual(posted.number, "P20260003")

    def test_entry_validation_and_foreign_currency(self):
        Currency.objects.update_or_create(code="CZK", defaults={"rate_to_base": 1, "is_base": True})
        Currency.objects.update_or_create(code="EUR", defaults={"rate_to_base": 25})
        with self.assertRaises(ValidationError):
            services.create_entry(self.book, date=datetime.date(2026, 3, 1), direction="income", amount="0")
        with self.assertRaises(ValidationError):  # an expense category on income
            services.create_entry(self.book, date=datetime.date(2026, 3, 1), direction="income", amount="1",
                                  category=self.category("material").id)
        euro = services.create_entry(self.book, date=datetime.date(2026, 3, 1), direction="income", amount="100",
                                     currency="eur", category=self.category("sales").id)
        self.assertEqual((euro.currency, euro.rate, euro.amount_base), ("EUR", D("25"), D("2500.00")))
        own_rate = services.create_entry(self.book, date=datetime.date(2026, 3, 1), direction="income", amount="100",
                                         currency="EUR", rate="24.5", category=self.category("sales").id)
        self.assertEqual(own_rate.amount_base, D("2450.00"))
        loan = services.create_entry(self.book, date=datetime.date(2026, 3, 1), direction="income", amount="10000",
                                     category=self.category("non_tax_income").id)
        self.assertFalse(loan.tax_relevant)

    def test_links_to_intranet_objects_and_urls(self):
        order = sales.create_order(customer=self.customer, user=self.user)
        OrderItem.objects.create(order=order, position=1, name="AMASP01", quantity=1, unit_price=D("1000"))
        invoice = sales.issue_document(order, "invoice")
        payment = sales.record_payment(order, "1000", datetime.date(2026, 3, 5), document=invoice)

        entry = services.create_entry(
            self.book, date=datetime.date(2026, 3, 5), direction="income", amount="1000",
            category=self.category("sales").id,
            links=[
                {"target": "invoicing.payment", "object_id": payment.id},
                {"target": "invoicing.document", "object_id": str(invoice.id)},
                {"target": "invoicing.order", "object_id": str(order.id)},
                {"url": "https://example.com/contract.pdf", "label": "Smlouva"},
            ],
        )
        self.assertEqual([link.target for link in entry.links.all()],
                         ["invoicing.payment", "invoicing.document", "invoicing.order", "url"])
        self.assertIn(order.number, entry.links.get(target="invoicing.order").label)
        self.assertEqual(services.linked_entries("invoicing.order", order.id), [entry])

        # The same object twice is linked once; unknown targets, missing objects and bad URLs are refused.
        services.set_links(entry, [{"target": "invoicing.order", "object_id": str(order.id)}])
        self.assertEqual(entry.links.count(), 4)
        for bad in ({"target": "nothing", "object_id": "1"}, {"target": "invoicing.order", "object_id": "00000000-0000-0000-0000-000000000000"},
                    {"url": "ftp://x"}):
            with self.assertRaises(ValidationError):
                services.set_links(entry, [bad])
        from . import links
        found = links.search("invoicing.order", order.number)
        self.assertEqual(found[0]["path"], f"/sales/order/{order.id}")


class ReportTests(AccountingTestCase):
    def test_report_for_a_year(self):
        add = lambda day, direction, amount, code: services.create_entry(  # noqa: E731
            self.book, date=day, direction=direction, amount=amount, category=self.category(code).id
        )
        add(datetime.date(2026, 1, 10), "income", "100000", "sales")
        add(datetime.date(2026, 2, 10), "income", "50000", "non_tax_income")  # a loan
        add(datetime.date(2026, 2, 15), "expense", "30000", "material")
        add(datetime.date(2026, 2, 20), "expense", "-5000", "material")  # a refund from the supplier
        add(datetime.date(2026, 3, 1), "expense", "10000", "non_tax_expense")
        add(datetime.date(2025, 12, 31), "income", "999", "sales")  # another year
        services.create_entry(self.book, date=datetime.date(2026, 4, 1), direction="income", amount="7",
                              category=self.category("sales").id, post=False)

        start, end = services.fiscal_year(self.book, 2026)
        report = services.report(self.book, start, end)
        self.assertEqual((report["income"], report["expense"], report["result"]), (D("150000.00"), D("35000.00"), D("115000.00")))
        self.assertEqual((report["tax_income"], report["tax_expense"], report["tax_base"]),
                         (D("100000.00"), D("25000.00"), D("75000.00")))
        self.assertEqual(report["flat_rate"][1], {"percent": 60, "expense": D("60000.00"), "tax_base": D("40000.00")})
        material = next(row for row in report["categories"] if row["code"] == "material")
        self.assertEqual((material["total"], material["count"]), (D("25000.00"), 2))
        self.assertEqual([row["month"] for row in report["months"]], ["2026-01", "2026-02", "2026-03"])
        self.assertEqual((report["drafts"], report["entries"]), (1, 5))


class ApiAndMcpTests(AccountingTestCase):
    def setUp(self):
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {RefreshToken.for_user(self.user).access_token}")

    def test_entries_over_the_api(self):
        base = "/api/v1/accounting/"
        self.assertEqual(self.client.get(f"{base}settings/").data["enabled"], True)
        created = self.client.post(f"{base}entries/", {
            "book_id": str(self.book.id), "date": "2026-03-01", "direction": "expense", "amount": "1210",
            "category_id": self.category("services").id, "description": "Hosting",
            "links": [{"url": "https://example.com/invoice", "label": "Faktura"}],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.content)
        self.assertEqual((created.data["number"], created.data["links"][0]["label"]), ("V20260001", "Faktura"))
        entry_url = f"{base}entries/{created.data['id']}/"
        patched = self.client.patch(entry_url, {"description": "Hosting 2026"}, format="json")
        self.assertEqual(patched.data["description"], "Hosting 2026")
        self.assertEqual(self.client.post(f"{base}entries/", {"book_id": str(self.book.id), "direction": "income",
                                                             "amount": "0", "date": "2026-01-01"}, format="json").status_code, 400)
        listed = self.client.get(f"{base}entries/?book={self.book.id}&q=hosting").data
        self.assertEqual(len(listed), 1)
        report = self.client.get(f"{base}books/{self.book.id}/report/?year=2026").data
        self.assertEqual(report["expense"], "1210.00")
        second_seller = Seller.objects.create(name="AstroMeters s.r.o.")
        book = self.client.post(f"{base}books/", {"seller_id": str(second_seller.id), "name": ""}, format="json")
        self.assertEqual((book.status_code, book.data["name"]), (201, "AstroMeters s.r.o."))
        targets = self.client.get(f"{base}link-targets/").data
        self.assertIn("warehouse.purchase", [item["key"] for item in targets])
        self.assertEqual(self.client.delete(entry_url).status_code, 204)

        # The module switch closes the API.
        AccountingSettings.objects.update(enabled=False)
        self.assertEqual(self.client.get(f"{base}entries/").status_code, 403)

    def test_entries_through_mcp(self):
        request = SimpleNamespace(auth=ServiceToken(scopes=["mcp:read", "mcp:write"], created_by=self.user))
        read, write = AccountingReadToolset(request=request), AccountingWriteToolset(request=request)
        self.assertEqual(read.list_accounting_books()[0]["name"], "Roman Dvořák")
        entry = write.create_accounting_entry("income", "2500", entry_date="2026-05-01", category="sales",
                                              counterparty="Hvězdárna", links=[{"url": "https://example.com", "label": "E-shop"}])
        self.assertEqual((entry["number"], entry["category_name"], entry["links"][0]["label"]),
                         ("P20260001", "Prodej zboží a služeb", "E-shop"))
        draft = write.create_accounting_entry("expense", "100", entry_date="2026-05-02", category="material", post=False)
        self.assertEqual(write.post_accounting_entries([draft["id"]])["posted"], ["V20260001"])
        updated = write.update_accounting_entry(entry["number"], description="Kamera")
        self.assertEqual(updated["description"], "Kamera")
        self.assertEqual(len(read.list_accounting_entries(direction="income")), 1)
        report = read.accounting_report(year=2026)
        self.assertEqual((report["income"], report["expense"]), ("2500.00", "100.00"))
        with self.assertRaises(ValueError):
            write.create_accounting_entry("income", "1", category="nope")
        self.assertIn("invoicing.order", [item["key"] for item in read.list_accounting_link_targets()])
        write.delete_accounting_entry(entry["id"])
        self.assertFalse(Entry.objects.filter(pk=entry["id"]).exists())
