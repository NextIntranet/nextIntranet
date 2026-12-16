"""Accounting and tax records (účetnictví, daňová evidence).

A book belongs to one seller (our company or person) and keeps either tax records (cash-basis
income and expenses, for a sole trader) or, later, double-entry accounting. Entries are its
operations; every entry can link to the intranet objects it is about (orders, invoices,
payments, purchases, suppliers, …) and to outside URLs. See docs/accounting-plan.md.
"""
from django.conf import settings
from django.db import models
from django.utils.translation import gettext_lazy as _

from nextintranet_backend.models import NIModel


class AccountingSettings(models.Model):
    """Singleton with the module-wide switch. Off until an administrator turns it on."""

    enabled = models.BooleanField(
        default=False,
        verbose_name=_("Accounting module enabled"),
        help_text=_("When off, the Accounting menu, its API and its MCP tools are unavailable to everyone."),
    )

    class Meta:
        verbose_name = _("Accounting settings")
        verbose_name_plural = _("Accounting settings")

    def __str__(self):
        return "Accounting settings"

    @classmethod
    def get_solo(cls) -> "AccountingSettings":
        return cls.objects.first() or cls.objects.create()


class BookMode(models.TextChoices):
    TAX_RECORDS = "tax_records", _("Tax records (daňová evidence)")
    DOUBLE_ENTRY = "double_entry", _("Accounting (účetnictví)")


class ProposalMode(models.TextChoices):
    OFF = "off", _("Nothing")
    PROPOSE = "propose", _("Draft entry to confirm")
    POST = "post", _("Posted entry")


class Book(NIModel):
    """The records of one seller: tax records now, double-entry accounting later."""

    seller = models.ForeignKey(
        "nextintranet_invoicing.Seller", on_delete=models.PROTECT, related_name="books", verbose_name=_("Seller")
    )
    name = models.CharField(max_length=255, verbose_name=_("Name"))
    mode = models.CharField(
        max_length=16, choices=BookMode.choices, default=BookMode.TAX_RECORDS, verbose_name=_("Mode")
    )
    currency = models.CharField(max_length=10, default="CZK", verbose_name=_("Currency"))
    # The month the fiscal year starts with; 1 = calendar year.
    fiscal_year_start = models.PositiveSmallIntegerField(default=1, verbose_name=_("Fiscal year starts in month"))
    is_vat_payer = models.BooleanField(default=False, verbose_name=_("VAT payer"))
    income_number_format = models.CharField(
        max_length=64, default="P{year}{seq:04d}", verbose_name=_("Income entry number")
    )
    expense_number_format = models.CharField(
        max_length=64, default="V{year}{seq:04d}", verbose_name=_("Expense entry number")
    )
    # The book purchases and other entries without a seller go to.
    is_default = models.BooleanField(default=False, verbose_name=_("Default book"))
    # What a recorded sales payment and an order expense do here: nothing, a draft entry to
    # confirm, or a posted entry right away.
    sales_payments = models.CharField(
        max_length=8, choices=ProposalMode.choices, default=ProposalMode.PROPOSE, verbose_name=_("Sales payments")
    )
    order_expenses = models.CharField(
        max_length=8, choices=ProposalMode.choices, default=ProposalMode.PROPOSE, verbose_name=_("Order expenses")
    )
    is_active = models.BooleanField(default=True, verbose_name=_("Active"))

    class Meta:
        ordering = ["-is_default", "name"]
        verbose_name = _("Book")
        verbose_name_plural = _("Books")

    def __str__(self):
        return self.name

    def save(self, *args, **kwargs):
        super().save(*args, **kwargs)
        if self.is_default:
            Book.objects.exclude(pk=self.pk).filter(is_default=True).update(is_default=False)


class Direction(models.TextChoices):
    INCOME = "income", _("Income")
    EXPENSE = "expense", _("Expense")


class Category(models.Model):
    """A column of the book of income and expenses, e.g. "Material" or "Sales of goods"."""

    book = models.ForeignKey(Book, on_delete=models.CASCADE, related_name="categories")
    direction = models.CharField(max_length=8, choices=Direction.choices)
    name = models.CharField(max_length=255, verbose_name=_("Name"))
    code = models.CharField(max_length=32, blank=True, verbose_name=_("Code"))
    # Counts toward the tax base; e.g. a loan received or an own deposit does not.
    tax_relevant = models.BooleanField(default=True, verbose_name=_("Tax relevant"))
    position = models.PositiveIntegerField(default=0)
    is_active = models.BooleanField(default=True, verbose_name=_("Active"))

    class Meta:
        ordering = ["direction", "position", "id"]
        verbose_name = _("Category")
        verbose_name_plural = _("Categories")

    def __str__(self):
        return self.name


