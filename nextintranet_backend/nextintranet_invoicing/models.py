"""Sales orders ("zakázky"): sellers, customer address book, orders with items and expenses,
and the accounting documents (quote, proforma invoice, invoice) issued from them.

An issued document is a frozen snapshot of the order, so later edits of the order, the
customer or the seller never change a document that already went out.
"""
from django.conf import settings
from django.db import models
from django.utils.translation import gettext_lazy as _

from nextintranet_backend.models import NIModel


class SalesSettings(models.Model):
    """Singleton with the module-wide switches of the sales module."""

    enabled = models.BooleanField(
        default=True,
        verbose_name=_("Sales module enabled"),
        help_text=_("When off, the Sales menu, its API and its MCP tools are unavailable to everyone."),
    )

    class Meta:
        verbose_name = _("Sales settings")
        verbose_name_plural = _("Sales settings")

    def __str__(self):
        return "Sales settings"

    @classmethod
    def get_solo(cls) -> "SalesSettings":
        return cls.objects.first() or cls.objects.create()


class Seller(NIModel):
    """The issuing party of the documents (our company or person)."""

    name = models.CharField(max_length=255, verbose_name=_("Name"))
    street = models.CharField(max_length=255, blank=True, verbose_name=_("Street"))
    city = models.CharField(max_length=255, blank=True, verbose_name=_("City"))
    zip_code = models.CharField(max_length=20, blank=True, verbose_name=_("ZIP code"))
    country = models.CharField(max_length=100, blank=True, default="Česká republika", verbose_name=_("Country"))
    company_id = models.CharField(max_length=32, blank=True, verbose_name=_("Company ID (IČO)"))
    vat_id = models.CharField(max_length=32, blank=True, verbose_name=_("VAT ID (DIČ)"))
    is_vat_payer = models.BooleanField(default=False, verbose_name=_("VAT payer"))
    register_note = models.CharField(
        max_length=255,
        blank=True,
        verbose_name=_("Register note"),
        help_text=_("Printed under the seller, e.g. the commercial or trade register entry."),
    )
    email = models.CharField(max_length=255, blank=True, verbose_name=_("E-mail"))
    phone = models.CharField(max_length=64, blank=True, verbose_name=_("Phone"))
    website = models.CharField(max_length=255, blank=True, verbose_name=_("Website"))

    default_currency = models.CharField(max_length=10, default="CZK", verbose_name=_("Default currency"))
    default_due_days = models.PositiveSmallIntegerField(default=14, verbose_name=_("Default due days"))
    default_vat_rate = models.DecimalField(
        max_digits=5, decimal_places=2, default=21, verbose_name=_("Default VAT rate (%)")
    )
    document_footer = models.TextField(blank=True, verbose_name=_("Document footer"))
    is_default = models.BooleanField(default=False, verbose_name=_("Default seller"))
    is_active = models.BooleanField(default=True, verbose_name=_("Active"))

    class Meta:
        ordering = ["-is_default", "name"]
        verbose_name = _("Seller")
        verbose_name_plural = _("Sellers")

    def __str__(self):
        return self.name

    def save(self, *args, **kwargs):
        super().save(*args, **kwargs)
        if self.is_default:
            Seller.objects.exclude(pk=self.pk).filter(is_default=True).update(is_default=False)


class SellerBankAccount(NIModel):
    """One of the accounts a seller is paid to.

    A document uses the account kept for its currency, otherwise the default one. An
    account can receive other currencies too, so the amount is never converted: a EUR
    invoice paid to a CZK account still asks for euros.
    """

    seller = models.ForeignKey(Seller, on_delete=models.CASCADE, related_name="bank_accounts")
    label = models.CharField(max_length=100, blank=True, verbose_name=_("Label"))
    currency = models.CharField(
        max_length=10,
        blank=True,
        verbose_name=_("Currency"),
        help_text=_("Documents in this currency use the account. Empty: no currency of its own."),
    )
    account_number = models.CharField(
        max_length=64,
        blank=True,
        verbose_name=_("Account number"),
        help_text=_("Czech format, e.g. 19-2000145399/0800."),
    )
    bank_name = models.CharField(max_length=255, blank=True, verbose_name=_("Bank"))
    iban = models.CharField(max_length=42, blank=True, verbose_name=_("IBAN"))
    swift = models.CharField(max_length=16, blank=True, verbose_name=_("SWIFT / BIC"))
    is_default = models.BooleanField(default=False, verbose_name=_("Default account"))

    class Meta:
        ordering = ["-is_default", "created_at"]
        verbose_name = _("Seller bank account")
        verbose_name_plural = _("Seller bank accounts")

    def __str__(self):
        return self.label or self.account_number or self.iban


