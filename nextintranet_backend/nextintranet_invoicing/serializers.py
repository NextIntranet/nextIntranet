from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.utils import timezone
from rest_framework import serializers

from nextintranet_warehouse.models.component import Component

from .calc import line_net
from .models import (
    Carrier,
    Delivery,
    DeliveryItem,
    DeliveryParcel,
    CatalogItem,
    CatalogItemOption,
    Customer,
    DocumentPayment,
    NumberSeries,
    Order,
    OrderDocument,
    OrderExpense,
    OrderItem,
    OrderItemExtra,
    PaymentMethod,
    Seller,
    SellerBankAccount,
)
from .permissions import has_sales_level
from .deliveries import delivery_summary
from .services import (
    next_order_number,
    order_totals,
    paid_amount,
    payment_method_snapshot,
    payment_lock,
    payment_summary,
    price_in_currency,
    remaining_amount,
    user_name,
    validate_currency,
    validate_number_format,
)

User = get_user_model()


def _known_currency(value: str) -> str:
    try:
        return validate_currency(value)
    except DjangoValidationError as exc:
        raise serializers.ValidationError(exc.messages)


class SellerBankAccountSerializer(serializers.ModelSerializer):
    # Given for an account that already exists; left out for a new one.
    id = serializers.UUIDField(required=False)

    class Meta:
        model = SellerBankAccount
        fields = ["id", "label", "currency", "account_number", "bank_name", "iban", "swift", "is_default"]

    def validate_currency(self, value):
        return _known_currency(value) if value.strip() else ""

    def validate(self, attrs):
        if not (attrs.get("account_number") or "").strip() and not (attrs.get("iban") or "").strip():
            raise serializers.ValidationError("A bank account needs an account number or an IBAN.")
        return attrs


class SellerSerializer(serializers.ModelSerializer):
    # Written as a whole: the list sent replaces the seller's accounts.
    bank_accounts = SellerBankAccountSerializer(many=True, required=False)

    class Meta:
        model = Seller
        fields = [
            "id", "name", "street", "city", "zip_code", "country", "company_id", "vat_id", "is_vat_payer",
            "register_note", "email", "phone", "website", "bank_accounts",
            "default_currency", "default_due_days", "default_vat_rate",
            "document_footer", "is_default", "is_active", "created_at",
        ]
        read_only_fields = ["created_at"]

    def validate_default_currency(self, value):
        return _known_currency(value)

    @transaction.atomic
    def create(self, validated_data):
        accounts = validated_data.pop("bank_accounts", [])
        seller = super().create(validated_data)
        self._sync_accounts(seller, accounts)
        return seller

    @transaction.atomic
    def update(self, instance, validated_data):
        accounts = validated_data.pop("bank_accounts", None)
        seller = super().update(instance, validated_data)
        if accounts is not None:
            self._sync_accounts(seller, accounts)
        return seller

    def _sync_accounts(self, seller: Seller, accounts: list[dict]):
        existing = {account.id: account for account in seller.bank_accounts.all()}
        kept = []
        for data in accounts:
            account = existing.get(data.pop("id", None)) or SellerBankAccount(seller=seller)
            for field, value in data.items():
                setattr(account, field, value)
            account.save()
            kept.append(account)
        seller.bank_accounts.exclude(pk__in=[account.pk for account in kept]).delete()
        # Exactly one default, so a document in a currency without its own account has a home.
        defaults = [account for account in kept if account.is_default]
        for index, account in enumerate(kept):
            should_be_default = account is (defaults[0] if defaults else kept[0])
            if account.is_default != should_be_default:
                account.is_default = should_be_default
                account.save(update_fields=["is_default"])
        # Drop the instance's cached relation so the response shows the saved accounts.
        getattr(seller, "_prefetched_objects_cache", {}).pop("bank_accounts", None)


