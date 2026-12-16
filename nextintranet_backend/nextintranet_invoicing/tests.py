import datetime
from decimal import Decimal
from types import SimpleNamespace

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import SimpleTestCase, TestCase
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from nextintranet_backend.models.serviceToken import ServiceToken
from nextintranet_backend.models.userAccessPermission import UserAccessPermission
from nextintranet_warehouse.models.component import Component

from . import services
from .calc import compute_totals, line_net
from .mcp_tools import SalesReadToolset, SalesWriteToolset
from .models import (
    CatalogItem,
    CatalogItemOption,
    Customer,
    DocumentStatus,
    NumberSeries,
    Order,
    OrderExpense,
    OrderItem,
    OrderItemExtra,
    OrderStatus,
    PaymentMethod,
    Seller,
    SellerBankAccount,
)
from .pdf import (
    czech_account_to_iban,
    document_render_data,
    payment_method_label,
    payment_qr_payload,
    render_document,
)

D = Decimal


class CalcTests(SimpleTestCase):
    def test_line_net_applies_discount_and_rounds_half_up(self):
        self.assertEqual(line_net("3", "33.335", "0"), D("100.01"))
        self.assertEqual(line_net("2", "100", "12.5"), D("175.00"))

    def test_vat_is_computed_per_rate_from_the_summed_base(self):
        lines = [
            {"quantity": 1, "unit_price": "0.33", "vat_rate": 21},
            {"quantity": 1, "unit_price": "0.33", "vat_rate": 21},
            {"quantity": 1, "unit_price": "0.33", "vat_rate": 21},
            {"quantity": 2, "unit_price": "50", "vat_rate": 12, "unit_cost": "30"},
        ]
        totals = compute_totals(lines, vat_payer=True)

        # 0.99 * 21 % = 0.2079 -> 0.21 (three separately rounded lines would give 0.07 * 3).
        self.assertEqual([row["vat"] for row in totals["vat_breakdown"]], [D("0.21"), D("12.00")])
        self.assertEqual(totals["total_net"], D("100.99"))
        self.assertEqual(totals["total"], D("113.20"))
        self.assertEqual(totals["total_cost"], D("60.00"))

    def test_non_payer_charges_no_vat_whatever_the_line_rates_say(self):
        totals = compute_totals([{"quantity": 2, "unit_price": "100", "vat_rate": 21}], vat_payer=False)

        self.assertEqual(totals["total"], D("200.00"))
        self.assertEqual(totals["total_vat"], D("0.00"))
        self.assertEqual(totals["vat_breakdown"], [])


class PaymentQrTests(SimpleTestCase):
    def test_czech_account_converts_to_iban(self):
        # Reference value published by the Czech National Bank for this account.
        self.assertEqual(czech_account_to_iban("19-2000145399/0800"), "CZ6508000000192000145399")
        self.assertEqual(czech_account_to_iban("not an account"), "")

    def test_foreign_currency_document_prints_the_iban_of_a_czech_account(self):
        from .pdf import printed_iban

        seller = {"bank_account": "19-2000145399/0800", "iban": ""}

        self.assertEqual(printed_iban(seller, "EUR"), "CZ65 0800 0000 1920 0014 5399")
        self.assertEqual(printed_iban(seller, "CZK"), "")
        self.assertEqual(printed_iban({**seller, "iban": "CZ00 1111"}, "EUR"), "CZ00 1111")

    def test_generated_iban_passes_the_mod_97_check(self):
        iban = czech_account_to_iban("2000145399 / 0800")

        self.assertEqual(iban[4:], "08000000002000145399")
        rearranged = iban[4:] + "".join(str(int(char, 36)) for char in iban[:4])
        self.assertEqual(int(rearranged) % 97, 1)

    def _data(self, **overrides):
        return {
            "doc_type": "invoice", "amount_due": "1210.00", "currency": "CZK",
            "payment_method": {"name": "Bankovním převodem", "name_en": "Bank transfer", "is_transfer": True},
            "language": "cs", "number": "20260001", "variable_symbol": "20260001",
            "due_date": datetime.date(2026, 12, 15),
            "seller": {"name": "Šroubek s.r.o.", "bank_account": "19-2000145399/0800", "iban": "", "swift": ""},
            **overrides,
        }

    def test_czk_document_gets_a_spayd_payload(self):
        self.assertEqual(
            payment_qr_payload(self._data()),
            "SPD*1.0*ACC:CZ6508000000192000145399*AM:1210.00*CC:CZK*X-VS:20260001*DT:20261215*MSG:Faktura 20260001",
        )

    def test_euro_payment_to_a_czech_account_stays_in_euros(self):
        # The account is a Czech one; the payer is still asked for euros, nothing is converted.
        self.assertEqual(
            payment_qr_payload(self._data(currency="EUR")),
            "SPD*1.0*ACC:CZ6508000000192000145399*AM:1210.00*CC:EUR*X-VS:20260001*DT:20261215*MSG:Faktura 20260001",
        )
        self.assertIn("*CC:USD*", payment_qr_payload(self._data(currency="USD")))

    def test_english_euro_document_gets_the_sepa_code(self):
        payload = payment_qr_payload(self._data(currency="EUR", language="en"))

        self.assertEqual(payload.split("\n")[:4], ["BCD", "002", "1", "SCT"])
        self.assertIn("EUR1210.00", payload)
        self.assertIn("Sroubek s.r.o.", payload)

    def test_no_qr_without_something_to_pay_by_transfer(self):
        self.assertIsNone(payment_qr_payload(self._data(doc_type="quote")))
        self.assertIsNone(payment_qr_payload(self._data(amount_due="0.00")))
        cash = {"name": "Hotově", "name_en": "Cash", "is_transfer": False}
        self.assertIsNone(payment_qr_payload(self._data(payment_method=cash)))
        self.assertIsNone(payment_qr_payload(self._data(currency="Kč")))


class NextNumberTests(SimpleTestCase):
    FEBRUARY = datetime.date(2026, 2, 14)

    def test_sequence_counts_within_the_month_when_the_format_has_one(self):
        number_format = "AM-{yy}{mm}{seq:02d}"
        taken = ["AM-260101", "AM-260102", "AM-260201", "XX-260209"]

        self.assertEqual(services.next_number(number_format, self.FEBRUARY, taken), "AM-260202")
        self.assertEqual(services.next_number(number_format, datetime.date(2026, 3, 1), taken), "AM-260301")
        self.assertEqual(services.number_prefix(number_format, self.FEBRUARY), "AM-2602")

    def test_sequence_outgrows_its_padding(self):
        taken = [f"AM-2602{seq:02d}" for seq in range(1, 100)]

        self.assertEqual(services.next_number("AM-{yy}{mm}{seq:02d}", self.FEBRUARY, taken), "AM-2602100")

    def test_document_number_can_follow_the_order_number(self):
        self.assertEqual(services.next_number("{order}P", self.FEBRUARY, [], "AM-260201"), "AM-260201P")
        self.assertEqual(services.next_number("{order}", self.FEBRUARY, ["AM-260201"], "AM-260201"), "AM-260201-2")
        self.assertEqual(
            services.next_number("{order}", self.FEBRUARY, ["AM-260201", "AM-260201-2"], "AM-260201"), "AM-260201-3"
        )

    def test_format_allows_only_known_tokens(self):
        self.assertEqual(services.validate_number_format("FV-{yy}{mm}-{seq:03d}"), "FV-{yy}{mm}-{seq:03d}")
        self.assertEqual(services.validate_number_format("{order}P", document=True), "{order}P")
        for bad in ("", "{year}", "{seq.__class__}", "{seq}{other}", "{seq", "{order}P"):
            with self.assertRaises(ValidationError, msg=bad):
                services.validate_number_format(bad)
        with self.assertRaises(ValidationError):
            services.validate_number_format("{year}", document=True)