class Customer(NIModel):
    """Address book entry: the recipient of orders and documents."""

    name = models.CharField(max_length=255, verbose_name=_("Name"))
    contact_person = models.CharField(max_length=255, blank=True, verbose_name=_("Contact person"))
    street = models.CharField(max_length=255, blank=True, verbose_name=_("Street"))
    city = models.CharField(max_length=255, blank=True, verbose_name=_("City"))
    zip_code = models.CharField(max_length=20, blank=True, verbose_name=_("ZIP code"))
    country = models.CharField(max_length=100, blank=True, verbose_name=_("Country"))
    company_id = models.CharField(max_length=32, blank=True, verbose_name=_("Company ID (IČO)"))
    vat_id = models.CharField(max_length=32, blank=True, verbose_name=_("VAT ID (DIČ)"))
    email = models.CharField(max_length=255, blank=True, verbose_name=_("E-mail"))
    phone = models.CharField(max_length=64, blank=True, verbose_name=_("Phone"))
    note = models.TextField(blank=True, verbose_name=_("Note"))
    is_active = models.BooleanField(default=True, verbose_name=_("Active"))

    class Meta:
        ordering = ["name"]
        verbose_name = _("Customer")
        verbose_name_plural = _("Customers")

    def __str__(self):
        return self.name


class NumberSeries(NIModel):
    """How orders and their documents are numbered ("číselník").

    Formats take {year}, {yy}, {mm} and {seq} / {seq:02d}; the sequence restarts whenever
    the rest of the number changes, so a format with {mm} counts within the month.
    Document formats may also use {order}, the order's own number, e.g. "{order}P".
    The field defaults are the built-in numbering used by orders without a series.
    """

    name = models.CharField(max_length=100, verbose_name=_("Name"))
    order_format = models.CharField(max_length=64, default="{year}-{seq:03d}", verbose_name=_("Order number"))
    quote_format = models.CharField(max_length=64, default="N{year}{seq:04d}", verbose_name=_("Quote number"))
    proforma_format = models.CharField(max_length=64, default="Z{year}{seq:04d}", verbose_name=_("Proforma number"))
    invoice_format = models.CharField(max_length=64, default="{year}{seq:04d}", verbose_name=_("Invoice number"))
    is_default = models.BooleanField(default=False, verbose_name=_("Default series"))
    is_active = models.BooleanField(default=True, verbose_name=_("Active"))

    class Meta:
        ordering = ["-is_default", "name"]
        verbose_name = _("Number series")
        verbose_name_plural = _("Number series")

    def __str__(self):
        return self.name

    def save(self, *args, **kwargs):
        super().save(*args, **kwargs)
        if self.is_default:
            NumberSeries.objects.exclude(pk=self.pk).filter(is_default=True).update(is_default=False)


class CatalogItem(NIModel):
    """A predefined sales item (price list entry) that is not a warehouse component."""

    name = models.CharField(max_length=255, verbose_name=_("Name"))
    description = models.TextField(blank=True, verbose_name=_("Description"))
    unit = models.CharField(max_length=16, blank=True, default="ks", verbose_name=_("Unit"))
    # Unit price per currency code, e.g. {"CZK": "1500", "EUR": "60"}. An order in a
    # currency that is not listed gets a price converted by the exchange rate.
    prices = models.JSONField(default=dict, blank=True, verbose_name=_("Unit prices"))
    # Empty means "the seller's default rate".
    vat_rate = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True, verbose_name=_("VAT rate (%)"))
    # In the base currency.
    unit_cost = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True, verbose_name=_("Unit cost"))
    is_active = models.BooleanField(default=True, verbose_name=_("Active"))

    class Meta:
        ordering = ["name"]
        verbose_name = _("Price list item")
        verbose_name_plural = _("Price list items")

    def __str__(self):
        return self.name