class NumberSeriesSerializer(serializers.ModelSerializer):
    next_order_number = serializers.SerializerMethodField()
    orders_count = serializers.SerializerMethodField()

    class Meta:
        model = NumberSeries
        fields = [
            "id", "name", "order_format", "quote_format", "proforma_format", "invoice_format", "delivery_format",
            "is_default", "is_active", "next_order_number", "orders_count", "created_at",
        ]
        read_only_fields = ["created_at"]

    def get_next_order_number(self, obj) -> str:
        return next_order_number(obj)

    def get_orders_count(self, obj) -> int:
        return obj.orders.count() if obj.pk else 0

    def _format(self, value, *, document: bool):
        try:
            return validate_number_format(value, document=document)
        except DjangoValidationError as exc:
            raise serializers.ValidationError(exc.messages)

    def validate_order_format(self, value):
        return self._format(value, document=False)

    def validate_quote_format(self, value):
        return self._format(value, document=True)

    def validate_proforma_format(self, value):
        return self._format(value, document=True)

    def validate_invoice_format(self, value):
        return self._format(value, document=True)

    def validate_delivery_format(self, value):
        return self._format(value, document=True)


class PaymentMethodSerializer(serializers.ModelSerializer):
    class Meta:
        model = PaymentMethod
        fields = ["id", "name", "name_en", "is_transfer", "is_default", "is_active", "position"]
        read_only_fields = ["position"]


class PricedSerializer(serializers.ModelSerializer):
    """For price list rows that hold a price per currency in a `prices` dict.

    The UI saves each field on its own as the user tabs through a row, so an update merges
    the given currencies into the stored ones under a row lock; a null removes a currency.
    """

    # Set by rows that must keep a price in at least one currency.
    price_required_message = ""

    # {"CZK": "1500", "EUR": "60"}
    prices = serializers.DictField(
        child=serializers.DecimalField(max_digits=14, decimal_places=4, min_value=0, allow_null=True),
        required=False,
    )
    # The price for the order being edited (`?currency=EUR` or serializer context).
    price = serializers.SerializerMethodField()

    def validate_prices(self, value):
        prices = {}
        for code, amount in value.items():
            code = _known_currency(code)
            prices[code] = None if amount is None else str(amount)
        return prices

    def get_price(self, obj):
        currency = self.context.get("currency")
        if not currency:
            return None
        amount, converted = price_in_currency(obj.prices, currency, self.context.get("rates"))
        return {"currency": currency, "unit_price": str(amount), "converted": converted}

    def _entered(self, prices: dict) -> dict:
        entered = {code: amount for code, amount in prices.items() if amount is not None}
        if self.price_required_message and not entered:
            raise serializers.ValidationError({"prices": [self.price_required_message]})
        return entered

    def create(self, validated_data):
        validated_data["prices"] = self._entered(validated_data.pop("prices", {}))
        return super().create(validated_data)

    def update(self, instance, validated_data):
        prices = validated_data.pop("prices", None)
        with transaction.atomic():
            if prices is not None:
                stored = type(instance).objects.select_for_update().get(pk=instance.pk).prices or {}
                instance.prices = self._entered({**stored, **prices})
                instance.save(update_fields=["prices"])
            for field, value in validated_data.items():
                setattr(instance, field, value)
            if validated_data:
                instance.save(update_fields=list(validated_data))
        return instance


class CatalogItemOptionSerializer(PricedSerializer):
    # An option without a price would go into orders for free without anyone noticing.
    price_required_message = "A sub-item needs a price in at least one currency; enter 0 if it is free."

    class Meta:
        model = CatalogItemOption
        fields = ["id", "name", "prices", "price", "position"]


class CatalogItemSerializer(PricedSerializer):
    options = CatalogItemOptionSerializer(many=True, read_only=True)

    class Meta:
        model = CatalogItem
        fields = [
            "id", "name", "description", "unit", "prices", "price", "vat_rate", "unit_cost", "options",
            "is_service", "is_active", "created_at",
        ]
        read_only_fields = ["created_at"]

    def validate_vat_rate(self, value):
        if value is not None and (value < 0 or value > 100):
            raise serializers.ValidationError("VAT rate must be between 0 and 100 %.")
        return value