class EntryStatus(models.TextChoices):
    # Proposed (e.g. from a recorded payment) and waiting for confirmation; not counted.
    DRAFT = "draft", _("Draft")
    POSTED = "posted", _("Posted")


class EntrySource(models.TextChoices):
    MANUAL = "manual", _("Entered by hand")
    SALES_PAYMENT = "sales_payment", _("Sales payment")
    ORDER_EXPENSE = "order_expense", _("Order expense")
    PURCHASE = "purchase", _("Purchase")
    BANK = "bank", _("Bank transaction")


class PaymentMethod(models.TextChoices):
    BANK = "bank", _("Bank transfer")
    CASH = "cash", _("Cash")
    CARD = "card", _("Card")
    OFFSET = "offset", _("Offset")
    OTHER = "other", _("Other")


class Entry(NIModel):
    """One income or expense of a book. Tax records count money when it moves (cash basis)."""

    book = models.ForeignKey(Book, on_delete=models.PROTECT, related_name="entries")
    # Given when the entry is posted; a draft has none.
    number = models.CharField(max_length=32, blank=True, verbose_name=_("Number"))
    date = models.DateField(verbose_name=_("Date"))
    direction = models.CharField(max_length=8, choices=Direction.choices, verbose_name=_("Direction"))
    category = models.ForeignKey(
        Category, on_delete=models.PROTECT, null=True, blank=True, related_name="entries", verbose_name=_("Category")
    )
    # As paid, in `currency`; negative is a refund of that direction.
    amount = models.DecimalField(max_digits=14, decimal_places=2, verbose_name=_("Amount"))
    currency = models.CharField(max_length=10, verbose_name=_("Currency"))
    # Units of the book currency per one unit of `currency`; 1 for the book currency.
    rate = models.DecimalField(max_digits=14, decimal_places=6, default=1, verbose_name=_("Rate"))
    amount_base = models.DecimalField(max_digits=14, decimal_places=2, verbose_name=_("Amount in book currency"))
    # Only for VAT payers.
    vat_rate = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    vat_base = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    vat_amount = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    tax_relevant = models.BooleanField(default=True, verbose_name=_("Tax relevant"))
    payment_method = models.CharField(
        max_length=8, choices=PaymentMethod.choices, default=PaymentMethod.BANK, verbose_name=_("Payment method")
    )
    counterparty = models.CharField(max_length=255, blank=True, verbose_name=_("Counterparty"))
    description = models.CharField(max_length=500, blank=True, verbose_name=_("Description"))
    # The number of the source document: our invoice, a supplier's invoice, a receipt.
    document_number = models.CharField(max_length=64, blank=True, verbose_name=_("Document number"))
    status = models.CharField(
        max_length=8, choices=EntryStatus.choices, default=EntryStatus.POSTED, verbose_name=_("Status")
    )
    source = models.CharField(
        max_length=16, choices=EntrySource.choices, default=EntrySource.MANUAL, verbose_name=_("Source")
    )
    metadata = models.JSONField(default=dict, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-date", "-created_at"]
        verbose_name = _("Entry")
        verbose_name_plural = _("Entries")
        indexes = [models.Index(fields=["book", "date"])]

    def __str__(self):
        return self.number or f"{self.get_direction_display()} {self.amount} {self.currency}"


class EntryLink(models.Model):
    """What an entry is about: an intranet object (registry key + id) or an outside URL."""

    entry = models.ForeignKey(Entry, on_delete=models.CASCADE, related_name="links")
    # A key of the link registry (`invoicing.order`, `warehouse.purchase`, …) or "url".
    target = models.CharField(max_length=64)
    object_id = models.CharField(max_length=64, blank=True)
    url = models.CharField(max_length=1000, blank=True)
    # What the object was called when linked; kept when the object goes away.
    label = models.CharField(max_length=255, blank=True)
    position = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ["position", "id"]
        indexes = [models.Index(fields=["target", "object_id"])]

    def __str__(self):
        return self.label or f"{self.target}:{self.object_id or self.url}"