class SalesTestCase(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = get_user_model().objects.create_user(
            username="seller", email="seller@example.com", password="x", first_name="Jana", last_name="Nová"
        )
        UserAccessPermission.objects.create(user=cls.user, area="sales", level="write")
        cls.seller = Seller.objects.create(
            name="Šroubek s.r.o.", street="Dlouhá 1", city="Praha", zip_code="110 00", company_id="12345678",
            vat_id="CZ12345678", is_vat_payer=True, is_default=True,
        )
        cls.account = SellerBankAccount.objects.create(
            seller=cls.seller, label="Běžný účet", currency="CZK", account_number="19-2000145399/0800",
            bank_name="Česká spořitelna", is_default=True,
        )
        cls.customer = Customer.objects.create(name="Odběratel a.s.", city="Brno", company_id="87654321")

    def make_order(self, **fields) -> Order:
        order = services.create_order(customer=self.customer, user=self.user, **fields)
        OrderItem.objects.create(order=order, position=1, name="Čidlo", quantity=2, unit_price=D("500"), vat_rate=21)
        OrderItem.objects.create(
            order=order, position=2, name="Montáž", quantity=1, unit_price=D("1000"), vat_rate=21,
            discount_percent=10, unit_cost=D("400"),
        )
        return order


class NumberingTests(SalesTestCase):
    def test_orders_without_a_series_use_the_built_in_numbering(self):
        first = services.create_order(customer=self.customer)
        second = services.create_order(customer=self.customer)
        year = datetime.date.today().year

        self.assertEqual((first.number, second.number), (f"{year}-001", f"{year}-002"))
        self.assertIsNone(first.series)
        self.assertEqual(first.currency, "CZK")

    def test_built_in_document_series_count_per_type_and_year(self):
        order = self.make_order()
        day = datetime.date(2026, 3, 1)

        first = services.issue_document(order, "invoice", issue_date=day)
        second = services.issue_document(order, "invoice", issue_date=day)
        quote = services.issue_document(order, "quote", issue_date=day)
        next_year = services.issue_document(order, "invoice", issue_date=datetime.date(2027, 1, 5))

        self.assertEqual((first.number, second.number), ("20260001", "20260002"))
        self.assertEqual(first.variable_symbol, "20260001")
        self.assertEqual(quote.number, "N20260001")
        self.assertEqual(next_year.number, "20270001")

    def test_typed_number_moves_the_sequence_forward(self):
        order = self.make_order()
        day = datetime.date(2026, 3, 1)

        services.issue_document(order, "invoice", issue_date=day, number="20260041")
        following = services.issue_document(order, "invoice", issue_date=day)

        self.assertEqual(following.number, "20260042")

    def test_series_numbers_orders_by_month_and_documents_after_the_order(self):
        series = NumberSeries.objects.create(
            name="AM", order_format="AM-{yy}{mm}{seq:02d}", quote_format="N{yy}{mm}{seq:02d}",
            proforma_format="{order}P", invoice_format="{order}", is_default=True,
        )
        today = datetime.date.today()
        month = f"{today.year % 100:02d}{today.month:02d}"

        first = self.make_order()
        second = services.create_order(customer=self.customer)
        self.assertEqual((first.number, second.number), (f"AM-{month}01", f"AM-{month}02"))
        self.assertEqual(first.series, series)

        day = datetime.date(2026, 2, 14)
        quote = services.issue_document(first, "quote", issue_date=day)
        proforma = services.issue_document(first, "proforma", issue_date=day)
        invoice = services.issue_document(first, "invoice", issue_date=day)
        self.assertEqual(
            (quote.number, proforma.number, invoice.number), ("N260201", f"AM-{month}01P", f"AM-{month}01")
        )
        self.assertEqual(proforma.variable_symbol, f"{month}01")

        # A second invoice of the same order cannot reuse the number.
        services.cancel_document(invoice)
        self.assertEqual(services.issue_document(first, "invoice", issue_date=day).number, f"AM-{month}01-2")

    def test_later_quotes_of_an_order_are_versions_of_its_first_quote(self):
        order = self.make_order()
        day = datetime.date(2026, 2, 14)

        first = services.issue_document(order, "quote", issue_date=day)
        second = services.issue_document(order, "quote", issue_date=day)
        third = services.issue_document(order, "quote", issue_date=datetime.date(2026, 5, 2))
        first.refresh_from_db()
        second.refresh_from_db()

        # The number stays the one of the first quote, whenever the later versions are issued.
        self.assertEqual((first.number, second.number, third.number), ("N20260001", "N20260001-2", "N20260001-3"))
        self.assertEqual(
            (first.status, second.status, third.status),
            (DocumentStatus.REPLACED, DocumentStatus.REPLACED, DocumentStatus.ISSUED),
        )
        # Versions do not use up the quote series: the next order gets the next number.
        other = self.make_order()
        self.assertEqual(services.issue_document(other, "quote", issue_date=day).number, "N20260002")

        # A replaced version is kept as it was; it cannot be updated or cancelled any more.
        self.assertTrue(render_document(first).startswith(b"%PDF"))
        with self.assertRaises(ValidationError):
            services.refresh_document(first)
        with self.assertRaises(ValidationError):
            services.cancel_document(second)

        # A cancelled version keeps its number, so the next one moves on.
        services.cancel_document(third)
        self.assertEqual(services.suggest_document_number(order, "quote", day), "N20260001-4")
        order.refresh_from_db()
        self.assertEqual(order.status, OrderStatus.QUOTED)

    def test_new_order_takes_the_series_its_seller_used_last(self):
        default = NumberSeries.objects.create(name="Default", order_format="D{seq:03d}", is_default=True)
        other = NumberSeries.objects.create(name="Other", order_format="O{seq:03d}")
        services.create_order(customer=self.customer, series=other)

        self.assertEqual(services.create_order(customer=self.customer).series, other)
        second_seller = Seller.objects.create(name="Druhý prodejce")
        self.assertEqual(services.create_order(customer=self.customer, seller=second_seller).series, default)

    def test_duplicate_numbers_are_rejected(self):
        order = self.make_order()
        services.issue_document(order, "invoice", number="20260001")

        with self.assertRaises(ValidationError):
            services.issue_document(order, "invoice", number="20260001")
        with self.assertRaises(ValidationError):
            services.create_order(customer=self.customer, number=order.number)


class DocumentFlowTests(SalesTestCase):
    def test_quote_then_proforma_then_invoice_moves_the_order_and_deducts_the_advance(self):
        order = self.make_order()

        quote = services.issue_document(order, "quote", user=self.user)
        order.refresh_from_db()
        self.assertEqual(order.status, OrderStatus.QUOTED)
        self.assertEqual(quote.total, D("2299.00"))  # (1000 + 900) * 1.21
        self.assertIsNone(quote.due_date)
        self.assertIsNotNone(quote.valid_until)

        proforma = services.issue_document(order, "proforma", user=self.user)
        order.refresh_from_db()
        self.assertEqual(order.status, OrderStatus.IN_PROGRESS)
        self.assertEqual(services.payment_summary(order)["state"], "awaiting")

        services.pay_document(proforma, datetime.date(2026, 3, 5))
        invoice = services.issue_document(order, "invoice", user=self.user)
        order.refresh_from_db()

        self.assertEqual(invoice.advance_deducted, D("2299.00"))
        self.assertEqual(invoice.amount_due, D("0.00"))
        self.assertEqual(invoice.status, DocumentStatus.PAID)
        self.assertEqual(invoice.snapshot["advances"][0]["number"], proforma.number)
        self.assertEqual(invoice.snapshot["issued_by"], "Jana Nová")
        self.assertEqual(order.status, OrderStatus.PAID)
        self.assertEqual(services.payment_summary(order)["state"], "paid")

    def test_unpaid_proforma_is_not_deducted_and_invoice_waits_for_payment(self):
        order = self.make_order()
        services.issue_document(order, "proforma")

        invoice = services.issue_document(order, "invoice", issue_date=datetime.date(2026, 3, 1))
        order.refresh_from_db()

        self.assertEqual(invoice.amount_due, D("2299.00"))
        self.assertEqual(invoice.due_date, datetime.date(2026, 3, 15))
        self.assertEqual(invoice.taxable_date, datetime.date(2026, 3, 1))
        self.assertEqual(order.status, OrderStatus.AWAITING_PAYMENT)
        self.assertFalse(order.is_editable)
        self.assertEqual(
            services.payment_summary(order, today=datetime.date(2026, 3, 20))["state"], "overdue"
        )

        services.pay_document(invoice)
        order.refresh_from_db()
        self.assertEqual(order.status, OrderStatus.PAID)

        services.unpay_document(invoice)
        order.refresh_from_db()
        self.assertEqual(order.status, OrderStatus.AWAITING_PAYMENT)

    def test_document_is_a_frozen_snapshot_of_the_order(self):
        order = self.make_order()
        invoice = services.issue_document(order, "invoice")

        order.items.update(unit_price=D("1"))
        self.customer.name = "Renamed"
        self.customer.save()
        invoice.refresh_from_db()

        self.assertEqual(invoice.total, D("2299.00"))
        self.assertEqual(invoice.snapshot["customer"]["name"], "Odběratel a.s.")
        self.assertEqual(invoice.snapshot["items"][1]["total_net"], "900.00")

    def test_sub_items_are_one_line_with_one_price_on_the_document(self):
        order = services.create_order(customer=self.customer)
        camera = OrderItem.objects.create(
            order=order, position=1, name="AMASP01", quantity=2, unit_price=D("25000"), list_price=D("26000"),
            vat_rate=21, discount_percent=10,
        )
        OrderItemExtra.objects.create(item=camera, position=1, name="Skleněná kopule", unit_price=D("1200"))
        OrderItemExtra.objects.create(item=camera, position=2, name="Rozšíření úložiště", unit_price=D("0"))

        invoice = services.issue_document(order, "invoice", user=self.user)
        line = invoice.snapshot["items"][0]

        # (25000 + 1200) × 2 − 10 %
        self.assertEqual((line["unit_price"], line["total_net"], invoice.total_net), ("26200.0000", "47160.00", D("47160.00")))
        self.assertEqual(line["base_price"], "25000.0000")
        self.assertEqual(line["extras"], [{"name": "Skleněná kopule", "unit_price": "1200.0000"},
                                          {"name": "Rozšíření úložiště", "unit_price": "0.0000"}])
        # The price list price is for the UI only and never reaches a document.
        self.assertNotIn("list_price", str(invoice.snapshot))
        self.assertTrue(render_document(invoice).startswith(b"%PDF"))

        OrderItemExtra.objects.create(item=camera, position=3, name=" ", unit_price=D("1"))
        with self.assertRaises(ValidationError):
            services.issue_document(order, "quote")

    def test_payments_without_a_document_refunds_and_overpayments(self):
        order = self.make_order()  # 2299.00 with VAT
        # Money that came before any document belongs to the order.
        advance = services.record_payment(order, "500", datetime.date(2026, 3, 1), note="Hotově")
        self.assertIsNone(advance.document)
        with self.assertRaises(ValidationError):
            services.record_payment(order)  # no amount and no document to pay off
        with self.assertRaises(ValidationError):
            services.record_payment(order, "0")
        summary = services.payment_summary(order)
        self.assertEqual((summary["state"], summary["paid_amount"], summary["unpaid_amount"]), ("none", D("500.00"), D("0")))

        proforma = services.issue_document(order, "proforma")
        summary = services.payment_summary(order)
        self.assertEqual((summary["paid_amount"], summary["unpaid_amount"]), (D("500.00"), D("1799.00")))

        # Paired with the proforma later: the proforma counts it, the order total stays.
        services.update_payment(order, advance.id, document=proforma.id, metadata={"bank_transaction_id": "TX-1"})
        proforma.refresh_from_db()
        self.assertEqual((services.paid_amount(proforma), proforma.status), (D("500.00"), DocumentStatus.ISSUED))

        # Paid over: the proforma is paid and the order shows the overpayment.
        services.record_payment(order, "2000", document=proforma)
        proforma.refresh_from_db()
        summary = services.payment_summary(order)
        self.assertEqual(proforma.status, DocumentStatus.PAID)
        self.assertEqual((summary["state"], summary["overpaid_amount"]), ("paid", D("201.00")))

        # The overpayment given back: a negative payment.
        services.record_payment(order, "-201", note="Vráceno")
        summary = services.payment_summary(order)
        self.assertEqual((summary["paid_amount"], summary["unpaid_amount"], summary["overpaid_amount"]),
                         (D("2299.00"), D("0"), D("0")))

        # A refund on the document itself reopens it.
        refund = services.record_payment(order, "-300", document=proforma)
        proforma.refresh_from_db()
        self.assertEqual(proforma.status, DocumentStatus.ISSUED)
        services.remove_payment(order, refund.id)
        proforma.refresh_from_db()
        self.assertEqual(proforma.status, DocumentStatus.PAID)

        # Moved off the document: it is no longer covered.
        services.update_payment(order, advance.id, document=None)
        proforma.refresh_from_db()
        self.assertEqual(proforma.status, DocumentStatus.ISSUED)

        # Payments go only to the order's live proformas and invoices.
        quote = services.issue_document(order, "quote")
        other = services.issue_document(self.make_order(), "proforma")
        for target in (quote.id, other.id):
            with self.assertRaises(ValidationError):
                services.update_payment(order, advance.id, document=target)

    def test_payment_amount_and_date_change_unless_an_invoice_deducted_it(self):
        order = self.make_order()  # 2299.00
        proforma = services.issue_document(order, "proforma")
        payment = services.record_payment(order, "2299", datetime.date(2026, 3, 1), document=proforma)
        proforma.refresh_from_db()
        self.assertEqual(proforma.status, DocumentStatus.PAID)

        services.update_payment(order, payment.id, amount="2000", paid_at=datetime.date(2026, 3, 2))
        payment.refresh_from_db()
        proforma.refresh_from_db()
        self.assertEqual((payment.amount, payment.date, proforma.status),
                         (D("2000.00"), datetime.date(2026, 3, 2), DocumentStatus.ISSUED))
        with self.assertRaises(ValidationError):
            services.update_payment(order, payment.id, amount="0")

        invoice = services.issue_document(order, "invoice")
        self.assertEqual(services.payment_lock(payment), invoice)
        for change in ({"amount": "1"}, {"paid_at": datetime.date(2026, 3, 3)}, {"document": None}):
            with self.assertRaises(ValidationError):
                services.update_payment(order, payment.id, **change)
        with self.assertRaises(ValidationError):
            services.remove_payment(order, payment.id)
        # The note and metadata still change.
        services.update_payment(order, payment.id, note="Záloha", metadata={"bank_transaction_id": "TX-9"})
        payment.refresh_from_db()
        self.assertEqual((payment.note, payment.metadata), ("Záloha", {"bank_transaction_id": "TX-9"}))
        from .serializers import OrderPaymentSerializer
        self.assertEqual(OrderPaymentSerializer(payment).data["locked_by"], invoice.number)

    def test_payment_on_a_cancelled_document_still_counts_for_the_order(self):
        order = self.make_order()
        first = services.issue_document(order, "proforma")
        services.pay_document(first, amount="2000")
        services.cancel_document(first)
        second = services.issue_document(order, "proforma")
        summary = services.payment_summary(order)
        self.assertEqual((summary["paid_amount"], summary["unpaid_amount"]), (D("2000.00"), D("299.00")))
        # It can be moved to the new proforma, but nothing new goes to the cancelled one.
        payment = first.payments.get()
        with self.assertRaises(ValidationError):
            services.record_payment(order, "1", document=first)
        services.update_payment(order, payment.id, document=second.id)
        self.assertEqual(services.paid_amount(second), D("2000.00"))

    def test_new_proforma_cancels_the_unpaid_ones_but_keeps_a_part_paid_one(self):
        order = self.make_order()
        first = services.issue_document(order, "proforma")
        part_paid = services.issue_document(order, "proforma")
        first.refresh_from_db()
        self.assertEqual(first.status, DocumentStatus.CANCELLED)

        services.pay_document(part_paid, amount=D("100"))
        latest = services.issue_document(order, "proforma")
        part_paid.refresh_from_db()
        self.assertEqual((part_paid.status, latest.status), (DocumentStatus.ISSUED, DocumentStatus.ISSUED))

        # Quotes and invoices leave proformas alone.
        services.issue_document(order, "quote")
        latest.refresh_from_db()
        self.assertEqual(latest.status, DocumentStatus.ISSUED)

    def test_part_paid_proforma_takes_the_new_amount_on_update(self):
        order = self.make_order()  # 2299.00 with VAT
        proforma = services.issue_document(order, "proforma")
        services.pay_document(proforma, amount=D("1000"))

        order.items.filter(name="Čidlo").update(unit_price=D("600"))  # +200 net, 2541.00 with VAT
        refreshed = services.refresh_document(proforma)
        self.assertEqual((refreshed.total, refreshed.status, services.remaining_amount(refreshed)),
                         (D("2541.00"), DocumentStatus.ISSUED, D("1541.00")))
        self.assertEqual(refreshed.snapshot["total"], "2541.00")

        # Lowered to exactly what was received: the proforma is paid.
        order.items.filter(name="Montáž").delete()
        order.items.filter(name="Čidlo").update(quantity=1, unit_price=D("826.4463"))  # 826.45 + 21 % = 1000.00
        paid = services.refresh_document(proforma)
        self.assertEqual((paid.total, paid.status), (D("1000.00"), DocumentStatus.PAID))

        # Below what was received: the proforma is paid and the rest shows on the order as paid over.
        order.items.filter(name="Čidlo").update(unit_price=D("100"))  # 121.00 with VAT
        over = services.refresh_document(services.pay_document(services.unpay_document(paid), amount=D("999")))
        self.assertEqual((over.total, over.status), (D("121.00"), DocumentStatus.PAID))
        summary = services.payment_summary(order)
        self.assertEqual((summary["state"], summary["unpaid_amount"], summary["overpaid_amount"]),
                         ("paid", D("0"), D("878.00")))

    def test_quote_can_be_refreshed_from_the_order_but_an_invoice_cannot(self):
        order = self.make_order()
        quote = services.issue_document(order, "quote")
        order.items.filter(position=1).update(quantity=4)

        services.refresh_document(quote)
        self.assertEqual(quote.total, D("3509.00"))  # (2000 + 900) * 1.21

        invoice = services.issue_document(order, "invoice")
        with self.assertRaises(ValidationError):
            services.refresh_document(invoice)

    def test_cancelling_the_only_invoice_reopens_the_order(self):
        order = self.make_order()
        invoice = services.issue_document(order, "invoice")

        services.cancel_document(invoice)
        order.refresh_from_db()

        self.assertEqual(order.status, OrderStatus.IN_PROGRESS)
        self.assertEqual(services.payment_summary(order)["state"], "none")

    def test_settled_proforma_cannot_be_cancelled_or_unpaid(self):
        order = self.make_order()
        proforma = services.issue_document(order, "proforma")
        services.pay_document(proforma)
        services.issue_document(order, "invoice")

        with self.assertRaises(ValidationError):
            services.cancel_document(proforma)
        with self.assertRaises(ValidationError):
            services.unpay_document(proforma)

    def test_invoice_can_be_paid_in_parts(self):
        order = self.make_order()
        invoice = services.issue_document(order, "invoice", issue_date=datetime.date(2026, 3, 1))

        invoice = services.pay_document(invoice, datetime.date(2026, 3, 5), "1000", note="Záloha", user=self.user)
        order.refresh_from_db()
        self.assertEqual(invoice.status, DocumentStatus.ISSUED)
        self.assertEqual((services.paid_amount(invoice), services.remaining_amount(invoice)), (D("1000.00"), D("1299.00")))
        self.assertEqual(order.status, OrderStatus.AWAITING_PAYMENT)
        summary = services.payment_summary(order, today=datetime.date(2026, 3, 6))
        self.assertEqual(
            (summary["state"], summary["paid_amount"], summary["unpaid_amount"]), ("partial", D("1000.00"), D("1299.00"))
        )
        # Past the due date the rest is overdue, whatever was paid before.
        self.assertEqual(services.payment_summary(order, today=datetime.date(2026, 4, 1))["state"], "overdue")

        with self.assertRaises(ValidationError):
            services.pay_document(invoice, amount="0")

        # Without an amount the rest is paid.
        invoice = services.pay_document(invoice, datetime.date(2026, 3, 9))
        order.refresh_from_db()
        self.assertEqual((invoice.status, invoice.paid_at), (DocumentStatus.PAID, datetime.date(2026, 3, 9)))
        self.assertEqual([payment.amount for payment in invoice.payments.all()], [D("1000.00"), D("1299.00")])
        self.assertEqual(order.status, OrderStatus.PAID)

        # Taking one payment back leaves the other and reopens the document.
        invoice = services.unpay_document(invoice, payment_id=invoice.payments.last().id)
        order.refresh_from_db()
        self.assertEqual((invoice.status, invoice.paid_at), (DocumentStatus.ISSUED, None))
        self.assertEqual(services.remaining_amount(invoice), D("1299.00"))
        self.assertEqual(order.status, OrderStatus.AWAITING_PAYMENT)
        with self.assertRaises(ValidationError):
            services.unpay_document(invoice, payment_id=0)

        invoice = services.unpay_document(invoice)
        self.assertEqual(invoice.payments.count(), 0)
        with self.assertRaises(ValidationError):
            services.unpay_document(invoice)

    def test_part_paid_proforma_is_deducted_by_what_was_received(self):
        order = self.make_order()
        proforma = services.issue_document(order, "proforma")
        services.pay_document(proforma, datetime.date(2026, 3, 5), "800")

        invoice = services.issue_document(order, "invoice")
        order.refresh_from_db()

        self.assertEqual((invoice.advance_deducted, invoice.amount_due), (D("800.00"), D("1499.00")))
        self.assertEqual(invoice.snapshot["advances"][0]["paid_at"], "2026-03-05")
        # The invoice now asks for the rest; the proforma's unpaid part is not counted again.
        summary = services.payment_summary(order)
        self.assertEqual((summary["paid_amount"], summary["unpaid_amount"]), (D("800.00"), D("1499.00")))
        with self.assertRaises(ValidationError):
            services.pay_document(proforma)

        services.pay_document(invoice)
        order.refresh_from_db()
        self.assertEqual(order.status, OrderStatus.PAID)
        self.assertEqual(services.payment_summary(order)["paid_amount"], D("2299.00"))

    def test_document_keeps_the_payment_method_it_was_issued_with(self):
        transfer = PaymentMethod.objects.get(is_default=True)
        cash = PaymentMethod.objects.get(name_en="Cash")
        order = self.make_order()
        self.assertEqual(order.payment_method, transfer)

        by_transfer = services.issue_document(order, "proforma")
        self.assertEqual(by_transfer.snapshot["payment_method"]["is_transfer"], True)
        self.assertIsNotNone(payment_qr_payload(document_render_data(by_transfer)))

        # The order's method is what its documents get, unless one is chosen when issuing.
        order.payment_method = cash
        order.language = "en"
        order.save()
        in_cash = services.issue_document(order, "invoice")
        data = document_render_data(in_cash)
        self.assertEqual(payment_method_label(data), "Cash")
        self.assertIsNone(payment_qr_payload(data))
        self.assertTrue(render_document(in_cash).startswith(b"%PDF"))
        services.cancel_document(in_cash)
        chosen = services.issue_document(order, "invoice", payment_method=transfer)
        self.assertEqual(payment_method_label(document_render_data(chosen)), "Bank transfer")

        # Renaming or removing the method later does not reach issued documents.
        services.refresh_document(by_transfer)
        cash.delete()
        transfer.name = "Převodem"
        transfer.save()
        in_cash.refresh_from_db()
        by_transfer.refresh_from_db()
        self.assertEqual(in_cash.snapshot["payment_method"]["name"], "Hotově")
        self.assertEqual(by_transfer.snapshot["payment_method"]["name"], "Bankovním převodem")
        order.refresh_from_db()
        self.assertIsNone(order.payment_method)

        self.assertEqual(services.find_payment_method("transfer"), transfer)
        self.assertEqual(services.find_payment_method("card").name, "Kartou")
        with self.assertRaises(ValidationError):
            services.find_payment_method("bitcoin")

    def test_documents_need_named_items_and_a_live_order(self):
        empty = services.create_order(customer=self.customer)
        with self.assertRaises(ValidationError):
            services.issue_document(empty, "quote")

        OrderItem.objects.create(order=empty, name="  ", quantity=1, unit_price=1)
        with self.assertRaises(ValidationError):
            services.issue_document(empty, "quote")

        cancelled = self.make_order()
        Order.objects.filter(pk=cancelled.pk).update(status=OrderStatus.CANCELLED)
        with self.assertRaises(ValidationError):
            services.issue_document(cancelled, "quote")

    def test_document_takes_the_account_for_its_currency_or_the_default_one(self):
        euro = SellerBankAccount.objects.create(
            seller=self.seller, label="EUR", currency="EUR", iban="DE89370400440532013000", swift="COBADEFF"
        )
        in_crowns = services.issue_document(self.make_order(), "invoice")
        in_euros = services.issue_document(self.make_order(currency="EUR"), "invoice")
        in_dollars = services.issue_document(self.make_order(currency="USD"), "invoice")

        self.assertEqual(in_crowns.snapshot["seller"]["bank_account"], "19-2000145399/0800")
        self.assertEqual(in_euros.snapshot["seller"]["iban"], "DE89370400440532013000")
        self.assertEqual(in_euros.snapshot["seller"]["bank_account_id"], str(euro.id))
        # No dollar account: the default one is used and the amount stays in dollars.
        self.assertEqual(in_dollars.snapshot["seller"]["bank_account"], "19-2000145399/0800")
        self.assertEqual((in_dollars.currency, in_dollars.amount_due), ("USD", D("2299.00")))
        self.assertIn("*AM:2299.00*CC:USD*", payment_qr_payload(document_render_data(in_dollars)))

    def test_account_can_be_chosen_when_issuing_and_survives_an_update(self):
        euro = SellerBankAccount.objects.create(seller=self.seller, currency="EUR", iban="DE89370400440532013000")
        order = self.make_order()

        proforma = services.issue_document(order, "proforma", bank_account_id=euro.id)
        self.assertEqual(proforma.snapshot["seller"]["iban"], "DE89370400440532013000")
        services.refresh_document(proforma)
        self.assertEqual(proforma.snapshot["seller"]["bank_account_id"], str(euro.id))

        foreign = SellerBankAccount.objects.create(seller=Seller.objects.create(name="Jiný"), iban="CZ00")
        with self.assertRaises(ValidationError):
            services.issue_document(order, "invoice", bank_account_id=foreign.id)

    def test_seller_without_accounts_still_issues_documents(self):
        self.seller.bank_accounts.all().delete()

        invoice = services.issue_document(self.make_order(), "invoice")

        self.assertIsNone(invoice.snapshot["seller"]["bank_account_id"])
        self.assertIsNone(payment_qr_payload(document_render_data(invoice)))
        self.assertTrue(render_document(invoice).startswith(b"%PDF"))

    def test_totals_include_expenses_and_margin(self):
        order = self.make_order()
        OrderExpense.objects.create(order=order, date=datetime.date(2026, 3, 1), description="Doprava", amount=D("150"))

        totals = services.order_totals(order)

        self.assertEqual(totals["total_net"], D("1900.00"))
        self.assertEqual(totals["total_cost"], D("400.00"))
        self.assertEqual(totals["expenses"], D("150.00"))
        self.assertEqual(totals["margin"], D("1350.00"))


class PdfTests(SalesTestCase):
    def test_every_document_type_renders_in_both_languages(self):
        for language in ("cs", "en"):
            order = self.make_order(language=language, note="Děkujeme za objednávku.\nDruhý řádek.")
            for doc_type in ("quote", "proforma", "invoice"):
                with self.subTest(language=language, doc_type=doc_type):
                    document = services.issue_document(order, doc_type, user=self.user)
                    content = render_document(document)
                    self.assertTrue(content.startswith(b"%PDF"))
                    self.assertGreater(len(content), 5000)

    def test_non_payer_and_preview_render(self):
        self.seller.is_vat_payer = False
        self.seller.save()
        order = self.make_order()

        document = services.build_document(order, "invoice", user=self.user)
        data = document_render_data(document, preview=True)

        self.assertEqual(document.total, D("1900.00"))
        self.assertEqual(data["vat_breakdown"], [])
        self.assertEqual(data["items"][0]["vat_rate"], "0")
        self.assertTrue(render_document(document, preview=True).startswith(b"%PDF"))

    def test_long_item_list_breaks_onto_more_pages(self):
        order = services.create_order(customer=self.customer)
        OrderItem.objects.bulk_create([
            OrderItem(order=order, position=index, name=f"Položka {index}", description="Popis " * 30,
                      quantity=1, unit_price=10, vat_rate=21)
            for index in range(60)
        ])

        content = render_document(services.issue_document(order, "invoice"))

        self.assertGreater(content.count(b"/Type /Page\n"), 2)


class ApiTests(SalesTestCase):
    def setUp(self):
        self.client = APIClient()
        self.login(self.user)

    def login(self, user):
        # The login middleware in front of DRF only accepts a real JWT.
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {RefreshToken.for_user(user).access_token}")

    def test_order_lifecycle_over_the_api(self):
        component = Component.objects.create(name="NTC 10k", selling_price=42.5, internal_price=20)

        created = self.client.post(
            "/api/v1/invoicing/orders/", {"customer_id": str(self.customer.id), "title": "Dodávka"}, format="json"
        )
        self.assertEqual(created.status_code, 201, created.content)
        order_url = f"/api/v1/invoicing/orders/{created.data['id']}/"
        self.assertEqual(created.data["seller"]["name"], "Šroubek s.r.o.")
        self.assertEqual(created.data["created_by_name"], "Jana Nová")

        stock = self.client.post(f"{order_url}items/", {"component_id": str(component.id), "quantity": 10}, format="json")
        self.assertEqual(stock.status_code, 201, stock.content)
        item = stock.data["items"][0]
        self.assertEqual((item["name"], item["unit_price"], item["vat_rate"], item["unit_cost"]),
                         ("NTC 10k", "42.5000", "21.00", "20.0000"))

        manual = self.client.post(f"{order_url}items/", {"name": "Doprava", "unit_price": "100"}, format="json")
        self.assertEqual([row["position"] for row in manual.data["items"]], [1, 2])

        patched = self.client.patch(f"{order_url}items/{item['id']}/", {"discount_percent": "10"}, format="json")
        self.assertEqual(patched.data["items"][0]["total_net"], "382.50")
        self.assertEqual(patched.data["totals"]["total"], "583.83")  # (382.50 + 100) * 1.21

        defaults = self.client.get(f"{order_url}document-defaults/?doc_type=invoice")
        self.assertTrue(defaults.data["number"].endswith("0001"))

        # The browser asks for PDFs with this Accept header; a bare "application/pdf" is a 406.
        as_pdf = {"HTTP_ACCEPT": "application/pdf, */*"}
        preview = self.client.get(f"{order_url}preview/invoice/", **as_pdf)
        self.assertEqual(preview["Content-Type"], "application/pdf")

        issued = self.client.post(f"{order_url}documents/", {"doc_type": "invoice"}, format="json")
        self.assertEqual(issued.status_code, 201, issued.content)
        self.assertEqual(issued.data["status"], "awaiting_payment")
        document = issued.data["documents"][0]

        locked = self.client.post(f"{order_url}items/", {"name": "Late"}, format="json")
        self.assertEqual(locked.status_code, 400)

        pdf = self.client.get(f"/api/v1/invoicing/documents/{document['id']}/pdf/", **as_pdf)
        self.assertEqual(pdf.status_code, 200)
        self.assertIn("faktura-danovy-doklad", pdf["Content-Disposition"])

        paid = self.client.post(f"/api/v1/invoicing/documents/{document['id']}/pay/", {"paid_at": "2026-03-09"}, format="json")
        self.assertEqual((paid.data["status"], paid.data["paid_at"]), ("paid", "2026-03-09"))
        self.assertEqual(self.client.get(order_url).data["status"], "paid")

        self.assertEqual(self.client.delete(order_url).status_code, 409)
        listed = self.client.get("/api/v1/invoicing/orders/?search=dodáv")
        self.assertEqual(len(listed.data), 1)
        self.assertEqual(listed.data[0]["payment"]["state"], "paid")

    def test_sub_items_of_a_line_are_edited_over_the_api(self):
        catalog = CatalogItem.objects.create(name="AMASP01", prices={"CZK": "25000"})
        dome = CatalogItemOption.objects.create(item=catalog, name="Skleněná kopule", prices={"CZK": "1200"})
        order = services.create_order(customer=self.customer)
        base = f"/api/v1/invoicing/orders/{order.id}/items/"
        line = self.client.post(base, {"catalog_item_id": str(catalog.id)}, format="json").data["items"][0]
        extras_url = f"{base}{line['id']}/extras/"

        from_option = self.client.post(extras_url, {"option_id": dome.id}, format="json")
        self.assertEqual(from_option.status_code, 201, from_option.content)
        custom = self.client.post(extras_url, {"name": "Montáž na stožár", "unit_price": "800"}, format="json").data
        line = custom["items"][0]
        self.assertEqual([(extra["name"], extra["unit_price"], extra["list_price"]) for extra in line["extras"]],
                         [("Skleněná kopule", "1200.0000", "1200.0000"), ("Montáž na stožár", "800.0000", None)])
        # A sub-item without a price list price leaves the line without one to compare to.
        self.assertEqual((line["full_unit_price"], line["full_list_price"]), ("27000.0000", None))
        # The typed-in sub-item has nothing to differ from; the rest matches the price list.
        self.assertEqual(line["list_difference"], "0.0000")
        self.assertEqual(custom["totals"]["total_net"], "27000.00")

        dome_extra, mount = line["extras"]
        self.client.delete(f"{extras_url}{mount['id']}/")
        patched = self.client.patch(f"{extras_url}{dome_extra['id']}/", {"unit_price": "1000"}, format="json").data
        line = patched["items"][0]
        self.assertEqual((line["full_unit_price"], line["full_list_price"], line["list_difference"]),
                         ("26000.0000", "26200.0000", "-200.0000"))
        # A sub-item can lower the price: a discount such as "Extra sale".
        sale = self.client.post(extras_url, {"name": "Extra sale", "unit_price": "-1500"}, format="json")
        self.assertEqual(sale.status_code, 201, sale.content)
        self.assertEqual(sale.data["items"][0]["full_unit_price"], "24500.0000")
        self.client.delete(f"{extras_url}{sale.data['items'][0]['extras'][-1]['id']}/")

        # An option of another price list item, or any option on a manual line, is refused.
        manual = self.client.post(base, {"name": "Ruční"}, format="json").data["items"][1]
        self.assertEqual(self.client.post(f"{base}{manual['id']}/extras/", {"option_id": dome.id}, format="json").status_code, 400)
        other_order = services.create_order(customer=self.customer)
        self.assertEqual(
            self.client.patch(f"/api/v1/invoicing/orders/{other_order.id}/items/{line['id']}/extras/{dome_extra['id']}/",
                              {"unit_price": "1"}, format="json").status_code,
            404,
        )

        order.status = OrderStatus.PAID
        order.save()
        self.assertEqual(self.client.post(extras_url, {"name": "Pozdě"}, format="json").status_code, 400)

    def test_order_payments_over_the_api(self):
        order = self.make_order()
        proforma = services.issue_document(order, "proforma")
        url = f"/api/v1/invoicing/orders/{order.id}/payments/"

        loose = self.client.post(url, {"amount": "300", "paid_at": "2026-03-01", "note": "Hotově"}, format="json")
        self.assertEqual(loose.status_code, 201, loose.content)
        payment = loose.data["payments"][0]
        self.assertEqual((payment["document_id"], payment["amount"], payment["note"]), (None, "300.00", "Hotově"))
        self.assertEqual(loose.data["payment"]["paid_amount"], "300.00")

        paired = self.client.patch(f"{url}{payment['id']}/", {"document_id": str(proforma.id)}, format="json").data
        self.assertEqual((paired["payments"][0]["document_number"], paired["payments"][0]["document_type"]),
                         (proforma.number, "proforma"))
        rest = self.client.post(url, {"document_id": str(proforma.id)}, format="json").data  # pays what is left
        self.assertEqual(rest["documents"][0]["status"], "paid")
        refund = self.client.post(url, {"amount": "-100", "note": "Vráceno"}, format="json").data
        self.assertEqual(refund["payment"]["unpaid_amount"], "100.00")
        self.assertEqual(self.client.post(url, {"amount": "abc"}, format="json").status_code, 400)

        detached = self.client.patch(f"{url}{payment['id']}/", {"document_id": None}, format="json").data
        self.assertIsNone(next(p for p in detached["payments"] if p["id"] == payment["id"])["document_id"])
        self.assertEqual(self.client.delete(f"{url}{payment['id']}/").status_code, 200)
        self.assertEqual(self.client.delete(f"/api/v1/invoicing/orders/{order.id}/").status_code, 409)

    def test_payment_note_and_metadata_can_be_changed(self):
        order = self.make_order()
        proforma = services.issue_document(order, "proforma")
        url = f"/api/v1/invoicing/documents/{proforma.id}/"
        paid = self.client.post(f"{url}pay/", {"amount": "100", "note": "Záloha", "metadata": {"source": "manual"}},
                                format="json")
        self.assertEqual(paid.status_code, 200, paid.content)
        payment = paid.data["payments"][0]
        self.assertEqual((payment["note"], payment["metadata"]), ("Záloha", {"source": "manual"}))

        changed = self.client.patch(
            f"{url}payments/{payment['id']}/",
            {"note": "Záloha převodem", "metadata": {"bank_transaction_id": "TX-42", "source": None}},
            format="json",
        )
        self.assertEqual(changed.status_code, 200, changed.content)
        self.assertEqual((changed.data["payments"][0]["note"], changed.data["payments"][0]["metadata"]),
                         ("Záloha převodem", {"bank_transaction_id": "TX-42"}))
        # The amount stays; only the note and the metadata change.
        self.assertEqual(changed.data["paid_amount"], "100.00")
        self.assertEqual(self.client.patch(f"{url}payments/{payment['id']}/", {"metadata": "x"}, format="json").status_code, 400)
        self.assertEqual(self.client.patch(f"{url}payments/999999/", {"note": "x"}, format="json").status_code, 400)

        # Pairing still works once the document is cancelled.
        services.cancel_document(proforma)
        late = self.client.patch(f"{url}payments/{payment['id']}/", {"metadata": {"matched": True}}, format="json")
        self.assertEqual(late.data["payments"][0]["metadata"], {"bank_transaction_id": "TX-42", "matched": True})

    def test_overlapping_field_saves_do_not_undo_each_other(self):
        from .serializers import OrderItemSerializer
        from .views import _save_changes

        item = self.make_order().items.first()
        loaded_earlier = OrderItem.objects.get(pk=item.pk)
        OrderItem.objects.filter(pk=item.pk).update(unit="hod")  # another request saved meanwhile

        serializer = OrderItemSerializer(loaded_earlier, data={"quantity": "3"}, partial=True)
        serializer.is_valid(raise_exception=True)
        _save_changes(serializer)

        item.refresh_from_db()
        self.assertEqual((item.unit, item.quantity), ("hod", D("3")))

    def test_module_can_be_switched_off_by_a_sales_admin_only(self):
        from rest_framework.exceptions import PermissionDenied

        url = "/api/v1/invoicing/settings/"
        self.assertEqual(self.client.get(url).data, {"enabled": True, "can_manage": False})
        self.assertEqual(self.client.patch(url, {"enabled": False}, format="json").status_code, 403)

        admin = get_user_model().objects.create_user(username="boss", email="b@example.com", password="x")
        UserAccessPermission.objects.create(user=admin, area="sales", level="admin")
        self.login(admin)
        switched = self.client.patch(url, {"enabled": False}, format="json")
        self.assertEqual(switched.data, {"enabled": False, "can_manage": True})

        # Off means off for everyone: API, notes on orders and MCP alike.
        order = self.make_order()
        closed = self.client.get("/api/v1/invoicing/orders/")
        self.assertEqual(closed.status_code, 403)
        self.assertIn("turned off", closed.data["detail"])
        target = {"target": "invoicing.order", "target_id": str(order.id)}
        self.assertEqual(self.client.get("/api/v1/core/notes/", target).status_code, 403)
        toolset = SalesReadToolset(request=SimpleNamespace(auth=ServiceToken(scopes=["mcp:read"])))
        with self.assertRaises(PermissionDenied):
            toolset.list_sales_orders()

        self.client.patch(url, {"enabled": True}, format="json")
        self.assertEqual(self.client.get("/api/v1/invoicing/orders/").status_code, 200)

    def test_order_language_is_chosen_once_and_used_by_all_its_documents(self):
        created = self.client.post(
            "/api/v1/invoicing/orders/", {"customer_id": str(self.customer.id), "language": "en"}, format="json"
        )
        self.assertEqual(created.data["language"], "en")
        order = Order.objects.get(pk=created.data["id"])
        OrderItem.objects.create(order=order, name="Sensor", quantity=1, unit_price=100, vat_rate=21)

        quote = services.issue_document(order, "quote")
        invoice = services.issue_document(order, "invoice")
        self.assertEqual((quote.snapshot["language"], invoice.snapshot["language"]), ("en", "en"))

        pdf = self.client.get(
            f"/api/v1/invoicing/documents/{invoice.id}/pdf/", HTTP_ACCEPT="application/pdf, */*"
        )
        self.assertIn("invoice-tax-document", pdf["Content-Disposition"])

        bad = self.client.post(
            "/api/v1/invoicing/orders/", {"customer_id": str(self.customer.id), "language": "de"}, format="json"
        )
        self.assertEqual(bad.status_code, 400)

    def test_sales_area_permission_is_required(self):
        outsider = get_user_model().objects.create_user(username="outsider", email="o@example.com", password="x")
        reader = get_user_model().objects.create_user(username="reader", email="r@example.com", password="x")
        UserAccessPermission.objects.create(user=reader, area="sales", level="read")

        self.login(outsider)
        self.assertEqual(self.client.get("/api/v1/invoicing/orders/").status_code, 403)

        self.login(reader)
        self.assertEqual(self.client.get("/api/v1/invoicing/orders/").status_code, 200)
        denied = self.client.post("/api/v1/invoicing/customers/", {"name": "X"}, format="json")
        self.assertEqual(denied.status_code, 403)

    def test_used_seller_and_series_are_protected(self):
        series = NumberSeries.objects.create(name="AM", order_format="AM-{yy}{mm}{seq:02d}")
        order = self.make_order(series=series)

        for url in (f"/api/v1/invoicing/sellers/{self.seller.id}/", f"/api/v1/invoicing/number-series/{series.id}/"):
            self.assertEqual(self.client.delete(url).status_code, 409, url)
        order.delete()
        self.assertEqual(self.client.delete(f"/api/v1/invoicing/number-series/{series.id}/").status_code, 204)

    def test_seller_bank_accounts_are_saved_with_the_profile(self):
        url = f"/api/v1/invoicing/sellers/{self.seller.id}/"
        current = self.client.get(url).data["bank_accounts"]
        self.assertEqual([(row["label"], row["currency"], row["is_default"]) for row in current], [("Běžný účet", "CZK", True)])

        saved = self.client.patch(
            url,
            {"bank_accounts": [
                {"id": current[0]["id"], "label": "Koruny", "currency": "CZK", "account_number": "19-2000145399/0800"},
                {"label": "Eura", "currency": "eur", "iban": "DE89370400440532013000", "swift": "COBADEFF"},
            ]},
            format="json",
        )
        self.assertEqual(saved.status_code, 200, saved.content)
        accounts = saved.data["bank_accounts"]
        self.assertEqual([(row["label"], row["currency"], row["is_default"]) for row in accounts],
                         [("Koruny", "CZK", True), ("Eura", "EUR", False)])
        self.assertEqual(accounts[0]["id"], current[0]["id"])  # updated in place, not recreated

        # A list without an account removes it; the one that stays becomes the default.
        trimmed = self.client.patch(url, {"bank_accounts": [accounts[1]]}, format="json")
        self.assertEqual([(row["label"], row["is_default"]) for row in trimmed.data["bank_accounts"]], [("Eura", True)])

        empty = self.client.patch(url, {"bank_accounts": [{"label": "Nic"}]}, format="json")
        self.assertEqual(empty.status_code, 400)
        unknown = self.client.patch(url, {"bank_accounts": [{"currency": "XXX", "iban": "CZ00"}]}, format="json")
        self.assertEqual(unknown.status_code, 400)
        # Other fields can be saved without touching the accounts.
        self.assertEqual(len(self.client.patch(url, {"phone": "123"}, format="json").data["bank_accounts"]), 1)

    def test_issue_dialog_is_offered_the_account_for_the_order_currency(self):
        euro = SellerBankAccount.objects.create(seller=self.seller, currency="EUR", iban="DE89370400440532013000")
        order = self.make_order(currency="EUR")
        url = f"/api/v1/invoicing/orders/{order.id}/"

        defaults = self.client.get(f"{url}document-defaults/?doc_type=invoice")
        self.assertEqual(str(defaults.data["bank_account_id"]), str(euro.id))

        issued = self.client.post(
            f"{url}documents/", {"doc_type": "invoice", "bank_account_id": str(self.account.id)}, format="json"
        )
        self.assertEqual(issued.status_code, 201, issued.content)
        document = order.documents.get()
        self.assertEqual(document.snapshot["seller"]["bank_account"], "19-2000145399/0800")
        self.assertEqual((document.currency, document.amount_due), ("EUR", D("2299.00")))

    def test_number_series_formats_are_validated(self):
        url = "/api/v1/invoicing/number-series/"

        bad_order = self.client.post(url, {"name": "X", "order_format": "{order}-{seq}"}, format="json")
        self.assertEqual(bad_order.status_code, 400)
        self.assertIn("order_format", bad_order.data)
        bad_token = self.client.post(url, {"name": "X", "invoice_format": "{seq.__class__}"}, format="json")
        self.assertEqual(bad_token.status_code, 400)

        created = self.client.post(
            url,
            {"name": "AM", "order_format": "AM-{yy}{mm}{seq:02d}", "proforma_format": "{order}P", "invoice_format": "{order}"},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.content)
        self.assertRegex(created.data["next_order_number"], r"^AM-\d{4}01$")

        order = self.client.post(
            "/api/v1/invoicing/orders/",
            {"customer_id": str(self.customer.id), "series_id": created.data["id"]},
            format="json",
        )
        self.assertEqual(order.data["number"], created.data["next_order_number"])
        self.assertEqual(order.data["series_name"], "AM")

    def test_order_number_can_be_corrected_but_stays_unique(self):
        first = self.make_order()
        second = self.make_order()
        url = f"/api/v1/invoicing/orders/{second.id}/"

        self.assertEqual(self.client.patch(url, {"number": first.number}, format="json").status_code, 400)
        self.assertEqual(self.client.patch(url, {"number": " "}, format="json").status_code, 400)
        renamed = self.client.patch(url, {"number": "AM-260205"}, format="json")
        self.assertEqual(renamed.data["number"], "AM-260205")

    def test_price_list_item_prefills_an_order_line(self):
        created = self.client.post(
            "/api/v1/invoicing/catalog-items/",
            {"name": "Vývoj firmware", "description": "Hodinová sazba", "unit": "hod",
             "prices": {"CZK": "1500"}, "unit_cost": "600"},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.content)
        found = self.client.get("/api/v1/invoicing/catalog-items/?search=firm&active=1")
        self.assertEqual([row["name"] for row in found.data], ["Vývoj firmware"])
        self.assertIsNone(found.data[0]["price"])

        order = services.create_order(customer=self.customer)
        url = f"/api/v1/invoicing/orders/{order.id}/items/"
        added = self.client.post(url, {"catalog_item_id": created.data["id"], "quantity": "4"}, format="json")
        self.assertEqual(added.status_code, 201, added.content)
        item = added.data["items"][0]
        self.assertEqual(
            (item["name"], item["description"], item["unit"], item["unit_price"], item["vat_rate"], item["unit_cost"]),
            ("Vývoj firmware", "Hodinová sazba", "hod", "1500.0000", "21.00", "600.0000"),
        )
        self.assertEqual(item["total_net"], "6000.00")

        # The item's own VAT rate wins over the seller default; a later price change leaves the order alone.
        CatalogItem.objects.filter(pk=created.data["id"]).update(vat_rate=12, prices={"CZK": "9"})
        again = self.client.post(url, {"catalog_item_id": created.data["id"]}, format="json")
        self.assertEqual([row["vat_rate"] for row in again.data["items"]], ["21.00", "12.00"])
        self.assertEqual(again.data["items"][0]["unit_price"], "1500.0000")

        missing = self.client.post(url, {"catalog_item_id": "not-a-uuid"}, format="json")
        self.assertEqual(missing.status_code, 400)

    def test_price_list_item_has_a_price_per_currency(self):
        from nextintranet_warehouse.models.currency import Currency

        Currency.objects.filter(code="EUR").update(rate_to_base=25)
        url = "/api/v1/invoicing/catalog-items/"
        created = self.client.post(
            url, {"name": "Servis", "prices": {"czk": "1500", "EUR": "70"}, "unit_cost": "500"}, format="json"
        )
        self.assertEqual(created.data["prices"], {"CZK": "1500.0000", "EUR": "70.0000"})
        item_url = f"{url}{created.data['id']}/"

        # Prices are saved one field at a time: the others stay, a null removes one.
        self.assertEqual(
            self.client.patch(item_url, {"prices": {"USD": "80"}}, format="json").data["prices"],
            {"CZK": "1500.0000", "EUR": "70.0000", "USD": "80.0000"},
        )
        self.assertEqual(
            self.client.patch(item_url, {"prices": {"EUR": None}, "unit": "hod"}, format="json").data["prices"],
            {"CZK": "1500.0000", "USD": "80.0000"},
        )
        self.assertEqual(self.client.patch(item_url, {"prices": {"XXX": "1"}}, format="json").status_code, 400)

        # An entered price is used as it is; a missing one is converted from the base currency.
        listed = {row["price"]["currency"]: row["price"] for row in (
            self.client.get(url + "?currency=USD").data[0], self.client.get(url + "?currency=eur").data[0]
        )}
        self.assertEqual(listed["USD"], {"currency": "USD", "unit_price": "80.0000", "converted": False})
        self.assertEqual(listed["EUR"], {"currency": "EUR", "unit_price": "60.00", "converted": True})

        order = services.create_order(customer=self.customer, currency="EUR")
        added = self.client.post(
            f"/api/v1/invoicing/orders/{order.id}/items/", {"catalog_item_id": created.data["id"]}, format="json"
        )
        line = added.data["items"][0]
        self.assertEqual((line["unit_price"], line["unit_cost"]), ("60.0000", "20.0000"))  # 1500 / 25, 500 / 25

    def test_price_list_item_options_raise_the_price_and_are_named_on_the_line(self):
        from nextintranet_warehouse.models.currency import Currency

        Currency.objects.filter(code="EUR").update(rate_to_base=25)
        url = "/api/v1/invoicing/catalog-items/"
        camera = self.client.post(
            url, {"name": "Kamera", "description": "Allsky", "prices": {"CZK": "20000"}}, format="json"
        ).data
        item_url = f"{url}{camera['id']}/"

        with_first = self.client.post(f"{item_url}options/", {"name": "Čip A", "prices": {"CZK": "3000"}}, format="json")
        self.assertEqual(with_first.status_code, 201, with_first.content)
        with_both = self.client.post(
            f"{item_url}options/", {"name": "Čip B", "prices": {"CZK": "5000", "EUR": "210"}}, format="json"
        ).data
        chip_a, chip_b = with_both["options"]
        self.assertEqual([(option["name"], option["position"]) for option in with_both["options"]],
                         [("Čip A", 1), ("Čip B", 2)])

        # Options are edited one field at a time, like the item itself.
        edited = self.client.patch(f"{item_url}options/{chip_a['id']}/", {"prices": {"EUR": "125"}}, format="json")
        self.assertEqual(edited.data["options"][0]["prices"], {"CZK": "3000.0000", "EUR": "125.0000"})
        self.client.patch(f"{item_url}options/{chip_a['id']}/", {"prices": {"EUR": None}}, format="json")

        # An option always has a price: none to start with is refused, and so is removing the last one.
        unpriced = self.client.post(f"{item_url}options/", {"name": "Zadarmo?"}, format="json")
        self.assertEqual(unpriced.status_code, 400)
        self.assertIn("prices", unpriced.data)
        last_removed = self.client.patch(
            f"{item_url}options/{chip_a['id']}/", {"prices": {"CZK": None}}, format="json"
        )
        self.assertEqual(last_removed.status_code, 400)
        free = self.client.patch(f"{item_url}options/{chip_a['id']}/", {"prices": {"CZK": "0"}}, format="json")
        self.assertEqual(free.data["options"][0]["prices"], {"CZK": "0.0000"})
        self.client.patch(f"{item_url}options/{chip_a['id']}/", {"prices": {"CZK": "3000"}}, format="json")
        self.assertEqual(len(self.client.get(item_url).data["options"]), 2)

        # What an order in EUR would get: entered prices as they are, the rest converted.
        in_euro = self.client.get(url + "?currency=EUR").data[0]
        self.assertEqual(in_euro["price"], {"currency": "EUR", "unit_price": "800.00", "converted": True})
        self.assertEqual([option["price"]["converted"] for option in in_euro["options"]], [True, False])

        order = services.create_order(customer=self.customer)
        items_url = f"/api/v1/invoicing/orders/{order.id}/items/"
        plain = self.client.post(items_url, {"catalog_item_id": camera["id"]}, format="json").data["items"][-1]
        self.assertEqual((plain["unit_price"], plain["description"]), ("20000.0000", "Allsky"))
        self.assertEqual((plain["catalog_item_id"], plain["list_price"], plain["extras"]), (camera["id"], "20000.0000", []))
        manual = self.client.post(items_url, {"name": "Ruční", "unit_price": "5"}, format="json").data["items"][-1]
        self.assertEqual((manual["list_price"], manual["list_difference"]), (None, None))
        chosen = self.client.post(
            items_url, {"catalog_item_id": camera["id"], "option_ids": [chip_a["id"], chip_b["id"]]}, format="json"
        ).data["items"][-1]
        # The ticked options become sub-items; the base price and the description stay the item's own.
        self.assertEqual((chosen["unit_price"], chosen["description"]), ("20000.0000", "Allsky"))
        self.assertEqual(
            [(extra["option_id"], extra["name"], extra["unit_price"], extra["list_price"]) for extra in chosen["extras"]],
            [(chip_a["id"], "Čip A", "3000.0000", "3000.0000"), (chip_b["id"], "Čip B", "5000.0000", "5000.0000")],
        )
        self.assertEqual((chosen["full_unit_price"], chosen["full_list_price"], chosen["total_net"]),
                         ("28000.0000", "28000.0000", "28000.00"))

        # Prices typed for the options in the dialog replace the price list ones, which stay as the reference.
        typed = self.client.post(
            items_url,
            {"catalog_item_id": camera["id"], "option_ids": [chip_a["id"], chip_b["id"]],
             "option_prices": {str(chip_a["id"]): "2500.5", str(chip_b["id"]): "0"}},
            format="json",
        ).data["items"][-1]
        self.assertEqual([(extra["unit_price"], extra["list_price"]) for extra in typed["extras"]],
                         [("2500.5000", "3000.0000"), ("0.0000", "5000.0000")])
        self.assertEqual((typed["full_unit_price"], typed["full_list_price"]), ("22500.5000", "28000.0000"))
        bad = self.client.post(
            items_url,
            {"catalog_item_id": camera["id"], "option_ids": [chip_a["id"]], "option_prices": {str(chip_a["id"]): "x"}},
            format="json",
        )
        self.assertEqual(bad.status_code, 400)

        english = services.create_order(customer=self.customer, currency="EUR", language="en")
        in_english = self.client.post(
            f"/api/v1/invoicing/orders/{english.id}/items/",
            {"catalog_item_id": camera["id"], "option_ids": [chip_b["id"]]}, format="json",
        ).data["items"][-1]
        # The base price is converted, the option has a euro price of its own.
        self.assertEqual((in_english["unit_price"], in_english["extras"][0]["unit_price"], in_english["full_unit_price"]),
                         ("800.0000", "210.0000", "1010.0000"))

        # A base price the user confirmed in the dialog wins; the price list one is kept beside it.
        confirmed = self.client.post(
            items_url, {"catalog_item_id": camera["id"], "option_ids": [chip_b["id"]], "unit_price": "19500"},
            format="json",
        ).data["items"][-1]
        self.assertEqual((confirmed["unit_price"], confirmed["list_price"], confirmed["full_unit_price"]),
                         ("19500.0000", "20000.0000", "24500.0000"))

        other = self.client.post(url, {"name": "Jiná položka"}, format="json").data
        foreign = self.client.post(f"{url}{other['id']}/options/", {"name": "Cizí", "prices": {"CZK": "1"}}, format="json").data["options"][0]
        wrong = self.client.post(
            items_url, {"catalog_item_id": camera["id"], "option_ids": [foreign["id"]]}, format="json"
        )
        self.assertEqual(wrong.status_code, 400)
        self.assertEqual(self.client.post(items_url, {"name": "X", "option_ids": [chip_a["id"]]}, format="json").status_code, 400)

        self.assertEqual(self.client.delete(f"{item_url}options/{chip_a['id']}/").data["options"][0]["name"], "Čip B")

    def test_warehouse_prices_are_converted_to_the_order_currency(self):
        from nextintranet_warehouse.models.currency import Currency

        Currency.objects.filter(code="EUR").update(rate_to_base=25)
        component = Component.objects.create(name="NTC 10k", selling_price=50, internal_price=20)
        order = services.create_order(customer=self.customer, currency="EUR")
        url = f"/api/v1/invoicing/orders/{order.id}/"

        added = self.client.post(f"{url}items/", {"component_id": str(component.id)}, format="json")
        line = added.data["items"][0]
        self.assertEqual((line["unit_price"], line["unit_cost"]), ("2.0000", "0.8000"))

        self.assertEqual(self.client.patch(url, {"currency": "xyz"}, format="json").status_code, 400)
        self.assertEqual(self.client.patch(url, {"currency": "usd"}, format="json").data["currency"], "USD")

    def test_order_takes_notes_and_files_for_sales_users_only(self):
        order = self.make_order()
        target = {"target": "invoicing.order", "target_id": str(order.id)}

        note = self.client.post("/api/v1/core/notes/", {**target, "body": "PO přišla e-mailem."}, format="json")
        self.assertEqual(note.status_code, 201, note.content)
        upload = SimpleUploadedFile("po-4500123.pdf", b"%PDF-1.4 purchase order", content_type="application/pdf")
        attached = self.client.post("/api/v1/core/attachments/", {**target, "file": upload}, format="multipart")
        self.assertEqual(attached.status_code, 201, attached.content)
        listed = self.client.get("/api/v1/core/attachments/", {**target, "standalone": 1})
        self.assertEqual([row["original_name"] for row in listed.data], ["po-4500123.pdf"])

        outsider = get_user_model().objects.create_user(username="outsider", email="o@example.com", password="x")
        self.login(outsider)
        self.assertEqual(self.client.get("/api/v1/core/notes/", target).status_code, 403)
        denied = self.client.post("/api/v1/core/notes/", {**target, "body": "x"}, format="json")
        self.assertEqual(denied.status_code, 403)

        # Deleting the order takes its notes and files along.
        from nextintranet_backend.models import Attachment, Note

        self.login(self.user)
        self.assertEqual(self.client.delete(f"/api/v1/invoicing/orders/{order.id}/").status_code, 204)
        self.assertFalse(Note.objects.filter(object_id=str(order.id)).exists())
        self.assertFalse(Attachment.objects.filter(object_id=str(order.id)).exists())


    def test_order_has_a_responsible_user_only_a_sales_admin_can_change(self):
        users = get_user_model().objects
        colleague = users.create_user(username="colleague", email="c@example.com", password="x", first_name="Petr")
        UserAccessPermission.objects.create(user=colleague, area="sales", level="write")
        outsider = users.create_user(username="outsider", email="o@example.com", password="x")
        admin = users.create_user(username="boss", email="b@example.com", password="x")
        UserAccessPermission.objects.create(user=admin, area="sales", level="admin")
        url = "/api/v1/invoicing/orders/"
        body = {"customer_id": str(self.customer.id)}

        # Whoever creates the order is responsible for it.
        mine = self.client.post(url, body, format="json")
        self.assertEqual((mine.data["responsible_id"], mine.data["responsible_name"]), (self.user.id, "Jana Nová"))
        order_url = f"{url}{mine.data['id']}/"

        # Without admin rights the order cannot be handed to anyone else, at creation or later.
        self.assertEqual(self.client.post(url, {**body, "responsible_id": colleague.id}, format="json").status_code, 403)
        self.assertEqual(self.client.patch(order_url, {"responsible_id": colleague.id}, format="json").status_code, 403)
        self.assertEqual(self.client.patch(order_url, {"responsible_id": self.user.id}, format="json").status_code, 200)

        candidates = self.client.get(f"{url}responsible-users/").data
        self.assertEqual({user["username"] for user in candidates}, {"seller", "colleague", "boss"})

        self.login(admin)
        handed = self.client.patch(order_url, {"responsible_id": colleague.id}, format="json")
        self.assertEqual(handed.data["responsible_name"], "Petr")
        created = self.client.post(url, {**body, "responsible_id": colleague.id}, format="json")
        self.assertEqual((created.data["responsible_id"], created.data["created_by_name"]), (colleague.id, "boss"))
        # Someone who cannot edit orders cannot be responsible for one.
        self.assertEqual(self.client.patch(order_url, {"responsible_id": outsider.id}, format="json").status_code, 400)

        self.assertEqual(len(self.client.get(f"{url}?responsible={colleague.id}").data), 2)
        self.assertEqual(len(self.client.get(f"{url}?responsible=me").data), 0)

    def test_payment_methods_are_managed_and_used_by_orders_and_documents(self):
        url = "/api/v1/invoicing/payment-methods/"
        presets = self.client.get(url).data
        self.assertEqual([(method["name_en"], method["is_transfer"], method["is_default"]) for method in presets],
                         [("Bank transfer", True, True), ("Cash", False, False), ("Card", False, False)])

        delivery = self.client.post(
            url, {"name": "Dobírka", "name_en": "Cash on delivery", "is_default": True}, format="json"
        )
        self.assertEqual((delivery.status_code, delivery.data["position"]), (201, 4))
        self.assertEqual([method["is_default"] for method in self.client.get(url).data], [False, False, False, True])

        # A new order starts with the default method; its documents take the order's method.
        created = self.client.post("/api/v1/invoicing/orders/", {"customer_id": str(self.customer.id)}, format="json")
        self.assertEqual(created.data["payment_method_name"], "Dobírka")
        order_url = f"/api/v1/invoicing/orders/{created.data['id']}/"
        self.client.post(f"{order_url}items/", {"name": "Čidlo", "unit_price": "100"}, format="json")
        self.assertEqual(
            self.client.get(f"{order_url}document-defaults/?doc_type=invoice").data["payment_method_id"],
            delivery.data["id"],
        )
        proforma = self.client.post(f"{order_url}documents/", {"doc_type": "proforma"}, format="json").data["documents"][0]
        self.assertEqual(proforma["payment_method"], "Dobírka")

        cash = presets[1]
        switched = self.client.patch(order_url, {"payment_method_id": cash["id"]}, format="json")
        self.assertEqual(switched.data["payment_method_name"], "Hotově")
        invoice = self.client.post(
            f"{order_url}documents/", {"doc_type": "invoice", "payment_method_id": presets[0]["id"]}, format="json"
        ).data["documents"][0]
        self.assertEqual(invoice["payment_method"], "Bankovním převodem")

        # Removing a method leaves the orders that had it without one and the documents as they were.
        self.assertEqual(self.client.delete(f"{url}{cash['id']}/").status_code, 204)
        self.assertIsNone(self.client.get(order_url).data["payment_method_id"])

    def test_documents_are_paid_in_parts_over_the_api(self):
        order = self.make_order()
        invoice = services.issue_document(order, "invoice")
        url = f"/api/v1/invoicing/documents/{invoice.id}/"

        part = self.client.post(f"{url}pay/", {"paid_at": "2026-03-05", "amount": "1 000,50"}, format="json")
        self.assertEqual(part.status_code, 400)
        part = self.client.post(f"{url}pay/", {"paid_at": "2026-03-05", "amount": "1000.50", "note": "1. část"}, format="json")
        self.assertEqual(
            (part.data["status"], part.data["paid_amount"], part.data["remaining_amount"]),
            ("issued", "1000.50", "1298.50"),
        )
        self.assertEqual(part.data["payments"][0]["note"], "1. část")
        listed = self.client.get("/api/v1/invoicing/orders/").data[0]
        self.assertEqual(
            (listed["status"], listed["payment"]["state"], listed["payment"]["paid_amount"], listed["payment"]["unpaid_amount"]),
            ("awaiting_payment", "partial", "1000.50", "1298.50"),
        )

        rest = self.client.post(f"{url}pay/", {"paid_at": "2026-03-09"}, format="json")
        self.assertEqual((rest.data["status"], rest.data["remaining_amount"], len(rest.data["payments"])), ("paid", "0", 2))

        undone = self.client.delete(f"{url}payments/{rest.data['payments'][1]['id']}/")
        self.assertEqual((undone.data["status"], undone.data["paid_amount"]), ("issued", "1000.50"))
        self.assertEqual(self.client.post(f"{url}unpay/").data["paid_amount"], "0.00")


class McpTests(SalesTestCase):
    def _toolset(self, cls, *scopes):
        return cls(request=SimpleNamespace(auth=ServiceToken(scopes=list(scopes), created_by=self.user)))

    def test_order_can_be_built_and_invoiced_through_mcp(self):
        write = self._toolset(SalesWriteToolset, "mcp:write")
        component = Component.objects.create(name="NTC 10k", selling_price=40)

        customer = write.create_customer(name="MCP zákazník", company_id="11112222")
        order = write.create_sales_order(
            customer_id=customer["id"],
            title="Přes MCP",
            items=[{"component_id": str(component.id), "quantity": 5}, {"name": "Práce", "unit_price": 300}],
        )
        self.assertEqual(order["totals"]["total_net"], "500.00")
        self.assertEqual(order["created_by_name"], "Jana Nová")

        order = write.set_sales_order_items(
            order["number"],
            items=[{"item_id": order["items"][1]["id"], "quantity": 2}],
            remove_item_ids=[order["items"][0]["id"]],
        )
        self.assertEqual(order["totals"]["total_net"], "600.00")

        order = write.add_sales_order_expense(order["id"], "Doprava", 50, expense_date="2026-03-01")
        self.assertEqual(order["totals"]["margin"], "550.00")

        document = write.issue_sales_document(order["number"], "invoice", issue_date="2026-03-01")
        self.assertEqual((document["number"], document["total"]), ("20260001", "726.00"))
        self.assertTrue(document["pdf_url"].endswith(f"/api/v1/invoicing/documents/{document['id']}/pdf/"))

        part = write.mark_sales_document_paid(document["id"], paid_at="2026-03-05", amount="226")
        self.assertEqual((part["status"], part["paid_amount"], part["remaining_amount"]), ("issued", "226.00", "500.00"))
        paid = write.mark_sales_document_paid(document["id"], paid_at="2026-03-10")
        self.assertEqual((paid["status"], len(paid["payments"])), ("paid", 2))

        read = self._toolset(SalesReadToolset, "mcp:read")
        self.assertEqual(read.get_sales_order(order["number"])["status"], "paid")
        self.assertEqual([method["name_en"] for method in read.list_sales_payment_methods()],
                         ["Bank transfer", "Cash", "Card"])
        cash_order = write.update_sales_order(order["number"], payment_method="cash", responsible="SELLER")
        self.assertEqual((cash_order["payment_method_name"], cash_order["responsible_name"]), ("Hotově", "Jana Nová"))
        with self.assertRaises(ValueError):
            write.update_sales_order(order["number"], responsible="nobody")
        self.assertEqual(len(read.list_sales_orders(status="paid")), 1)
        self.assertEqual(len(read.list_sales_documents(doc_type="invoice", status="paid")), 1)
        self.assertEqual(read.list_customers(query="1111")[0]["name"], "MCP zákazník")

    def test_price_list_and_series_through_mcp(self):
        write = self._toolset(SalesWriteToolset, "mcp:write")
        read = self._toolset(SalesReadToolset, "mcp:read")
        series = NumberSeries.objects.create(name="AM", order_format="AM-{yy}{mm}{seq:02d}", invoice_format="{order}")

        item = write.create_sales_catalog_item(name="Servisní výjezd", unit_price=900, unit="ks", vat_rate=12)
        self.assertEqual(read.list_sales_catalog_items(query="servis")[0]["id"], item["id"])
        item = write.update_sales_catalog_item(item["id"], unit_price=950)
        item = write.update_sales_catalog_item(item["id"], unit_price=40, currency="eur")
        self.assertEqual((item["prices"], item["vat_rate"]), ({"CZK": "950.0000", "EUR": "40.0000"}, "12.00"))
        in_euro = read.list_sales_catalog_items(query="servis", currency="EUR")[0]["price"]
        self.assertEqual(in_euro, {"currency": "EUR", "unit_price": "40.0000", "converted": False})

        listed = read.list_number_series()
        self.assertEqual(listed[0]["name"], "AM")
        order = write.create_sales_order(
            customer_id=str(self.customer.id),
            series_id=str(series.id),
            items=[{"catalog_item_id": item["id"], "quantity": 2}],
        )
        self.assertEqual(order["number"], listed[0]["next_order_number"])
        self.assertEqual(order["totals"]["total"], "2128.00")  # 2 * 950 * 1.12

        with self.assertRaisesMessage(ValueError, "not found"):
            write.set_sales_order_items(order["id"], items=[{"catalog_item_id": str(series.id)}])

        invoice = write.issue_sales_document(order["number"], "invoice")
        self.assertEqual(invoice["number"], order["number"])

    def test_write_tools_need_the_write_scope(self):
        from rest_framework.exceptions import PermissionDenied

        readonly = self._toolset(SalesWriteToolset, "mcp:read")
        with self.assertRaises(PermissionDenied):
            readonly.create_customer(name="X")

    def test_errors_are_reported_as_plain_messages(self):
        write = self._toolset(SalesWriteToolset, "mcp:write")
        order = self.make_order()

        with self.assertRaisesMessage(ValueError, "not found"):
            write.issue_sales_document("2099-999", "invoice")
        with self.assertRaisesMessage(ValueError, "Invalid doc_type"):
            write.issue_sales_document(order.number, "receipt")
        with self.assertRaisesMessage(ValueError, "needs a name"):
            write.set_sales_order_items(order.number, items=[{"quantity": 1}])

    def test_sub_items_through_mcp(self):
        write = self._toolset(SalesWriteToolset, "mcp:write")
        catalog = CatalogItem.objects.create(name="AMASP01", prices={"CZK": "25000"})
        dome = CatalogItemOption.objects.create(item=catalog, name="Skleněná kopule", prices={"CZK": "1200"})
        order = write.create_sales_order(
            customer_id=str(self.customer.id),
            items=[{"catalog_item_id": str(catalog.id), "option_ids": [dome.id],
                    "extras": [{"name": "Rozšíření úložiště", "unit_price": 900}]}],
        )
        line = order["items"][0]
        self.assertEqual([extra["name"] for extra in line["extras"]], ["Skleněná kopule", "Rozšíření úložiště"])
        self.assertEqual(line["full_unit_price"], "27100.0000")

        storage = line["extras"][1]
        order = write.set_sales_order_items(
            order["number"],
            [{"item_id": line["id"], "unit_price": 24000, "extras": [{"extra_id": storage["id"], "unit_price": 1000}],
              "remove_extra_ids": [line["extras"][0]["id"]]}],
        )
        line = order["items"][0]
        self.assertEqual([(extra["name"], extra["unit_price"]) for extra in line["extras"]], [("Rozšíření úložiště", "1000.0000")])
        self.assertEqual((line["unit_price"], line["list_price"], line["full_unit_price"]), ("24000.0000", "25000.0000", "25000.0000"))
        order = write.set_sales_order_items(order["number"], [{"item_id": line["id"], "extras": [{"option_id": dome.id}]}])
        self.assertEqual(order["items"][0]["extras"][-1]["unit_price"], "1200.0000")
        with self.assertRaises(ValueError):
            write.set_sales_order_items(order["number"], [{"item_id": line["id"], "extras": [{"unit_price": 5}]}])

    def test_document_is_refreshed_through_mcp(self):
        write = self._toolset(SalesWriteToolset, "mcp:write")
        order = self.make_order()
        proforma = services.issue_document(order, "proforma")
        order.items.filter(name="Čidlo").update(unit_price=D("600"))
        self.assertEqual(write.refresh_sales_document(str(proforma.id))["total"], "2541.00")

    def test_cancelling_a_paid_document_through_mcp_warns(self):
        write = self._toolset(SalesWriteToolset, "mcp:write")
        proforma = services.issue_document(self.make_order(), "proforma")
        services.pay_document(proforma, amount=D("100"))
        cancelled = write.cancel_sales_document(str(proforma.id))
        self.assertEqual(cancelled["status"], "cancelled")
        self.assertIn("100.00", cancelled["warning"])

    def test_payment_metadata_through_mcp(self):
        write = self._toolset(SalesWriteToolset, "mcp:write")
        proforma = services.issue_document(self.make_order(), "proforma")
        paid = write.mark_sales_document_paid(str(proforma.id), amount="100", metadata={"bank_transaction_id": "TX-1"})
        payment = paid["payments"][0]
        self.assertEqual(payment["metadata"], {"bank_transaction_id": "TX-1"})
        updated = write.update_sales_payment(proforma.order.number, payment["id"], note="Spárováno",
                                             metadata={"account": "19-2000145399/0800"})
        self.assertEqual((updated["payments"][0]["note"], updated["payments"][0]["metadata"]),
                         ("Spárováno", {"bank_transaction_id": "TX-1", "account": "19-2000145399/0800"}))

    def test_order_payments_through_mcp(self):
        write = self._toolset(SalesWriteToolset, "mcp:write")
        order = self.make_order()
        proforma = services.issue_document(order, "proforma")
        result = write.record_sales_order_payment(order.number, "500", note="Hotově", metadata={"source": "cash"})
        payment = result["payments"][0]
        self.assertEqual((payment["document_id"], result["payment"]["unpaid_amount"]), (None, "1799.00"))
        moved = write.update_sales_payment(order.number, payment["id"], document_id=str(proforma.id))
        self.assertEqual(moved["payments"][0]["document_number"], proforma.number)
        refunded = write.record_sales_order_payment(order.number, "-500", document_id=str(proforma.id))
        self.assertEqual(refunded["payment"]["paid_amount"], "0.00")
        removed = write.remove_sales_payment(order.number, payment["id"])
        self.assertEqual(len(removed["payments"]), 1)


class DeliveryTests(SalesTestCase):
    def _toolset(self, cls, *scopes):
        return cls(request=SimpleNamespace(auth=ServiceToken(scopes=list(scopes), created_by=self.user)))

    def make_delivery_order(self) -> Order:
        """3 cameras with a dome, 1 mounting kit and an installation service."""
        order = services.create_order(customer=self.customer, user=self.user)
        camera = OrderItem.objects.create(order=order, position=1, name="AMASP01", quantity=3, unit_price=D("25000"))
        OrderItemExtra.objects.create(item=camera, name="Skleněná kopule", unit_price=D("1200"))
        OrderItem.objects.create(order=order, position=2, name="Montážní sada", quantity=1, unit_price=D("900"))
        OrderItem.objects.create(order=order, position=3, name="Instalace", quantity=1, unit_price=D("5000"), is_service=True)
        return order

    def test_order_is_delivered_in_parts(self):
        from . import deliveries
        from .models import Carrier, DeliveryStatus

        order = self.make_delivery_order()
        camera, kit, service = order.items.order_by("position")
        self.assertEqual(deliveries.delivery_summary(order)["state"], "none")

        # A new delivery takes everything left, never the service.
        everything = deliveries.create_delivery(order, user=self.user)
        self.assertEqual({line.order_item_id: line.quantity for line in everything.items.all()}, {camera.id: 3, kit.id: 1})
        self.assertEqual(everything.recipient, self.customer.name)
        self.assertEqual(everything.carrier, Carrier.objects.get(is_default=True))
        deliveries.delete_delivery(everything)

        first = deliveries.create_delivery(
            order, items=[{"order_item": camera.id, "quantity": 2}, {"order_item": kit.id, "quantity": 1}],
            city="Ondřejov", recipient="Hvězdárna",
        )
        summary = deliveries.delivery_summary(order)
        self.assertEqual((summary["state"], summary["lines"][str(camera.id)]["planned"]), ("none", D("2")))  # a draft does not count

        first = deliveries.dispatch_delivery(first, dispatch_date=datetime.date(2026, 12, 18), user=self.user)
        self.assertEqual((first.status, first.number), (DeliveryStatus.DISPATCHED, "D20260001"))
        self.assertEqual(first.snapshot["address"]["recipient"], "Hvězdárna")
        self.assertTrue(first.snapshot["partial"])
        self.assertEqual([(line["name"], line["quantity"], line["left"], line["extras"]) for line in first.snapshot["items"]],
                         [("AMASP01", "2.000", "1.000", ["Skleněná kopule"]), ("Montážní sada", "1.000", "0.000", [])])
        summary = deliveries.delivery_summary(order)
        self.assertEqual((summary["state"], summary["delivered_units"], summary["ordered_units"]), ("partial", D("3"), D("4")))

        # A dispatched delivery's address and lines are frozen; parcels stay open.
        with self.assertRaises(ValidationError):
            deliveries.update_delivery(first, city="Praha")
        deliveries.set_parcels(first, [{"tracking_number": "71234567890"}, {"tracking_number": "71234567891", "weight_kg": "2.5"}])
        parcels = list(first.parcels.all())
        self.assertEqual(parcels[0].link, "https://www.ppl.cz/vyhledat-zasilku?shipmentId=71234567890")
        deliveries.set_parcels(first, [{"parcel_id": parcels[0].id, "tracking_url": "https://example.com/t"}], [parcels[1].id])
        self.assertEqual([parcel.link for parcel in first.parcels.all()], ["https://example.com/t"])

        # More than is left is refused at dispatch.
        too_many = deliveries.create_delivery(order, items=[{"order_item": camera.id, "quantity": 2}])
        with self.assertRaises(ValidationError):
            deliveries.dispatch_delivery(too_many)
        deliveries.update_delivery(too_many, items=[{"order_item": camera.id, "quantity": 1}])
        second = deliveries.dispatch_delivery(too_many, dispatch_date=datetime.date(2027, 1, 8))
        self.assertEqual(second.number, "D20270001")
        self.assertFalse(second.snapshot["partial"])
        self.assertEqual(deliveries.delivery_summary(order)["state"], "delivered")
        with self.assertRaises(ValidationError):
            deliveries.create_delivery(order)  # nothing left

        # Delivered lines are protected on the order.
        with self.assertRaises(ValidationError):
            deliveries.ensure_item_quantity(camera, 2)
        with self.assertRaises(ValidationError):
            deliveries.release_item(kit)
        with self.assertRaises(ValidationError):
            deliveries.create_delivery(order, items=[{"order_item": service.id, "quantity": 1}])

        # Cancelling gives the units back; marking delivered records the date.
        deliveries.cancel_delivery(second)
        self.assertEqual(deliveries.delivery_summary(order)["state"], "partial")
        deliveries.mark_delivered(first, datetime.date(2026, 12, 19))
        first.refresh_from_db()
        self.assertEqual((first.status, first.delivered_at), (DeliveryStatus.DELIVERED, datetime.date(2026, 12, 19)))

    def test_delivery_note_renders_for_draft_and_dispatched(self):
        from . import deliveries
        from .pdf import delivery_render_data, render_delivery_note

        for language in ("cs", "en"):
            order = self.make_delivery_order()
            order.language = language
            order.save()
            camera = order.items.get(position=1)
            delivery = deliveries.create_delivery(order, items=[{"order_item": camera.id, "quantity": 1, "note": "SN 0001"}])
            self.assertTrue(delivery_render_data(delivery)["preview"])
            self.assertTrue(render_delivery_note(delivery).startswith(b"%PDF"))
            delivery = deliveries.dispatch_delivery(delivery)
            deliveries.set_parcels(delivery, [{"tracking_number": "Z 123 4567 890"}])
            data = delivery_render_data(delivery)
            self.assertFalse(data["preview"])
            self.assertEqual(data["parcels"][0]["tracking_number"], "Z 123 4567 890")
            self.assertGreater(len(render_delivery_note(delivery)), 5000)

    def test_deliveries_over_the_api(self):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {RefreshToken.for_user(self.user).access_token}")
        order = self.make_delivery_order()
        camera = order.items.get(position=1)
        base = f"/api/v1/invoicing/orders/{order.id}/"

        created = client.post(f"{base}deliveries/", {"items": [{"order_item_id": camera.id, "quantity": 1}],
                                                    "note": "Křehké"}, format="json")
        self.assertEqual(created.status_code, 201, created.content)
        delivery = created.data["deliveries"][0]
        self.assertEqual((delivery["status"], delivery["items"][0]["quantity"], delivery["note"]), ("draft", "1.000", "Křehké"))
        self.assertEqual(created.data["delivery"]["lines"][str(camera.id)]["planned"], "1.000")

        url = f"{base}deliveries/{delivery['id']}/"
        patched = client.patch(url, {"city": "Ondřejov", "items": [{"order_item_id": camera.id, "quantity": 2}]}, format="json")
        self.assertEqual(patched.data["deliveries"][0]["items"][0]["quantity"], "2.000")
        self.assertEqual(client.get(f"{url}pdf/").status_code, 200)

        dispatched = client.post(f"{url}dispatch/", {"dispatch_date": "2026-12-18"}, format="json").data
        self.assertEqual((dispatched["deliveries"][0]["number"], dispatched["delivery"]["state"]), ("D20260001", "partial"))
        parcels = client.post(f"{url}parcels/", {"parcels": [{"tracking_number": "123"}]}, format="json").data
        self.assertEqual(parcels["deliveries"][0]["parcels"][0]["link"], "https://www.ppl.cz/vyhledat-zasilku?shipmentId=123")
        self.assertEqual(client.patch(url, {"city": "Praha"}, format="json").status_code, 400)
        self.assertEqual(client.delete(url).status_code, 400)

        # The order line cannot drop below what was delivered, nor be removed.
        item_url = f"{base}items/{camera.id}/"
        self.assertEqual(client.patch(item_url, {"quantity": "1"}, format="json").status_code, 400)
        self.assertEqual(client.delete(item_url).status_code, 400)

        self.assertEqual(client.post(f"{url}delivered/", {}, format="json").data["deliveries"][0]["status"], "delivered")
        self.assertEqual(client.post(f"{url}cancel/", {}, format="json").data["deliveries"][0]["status"], "cancelled")
        listed = client.get("/api/v1/invoicing/orders/").data[0]
        self.assertEqual(listed["delivery"]["state"], "none")

        carriers = client.get("/api/v1/invoicing/carriers/").data
        self.assertEqual(carriers[0]["name"], "PPL")
        bad = client.post("/api/v1/invoicing/carriers/", {"name": "X", "tracking_url_template": "https://x"}, format="json")
        self.assertEqual(bad.status_code, 400)

    def test_deliveries_through_mcp(self):
        write = self._toolset(SalesWriteToolset, "mcp:write")
        read = self._toolset(SalesReadToolset, "mcp:read")
        order = write.create_sales_order(customer_id=str(self.customer.id), items=[
            {"name": "AMASP01", "quantity": 3, "unit_price": 25000},
            {"name": "Instalace", "quantity": 1, "unit_price": 5000, "is_service": True},
        ])
        camera = order["items"][0]
        self.assertIn("PPL", [carrier["name"] for carrier in read.list_sales_carriers()])

        draft = write.create_sales_delivery(order["number"], items=[{"item_id": camera["id"], "quantity": 2}],
                                            carrier="zásilkovna", city="Ondřejov")
        self.assertEqual((draft["status"], draft["carrier_name"], draft["city"]), ("draft", "Zásilkovna", "Ondřejov"))
        updated = write.update_sales_delivery(draft["id"], items=[{"item_id": camera["id"], "quantity": 1}], note="Křehké")
        self.assertEqual((updated["items"][0]["quantity"], updated["note"]), ("1.000", "Křehké"))
        sent = write.dispatch_sales_delivery(draft["id"], dispatch_date="2026-12-18")
        self.assertEqual((sent["number"], sent["order_delivery"]["state"]), ("D20260001", "partial"))
        with_parcel = write.set_sales_delivery_parcels(draft["id"], [{"tracking_number": "Z1234"}])
        self.assertEqual(with_parcel["parcels"][0]["link"], "https://tracking.packeta.com/cs/?id=Z1234")
        self.assertEqual(write.mark_sales_delivery_delivered(draft["id"])["status"], "delivered")

        rest = write.create_sales_delivery(order["number"], dispatch=True)
        self.assertEqual((rest["items"][0]["quantity"], rest["order_delivery"]["state"]), ("2.000", "delivered"))
        listed = read.list_sales_deliveries(order["number"])
        self.assertEqual((len(listed["deliveries"]), listed["delivery"]["state"]), (2, "delivered"))
        with self.assertRaises(ValueError):
            write.set_sales_order_items(order["number"], [{"item_id": camera["id"], "quantity": 1}])
        with self.assertRaises(ValueError):
            write.create_sales_delivery(order["number"], carrier="Nobody")
        self.assertEqual(write.cancel_sales_delivery(rest["id"])["status"], "cancelled")
        draft2 = write.create_sales_delivery(order["number"])
        self.assertTrue(write.cancel_sales_delivery(draft2["id"])["deleted"])