class CustomerSerializer(serializers.ModelSerializer):
    orders_count = serializers.SerializerMethodField()

    class Meta:
        model = Customer
        fields = [
            "id", "name", "contact_person", "street", "city", "zip_code", "country", "company_id", "vat_id",
            "email", "phone", "note", "is_active", "orders_count", "created_at",
        ]
        read_only_fields = ["created_at"]

    def get_orders_count(self, obj) -> int:
        # Annotated by the list view; a freshly created customer has no orders yet.
        return getattr(obj, "orders_count", 0)


class OrderItemExtraSerializer(serializers.ModelSerializer):
    """A sub-item of an order line; its price is added to the line's unit price."""

    option_id = serializers.IntegerField(read_only=True, allow_null=True)

    class Meta:
        model = OrderItemExtra
        fields = ["id", "option_id", "name", "unit_price", "list_price", "position"]
        # A negative price is allowed: a sub-item can be a discount, e.g. "Extra sale".
        read_only_fields = ["list_price", "position"]


class OrderItemSerializer(serializers.ModelSerializer):
    component_id = serializers.PrimaryKeyRelatedField(
        source="component", queryset=Component.objects.all(), required=False, allow_null=True
    )
    component_name = serializers.CharField(source="component.name", read_only=True, default=None)
    catalog_item_id = serializers.UUIDField(read_only=True, allow_null=True)
    extras = OrderItemExtraSerializer(many=True, read_only=True)
    # The base price plus the sub-items: what the document prints as the unit price.
    full_unit_price = serializers.SerializerMethodField()
    # The same from the price list, to show a deviation; null for lines not from the price list.
    full_list_price = serializers.SerializerMethodField()
    # Price minus price list price per unit, over the parts that have one; null without any.
    list_difference = serializers.SerializerMethodField()
    total_net = serializers.SerializerMethodField()

    class Meta:
        model = OrderItem
        fields = [
            "id", "position", "component_id", "component_name", "catalog_item_id", "name", "description",
            "quantity", "unit", "unit_price", "list_price", "extras", "full_unit_price", "full_list_price",
            "list_difference", "discount_percent", "vat_rate", "unit_cost", "total_net", "is_service",
        ]
        read_only_fields = ["list_price"]

    def get_full_unit_price(self, obj) -> str:
        return str(obj.full_unit_price)

    def get_full_list_price(self, obj) -> str | None:
        value = obj.full_list_price
        return None if value is None else str(value)

    def get_list_difference(self, obj) -> str | None:
        value = obj.list_difference
        return None if value is None else str(value)

    def get_total_net(self, obj) -> str:
        return str(line_net(obj.quantity, obj.full_unit_price, obj.discount_percent))

    def validate_discount_percent(self, value):
        if value < 0 or value > 100:
            raise serializers.ValidationError("Discount must be between 0 and 100 %.")
        return value

    def validate_vat_rate(self, value):
        if value < 0 or value > 100:
            raise serializers.ValidationError("VAT rate must be between 0 and 100 %.")
        return value


class OrderExpenseSerializer(serializers.ModelSerializer):
    class Meta:
        model = OrderExpense
        fields = ["id", "date", "description", "supplier", "amount", "note", "created_at"]
        read_only_fields = ["created_at"]


class DocumentPaymentSerializer(serializers.ModelSerializer):
    class Meta:
        model = DocumentPayment
        fields = ["id", "date", "amount", "note", "metadata"]


class OrderPaymentSerializer(serializers.ModelSerializer):
    """A payment of the order with the document it went to, if any; negative is a refund."""

    document_id = serializers.UUIDField(read_only=True, allow_null=True)
    document_number = serializers.CharField(source="document.number", read_only=True, default=None)
    document_type = serializers.CharField(source="document.doc_type", read_only=True, default=None)
    document_status = serializers.CharField(source="document.status", read_only=True, default=None)
    # The invoice that deducted the payment as an advance: then only its note and metadata can change.
    locked_by = serializers.SerializerMethodField()

    class Meta:
        model = DocumentPayment
        fields = [
            "id", "date", "amount", "note", "metadata", "document_id", "document_number", "document_type",
            "document_status", "locked_by",
        ]

    def get_locked_by(self, obj) -> str | None:
        invoice = payment_lock(obj)
        return invoice.number if invoice else None