class CatalogItemOption(models.Model):
    """An optional extra of a price list item, e.g. a second sensor of a camera.

    Whoever adds the item to an order ticks the options that apply; their prices are
    added to the price of the line and their names are listed in its description.
    """

    item = models.ForeignKey(CatalogItem, on_delete=models.CASCADE, related_name="options")
    name = models.CharField(max_length=255, verbose_name=_("Name"))
    # Extra unit price per currency code, like CatalogItem.prices.
    prices = models.JSONField(default=dict, blank=True, verbose_name=_("Extra prices"))
    position = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ["position", "id"]
        verbose_name = _("Price list item option")
        verbose_name_plural = _("Price list item options")

    def __str__(self):
        return self.name


class CatalogItemComponent(models.Model):
    """A warehouse component a price list item is made of, e.g. the camera and the flash disk
    of a camera kit. With `option` set it belongs to that option and is used only when the
    option is ticked. Adding the item to an order lists these as the order's stock material.
    """

    item = models.ForeignKey(CatalogItem, on_delete=models.CASCADE, related_name="components")
    option = models.ForeignKey(
        CatalogItemOption, on_delete=models.CASCADE, null=True, blank=True, related_name="components"
    )
    component = models.ForeignKey(
        "nextintranet_warehouse.Component", on_delete=models.CASCADE, related_name="sales_catalog_uses"
    )
    # Per one unit of the price list item.
    quantity = models.DecimalField(max_digits=14, decimal_places=3, default=1, verbose_name=_("Quantity"))
    position = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ["position", "id"]
        verbose_name = _("Price list item component")
        verbose_name_plural = _("Price list item components")

    def __str__(self):
        return f"{self.quantity} × {self.component}"


class OrderStatus(models.TextChoices):
    DRAFT = "draft", _("Draft")
    QUOTED = "quoted", _("Quote sent")
    IN_PROGRESS = "in_progress", _("In progress")
    AWAITING_PAYMENT = "awaiting_payment", _("Awaiting payment")
    PAID = "paid", _("Paid")
    CANCELLED = "cancelled", _("Cancelled")


# Items and expenses stay editable only while the order is still being worked on.
ORDER_EDITABLE_STATUSES = frozenset({OrderStatus.DRAFT, OrderStatus.QUOTED, OrderStatus.IN_PROGRESS})


class PaymentMethod(models.Model):
    """A form of payment an order can have; the list is kept in Settings → Sales.

    A document copies the name into its snapshot, so renaming or deleting a method never
    changes a document that already went out.
    """

    name = models.CharField(max_length=64, verbose_name=_("Name"), help_text=_("Printed on Czech documents."))
    name_en = models.CharField(
        max_length=64, blank=True, verbose_name=_("English name"), help_text=_("Printed on English documents.")
    )
    is_transfer = models.BooleanField(
        default=False,
        verbose_name=_("Bank transfer"),
        help_text=_("The document prints the seller's bank account and the payment QR code."),
    )
    is_default = models.BooleanField(default=False, verbose_name=_("Default method"))
    is_active = models.BooleanField(default=True, verbose_name=_("Active"))
    position = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ["position", "id"]
        verbose_name = _("Payment method")
        verbose_name_plural = _("Payment methods")

    def __str__(self):
        return self.name

    def save(self, *args, **kwargs):
        super().save(*args, **kwargs)
        if self.is_default:
            PaymentMethod.objects.exclude(pk=self.pk).filter(is_default=True).update(is_default=False)


class OrderLanguage(models.TextChoices):
    CZECH = "cs", _("Czech")
    ENGLISH = "en", _("English")


