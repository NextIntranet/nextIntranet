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

    def test_book_currency_is_the_base_one_from_the_list(self):
        Currency.objects.update_or_create(code="CZK", defaults={"rate_to_base": 1, "is_base": True})
        Currency.objects.update_or_create(code="EUR", defaults={"rate_to_base": 25})
        euro_seller = Seller.objects.create(name="EU s.r.o.", default_currency="EUR")
        book = services.create_book(euro_seller)
        self.assertEqual(book.currency, "CZK")
        with self.assertRaises(ValidationError):
            services.create_book(euro_seller, currency="XYZ")

        draft = services.create_entry(book, date=datetime.date(2026, 3, 1), direction="income", amount="100",
                                      currency="EUR", category=book.categories.get(code="sales").id, post=False)
        self.assertEqual(draft.amount_base, Decimal("2500.00"))
        services.set_book_currency(book, "EUR")
        draft.refresh_from_db()
        self.assertEqual((draft.rate, draft.amount_base), (Decimal("1"), Decimal("100.00")))

        services.post_entries([draft])
        with self.assertRaises(ValidationError):
            services.set_book_currency(book, "CZK")
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {RefreshToken.for_user(self.user).access_token}")
        response = client.patch(f"/api/v1/accounting/books/{book.id}/", {"currency": "CZK"}, format="json")
        self.assertEqual(response.status_code, 400)
        with self.assertRaises(ValidationError):
            services.create_entry(book, date=datetime.date(2026, 3, 1), direction="income", amount="1", currency="XYZ")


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
        self.book.sales_payments = "off"  # only the entry made here
        self.book.save()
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


class ProposalTests(AccountingTestCase):
    def make_invoice(self):
        order = sales.create_order(customer=self.customer, user=self.user)
        OrderItem.objects.create(order=order, position=1, name="AMASP01", quantity=1, unit_price=D("25000"))
        return order, sales.issue_document(order, "invoice")

    def test_sales_payment_proposes_a_draft_that_follows_it(self):
        from .models import EntrySource

        order, invoice = self.make_invoice()
        payment = sales.record_payment(order, "10000", datetime.date(2026, 3, 5), document=invoice)
        entry = Entry.objects.get(source=EntrySource.SALES_PAYMENT)
        self.assertEqual((entry.status, entry.direction, entry.amount, entry.number), (EntryStatus.DRAFT, "income", D("10000.00"), ""))
        self.assertEqual(entry.category.code, "sales")
        self.assertEqual(entry.counterparty, "Hvězdárna")
        self.assertEqual(sorted(link.target for link in entry.links.all()),
                         ["invoicing.customer", "invoicing.document", "invoicing.order", "invoicing.payment"])

        # A draft follows its payment; taking the payment back removes the draft.
        sales.update_payment(order, payment.id, amount="12000", paid_at=datetime.date(2026, 3, 6))
        entry.refresh_from_db()
        self.assertEqual((entry.amount, entry.date), (D("12000.00"), datetime.date(2026, 3, 6)))
        sales.remove_payment(order, payment.id)
        self.assertFalse(Entry.objects.filter(pk=entry.pk).exists())

        # A posted entry is the user's: it stays and is only flagged.
        refund = sales.record_payment(order, "-500", document=invoice)
        posted = Entry.objects.get(source=EntrySource.SALES_PAYMENT)
        self.assertEqual((posted.amount, posted.description), (D("-500.00"), f"Refund of Invoice {invoice.number}"))
        services.post_entries([posted])
        sales.remove_payment(order, refund.id)
        posted.refresh_from_db()
        self.assertTrue(posted.metadata["source_removed"])

    def test_book_decides_draft_posted_or_nothing(self):
        from .models import EntrySource

        order, invoice = self.make_invoice()
        self.book.sales_payments = "post"
        self.book.save()
        sales.record_payment(order, "1000", datetime.date(2026, 3, 5), document=invoice)
        self.assertEqual(Entry.objects.get(source=EntrySource.SALES_PAYMENT).number, "P20260001")

        self.book.sales_payments = "off"
        self.book.save()
        sales.record_payment(order, "1000", datetime.date(2026, 3, 6), document=invoice)
        self.assertEqual(Entry.objects.filter(source=EntrySource.SALES_PAYMENT).count(), 1)

        # Nothing at all while the module is off.
        AccountingSettings.objects.update(enabled=False)
        self.book.sales_payments = "propose"
        self.book.save()
        sales.record_payment(order, "1", datetime.date(2026, 3, 7), document=invoice)
        self.assertEqual(Entry.objects.filter(source=EntrySource.SALES_PAYMENT).count(), 1)

    def test_order_expense_proposes_an_expense(self):
        from nextintranet_invoicing.models import OrderExpense
        from .models import EntrySource

        order, _invoice = self.make_invoice()
        expense = OrderExpense.objects.create(order=order, date=datetime.date(2026, 3, 1), description="Kurýr",
                                              supplier="PPL", amount=D("250"))
        entry = Entry.objects.get(source=EntrySource.ORDER_EXPENSE)
        self.assertEqual((entry.direction, entry.amount, entry.counterparty, entry.category.code),
                         ("expense", D("250.00"), "PPL", "services"))
        self.assertEqual(entry.links.get().target, "invoicing.order")
        expense.amount = D("300")
        expense.save()
        entry.refresh_from_db()
        self.assertEqual(entry.amount, D("300.00"))
        expense.delete()
        self.assertFalse(Entry.objects.filter(pk=entry.pk).exists())

    def test_past_payments_are_proposed_on_request(self):
        from nextintranet_invoicing.models import OrderExpense

        order, invoice = self.make_invoice()
        AccountingSettings.objects.update(enabled=False)  # recorded before accounting was on
        sales.record_payment(order, "25000", datetime.date(2026, 2, 1), document=invoice)
        OrderExpense.objects.create(order=order, date=datetime.date(2026, 2, 2), description="Kopule", amount=D("900"))
        AccountingSettings.objects.update(enabled=True)
        self.assertEqual(Entry.objects.count(), 0)

        start, end = services.fiscal_year(self.book, 2026)
        from . import proposals
        self.assertEqual(proposals.propose_missing(self.book, start, end), {"sales_payments": 1, "order_expenses": 1})
        self.assertEqual(proposals.propose_missing(self.book, start, end), {"sales_payments": 0, "order_expenses": 0})
        self.assertEqual(Entry.objects.filter(status=EntryStatus.DRAFT).count(), 2)

        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {RefreshToken.for_user(self.user).access_token}")
        response = client.post(f"/api/v1/accounting/books/{self.book.id}/propose/", {"year": 2026}, format="json")
        self.assertEqual(response.data, {"sales_payments": 0, "order_expenses": 0})
        request = SimpleNamespace(auth=ServiceToken(scopes=["mcp:read", "mcp:write"], created_by=self.user))
        self.assertEqual(AccountingWriteToolset(request=request).propose_accounting_entries(year=2026),
                         {"sales_payments": 0, "order_expenses": 0})