class OrderDocumentSerializer(serializers.ModelSerializer):
    order_id = serializers.UUIDField(read_only=True)
    order_number = serializers.CharField(source="order.number", read_only=True)
    customer_name = serializers.SerializerMethodField()
    issued_by_name = serializers.SerializerMethodField()
    is_overdue = serializers.SerializerMethodField()
    # The name the document was issued with, in the document's language.
    payment_method = serializers.SerializerMethodField()
    # Money received so far and what is left; a document paid in parts has several payments.
    payments = DocumentPaymentSerializer(many=True, read_only=True)
    paid_amount = serializers.SerializerMethodField()
    remaining_amount = serializers.SerializerMethodField()

    class Meta:
        model = OrderDocument
        fields = [
            "id", "order_id", "order_number", "customer_name", "doc_type", "number", "status",
            "issue_date", "due_date", "taxable_date", "valid_until", "paid_at", "payment_method",
            "variable_symbol", "currency", "total_net", "total_vat", "total", "advance_deducted",
            "amount_due", "paid_amount", "remaining_amount", "payments", "is_overdue", "issued_by_name",
            "created_at",
        ]

    def get_payment_method(self, obj) -> str:
        method = payment_method_snapshot(obj.snapshot.get("payment_method"))
        if obj.snapshot.get("language") == "en":
            return method["name_en"] or method["name"]
        return method["name"]

    def get_paid_amount(self, obj) -> str:
        return str(paid_amount(obj))

    def get_remaining_amount(self, obj) -> str:
        return str(remaining_amount(obj))

    def get_customer_name(self, obj):
        return (obj.snapshot.get("customer") or {}).get("name")

    def get_issued_by_name(self, obj):
        return obj.snapshot.get("issued_by") or None

    def get_is_overdue(self, obj) -> bool:
        return bool(obj.status == "issued" and obj.due_date and obj.due_date < timezone.localdate())