class Order(NIModel):
    number = models.CharField(max_length=32, unique=True, verbose_name=_("Number"))
    title = models.CharField(max_length=255, blank=True, verbose_name=_("Title"))
    seller = models.ForeignKey(Seller, on_delete=models.PROTECT, related_name="orders", verbose_name=_("Seller"))
    customer = models.ForeignKey(
        Customer, on_delete=models.PROTECT, related_name="orders", verbose_name=_("Customer")
    )
    # Empty for orders numbered by the built-in formats.
    series = models.ForeignKey(
        NumberSeries,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="orders",
        verbose_name=_("Number series"),
    )
    status = models.CharField(
        max_length=20, choices=OrderStatus.choices, default=OrderStatus.DRAFT, verbose_name=_("Status")
    )
    currency = models.CharField(max_length=10, default="CZK", verbose_name=_("Currency"))
    language = models.CharField(
        max_length=2, choices=OrderLanguage.choices, default=OrderLanguage.CZECH, verbose_name=_("Document language")
    )
    customer_reference = models.CharField(
        max_length=100, blank=True, verbose_name=_("Customer reference"), help_text=_("E.g. the customer's PO number.")
    )
    payment_method = models.ForeignKey(
        PaymentMethod,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="orders",
        verbose_name=_("Payment method"),
    )
    note = models.TextField(blank=True, verbose_name=_("Note printed on documents"))
    internal_note = models.TextField(blank=True, verbose_name=_("Internal note"))
    # Who looks after the order; whoever creates it unless a sales administrator says otherwise.
    responsible = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="responsible_sales_orders",
        verbose_name=_("Responsible"),
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="sales_orders",
        verbose_name=_("Created by"),
    )
    updated_at = models.DateTimeField(auto_now=True, verbose_name=_("Updated at"))

    # Stock material (OrderMaterial): where it is taken from, and how far it got. A reserved
    # order holds its material in the warehouse until it is issued; nothing is stored per row.
    stock_warehouse = models.ForeignKey(
        "nextintranet_warehouse.Warehouse",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="sales_orders",
        verbose_name=_("Stock warehouse"),
    )
    stock_reserved_at = models.DateTimeField(null=True, blank=True, verbose_name=_("Stock reserved at"))
    stock_reserved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    stock_issued_at = models.DateTimeField(null=True, blank=True, verbose_name=_("Stock issued at"))
    stock_issued_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )

    class Meta:
        ordering = ["-created_at"]
        verbose_name = _("Order")
        verbose_name_plural = _("Orders")

    def __str__(self):
        return f"{self.number} {self.title}".strip()

    @property
    def is_editable(self) -> bool:
        return self.status in ORDER_EDITABLE_STATUSES


class OrderItem(models.Model):
    order = models.ForeignKey(Order, on_delete=models.CASCADE, related_name="items")
    position = models.PositiveIntegerField(default=0)
    # Set for items picked from the warehouse; manual items leave it empty.
    component = models.ForeignKey(
        "nextintranet_warehouse.Component",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="sales_order_items",
    )
    name = models.CharField(max_length=255, blank=True)
    description = models.TextField(blank=True)
    quantity = models.DecimalField(max_digits=14, decimal_places=3, default=1)
    unit = models.CharField(max_length=16, blank=True, default="ks")
    # Net price (without VAT) when the seller is a VAT payer, the final price otherwise.
    unit_price = models.DecimalField(max_digits=14, decimal_places=4, default=0)
    discount_percent = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    vat_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    # What one unit costs us; only used for the margin overview, never printed.
    unit_cost = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True)

    class Meta:
        ordering = ["position", "id"]

    def __str__(self):
        return f"{self.quantity} × {self.name}"