class EntryNotesTests(AccountingTestCase):
    def test_comments_on_an_entry_follow_accounting_access(self):
        entry = services.create_entry(self.book, date=datetime.date(2026, 3, 1), direction="expense", amount="100",
                                      category=self.category("material").id)
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {RefreshToken.for_user(self.user).access_token}")
        created = client.post("/api/v1/core/notes/", {"target": "accounting.entry", "target_id": str(entry.id),
                                                 "body": "Faktura dorazí poštou."}, format="json")
        self.assertEqual(created.status_code, 201, created.content)
        listed = client.get(f"/api/v1/core/notes/?target=accounting.entry&target_id={entry.id}")
        self.assertEqual(listed.status_code, 200)
        self.assertEqual(len(listed.data["results"] if isinstance(listed.data, dict) else listed.data), 1)

        outsider = get_user_model().objects.create_user(username="sklad", email="s@example.com", password="x")
        UserAccessPermission.objects.create(user=outsider, area="warehouse", level="write")
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {RefreshToken.for_user(outsider).access_token}")
        self.assertEqual(client.get(f"/api/v1/core/notes/?target=accounting.entry&target_id={entry.id}").status_code, 403)

    def test_comments_and_counts_through_mcp_and_api(self):
        entry = services.create_entry(self.book, date=datetime.date(2026, 3, 2), direction="expense", amount="50",
                                      category=self.category("material").id)
        request = SimpleNamespace(auth=ServiceToken(scopes=["mcp:read", "mcp:write"], created_by=self.user))
        result = AccountingWriteToolset(request=request).add_accounting_entry_comment(entry.number, "Účtenka v šuplíku.")
        self.assertEqual([comment["body"] for comment in result["comments"]], ["Účtenka v šuplíku."])
        detail = AccountingReadToolset(request=request).get_accounting_entry(entry.number)
        self.assertEqual((detail["number"], len(detail["comments"]), detail["attachments"]), (entry.number, 1, []))
        with self.assertRaises(ValueError):
            AccountingWriteToolset(request=request).add_accounting_entry_comment(entry.number, " ")
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {RefreshToken.for_user(self.user).access_token}")
        row = client.get(f"/api/v1/accounting/entries/?book={self.book.id}").data[0]
        self.assertEqual((row["comments_count"], row["attachments_count"]), (1, 0))