def _stringify(value):
    if isinstance(value, dict):
        return {key: _stringify(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_stringify(item) for item in value]
    if value is None or isinstance(value, (bool, int)):
        return value
    return str(value)


class CarrierSerializer(serializers.ModelSerializer):
    class Meta:
        model = Carrier
        fields = ["id", "name", "tracking_url_template", "is_default", "is_active", "position"]
        read_only_fields = ["position"]

    def validate_tracking_url_template(self, value):
        value = (value or "").strip()
        if value and "{tracking}" not in value:
            raise serializers.ValidationError("Put {tracking} where the parcel number goes.")
        return value


class DeliveryItemSerializer(serializers.ModelSerializer):
    order_item_id = serializers.IntegerField(read_only=True)
    name = serializers.CharField(source="order_item.name", read_only=True)
    unit = serializers.CharField(source="order_item.unit", read_only=True)
    ordered = serializers.DecimalField(source="order_item.quantity", max_digits=14, decimal_places=3, read_only=True)
    extras = serializers.SerializerMethodField()

    class Meta:
        model = DeliveryItem
        fields = ["id", "order_item_id", "name", "unit", "ordered", "extras", "quantity", "note"]

    def get_extras(self, obj) -> list[str]:
        return [extra.name for extra in obj.order_item.extras.all()]


class DeliveryParcelSerializer(serializers.ModelSerializer):
    # The typed link, else the carrier's link with the number filled in.
    link = serializers.CharField(read_only=True)

    class Meta:
        model = DeliveryParcel
        fields = ["id", "tracking_number", "tracking_url", "link", "weight_kg", "note", "position"]


class DeliverySerializer(serializers.ModelSerializer):
    order_id = serializers.UUIDField(read_only=True)
    order_number = serializers.CharField(source="order.number", read_only=True)
    carrier_id = serializers.IntegerField(read_only=True, allow_null=True)
    carrier_name = serializers.CharField(source="carrier.name", read_only=True, default=None)
    items = DeliveryItemSerializer(many=True, read_only=True)
    parcels = DeliveryParcelSerializer(many=True, read_only=True)
    created_by_name = serializers.SerializerMethodField()

    class Meta:
        model = Delivery
        fields = [
            "id", "order_id", "order_number", "number", "status", "dispatch_date", "delivered_at", "carrier_id",
            "carrier_name", "recipient", "contact_person", "phone", "street", "city", "zip_code", "country", "note",
            "internal_note", "items", "parcels", "created_by_name", "created_at", "updated_at",
        ]

    def get_created_by_name(self, obj) -> str:
        return user_name(obj.created_by)


class OrderListSerializer(serializers.ModelSerializer):
    seller_id = serializers.PrimaryKeyRelatedField(source="seller", queryset=Seller.objects.all(), required=False)
    seller_name = serializers.CharField(source="seller.name", read_only=True)
    customer_id = serializers.PrimaryKeyRelatedField(source="customer", queryset=Customer.objects.all())
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    series_id = serializers.PrimaryKeyRelatedField(
        source="series", queryset=NumberSeries.objects.all(), required=False, allow_null=True
    )
    series_name = serializers.CharField(source="series.name", read_only=True, default=None)
    # Generated from the series on create; may be typed to take over an existing numbering.
    number = serializers.CharField(max_length=32, required=False, allow_blank=True)
    payment_method_id = serializers.PrimaryKeyRelatedField(
        source="payment_method", queryset=PaymentMethod.objects.all(), required=False, allow_null=True
    )
    payment_method_name = serializers.CharField(source="payment_method.name", read_only=True, default=None)
    # Whoever creates the order unless given; the views let only a sales administrator pick another user.
    responsible_id = serializers.PrimaryKeyRelatedField(
        source="responsible", queryset=User.objects.filter(is_active=True), required=False
    )
    responsible_name = serializers.SerializerMethodField()
    created_by_name = serializers.SerializerMethodField()
    totals = serializers.SerializerMethodField()
    payment = serializers.SerializerMethodField()
    # Delivery state: none / partial / delivered, with per-line quantities.
    delivery = serializers.SerializerMethodField()
    is_editable = serializers.BooleanField(read_only=True)

    class Meta:
        model = Order
        fields = [
            "id", "number", "title", "status", "seller_id", "seller_name", "customer_id", "customer_name",
            "series_id", "series_name", "payment_method_id", "payment_method_name",
            "responsible_id", "responsible_name",
            "currency", "language", "customer_reference", "note", "internal_note", "is_editable",
            "totals", "payment", "delivery", "created_by_name", "created_at", "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]

    def validate_number(self, value):
        value = value.strip()
        if self.instance is None:
            return value  # empty on create means "generate it"
        if not value:
            raise serializers.ValidationError("Order number cannot be empty.")
        if Order.objects.exclude(pk=self.instance.pk).filter(number=value).exists():
            raise serializers.ValidationError(f"Order number {value} is already used.")
        return value

    def validate_responsible_id(self, value):
        if not has_sales_level(value, "write"):
            raise serializers.ValidationError(f"{user_name(value)} cannot edit orders, so cannot be responsible for one.")
        return value

    def get_responsible_name(self, obj):
        return user_name(obj.responsible) or None

    def get_created_by_name(self, obj):
        return user_name(obj.created_by) or None

    def get_totals(self, obj):
        totals = order_totals(obj)
        totals.pop("line_totals")
        return _stringify(totals)

    def get_delivery(self, obj):
        return _stringify(delivery_summary(obj))

    def get_payment(self, obj):
        return _stringify(payment_summary(obj))

    def validate_currency(self, value):
        return _known_currency(value)


class OrderDetailSerializer(OrderListSerializer):
    seller = SellerSerializer(read_only=True)
    customer = CustomerSerializer(read_only=True)
    items = OrderItemSerializer(many=True, read_only=True)
    expenses = OrderExpenseSerializer(many=True, read_only=True)
    documents = OrderDocumentSerializer(many=True, read_only=True)
    # Every payment of the order, also those without a document and refunds.
    payments = OrderPaymentSerializer(many=True, read_only=True)
    deliveries = DeliverySerializer(many=True, read_only=True)

    class Meta(OrderListSerializer.Meta):
        fields = OrderListSerializer.Meta.fields + [
            "seller", "customer", "items", "expenses", "documents", "payments", "deliveries",
        ]