class OrderMaterial(models.Model):
    """A warehouse component the order uses up: the stock part of its costs.

    A line taken over from an item (`order_item`) counts per unit of that item, so it
    follows the item's quantity; a line of its own holds the total quantity. The lines are
    reserved in the order's warehouse and issued from stock when the order is completed.
    """

    order = models.ForeignKey(Order, on_delete=models.CASCADE, related_name="materials")
    order_item = models.ForeignKey(
        OrderItem, on_delete=models.CASCADE, null=True, blank=True, related_name="materials"
    )
    component = models.ForeignKey(
        "nextintranet_warehouse.Component", on_delete=models.PROTECT, related_name="sales_order_materials"
    )
    quantity = models.DecimalField(max_digits=14, decimal_places=3, default=1)
    # What one unit costs us, in the order currency; replaced by the real stock price on issue.
    unit_cost = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True)
    note = models.CharField(max_length=255, blank=True)
    position = models.PositiveIntegerField(default=0)
    # Set when the line was issued from stock.
    issued_quantity = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)

    class Meta:
        ordering = ["position", "id"]
        verbose_name = _("Order material")
        verbose_name_plural = _("Order materials")

    def __str__(self):
        return f"{self.total_quantity} × {self.component}"

    @property
    def total_quantity(self):
        if self.order_item_id is not None:
            return self.quantity * self.order_item.quantity
        return self.quantity


class OrderExpense(models.Model):
    """A cost that arose on the order (net, in the order currency)."""

    order = models.ForeignKey(Order, on_delete=models.CASCADE, related_name="expenses")
    date = models.DateField()
    description = models.CharField(max_length=255)
    supplier = models.CharField(max_length=255, blank=True)
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    note = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["date", "id"]

    def __str__(self):
        return f"{self.description} ({self.amount})"


class DocumentType(models.TextChoices):
    QUOTE = "quote", _("Quote")
    PROFORMA = "proforma", _("Proforma invoice")
    INVOICE = "invoice", _("Invoice")


class DocumentStatus(models.TextChoices):
    ISSUED = "issued", _("Issued")
    PAID = "paid", _("Paid")
    CANCELLED = "cancelled", _("Cancelled")
    # A quote that a newer version of itself took the place of; kept for the record.
    REPLACED = "replaced", _("Replaced")


class OrderDocument(NIModel):
    order = models.ForeignKey(Order, on_delete=models.PROTECT, related_name="documents")
    # Copied from the order so the number series stays per seller even if the order changes.
    seller = models.ForeignKey(Seller, on_delete=models.PROTECT, related_name="documents")
    doc_type = models.CharField(max_length=16, choices=DocumentType.choices)
    number = models.CharField(max_length=32)
    status = models.CharField(max_length=16, choices=DocumentStatus.choices, default=DocumentStatus.ISSUED)

    issue_date = models.DateField()
    due_date = models.DateField(null=True, blank=True)
    taxable_date = models.DateField(null=True, blank=True)
    valid_until = models.DateField(null=True, blank=True)
    # The day the last payment made it fully paid.
    paid_at = models.DateField(null=True, blank=True)
    variable_symbol = models.CharField(max_length=10, blank=True)

    currency = models.CharField(max_length=10)
    total_net = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    total_vat = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    total = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    # Paid proformas settled by this invoice.
    advance_deducted = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    amount_due = models.DecimalField(max_digits=14, decimal_places=2, default=0)

    # Everything the PDF needs: seller, customer, items, totals, payment method, texts.
    snapshot = models.JSONField(default=dict)

    issued_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )

    class Meta:
        ordering = ["-issue_date", "-created_at"]
        constraints = [
            models.UniqueConstraint(fields=["seller", "doc_type", "number"], name="invoicing_document_number_unique"),
        ]
        verbose_name = _("Order document")
        verbose_name_plural = _("Order documents")

    def __str__(self):
        return f"{self.get_doc_type_display()} {self.number}"


class DocumentPayment(models.Model):
    """Money received for a proforma invoice or an invoice. A document paid in parts has several."""

    document = models.ForeignKey(OrderDocument, on_delete=models.CASCADE, related_name="payments")
    date = models.DateField()
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    note = models.CharField(max_length=255, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["date", "id"]
        verbose_name = _("Document payment")
        verbose_name_plural = _("Document payments")

    def __str__(self):
        return f"{self.amount} on {self.date}"
