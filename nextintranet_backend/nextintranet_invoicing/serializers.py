from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.utils import timezone
from rest_framework import serializers

from nextintranet_warehouse.models.component import Component
from nextintranet_warehouse.models.warehouse import Warehouse

from .calc import line_net
from .models import (
    CatalogItem,
    CatalogItemComponent,
    CatalogItemOption,
    Customer,
    DocumentPayment,
    NumberSeries,
    Order,
    OrderDocument,
    OrderExpense,
    OrderItem,
    OrderMaterial,
    PaymentMethod,
    Seller,
    SellerBankAccount,
)
from .permissions import has_sales_level
from .stock import material_availability, material_shortages, stock_state, warehouse_choices
from .services import (
    next_order_number,
    order_totals,
    paid_amount,
    payment_method_snapshot,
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
            "id", "name", "order_format", "quote_format", "proforma_format", "invoice_format",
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


class CatalogItemComponentSerializer(serializers.ModelSerializer):
    """A warehouse component a price list item (or one of its options) is made of."""

    component_id = serializers.PrimaryKeyRelatedField(source="component", queryset=Component.objects.all())
    component_name = serializers.CharField(source="component.name", read_only=True)
    option_id = serializers.IntegerField(read_only=True, allow_null=True)

    class Meta:
        model = CatalogItemComponent
        fields = ["id", "component_id", "component_name", "option_id", "quantity", "position"]
        read_only_fields = ["position"]

    def validate_quantity(self, value):
        if value <= 0:
            raise serializers.ValidationError("The quantity must be more than zero.")
        return value


class CatalogItemOptionSerializer(PricedSerializer):
    # An option without a price would go into orders for free without anyone noticing.
    price_required_message = "An option needs a price in at least one currency; enter 0 if it is free."
    # Stock material the option adds when it is ticked.
    components = CatalogItemComponentSerializer(many=True, read_only=True)

    class Meta:
        model = CatalogItemOption
        fields = ["id", "name", "prices", "price", "position", "components"]


class CatalogItemSerializer(PricedSerializer):
    options = CatalogItemOptionSerializer(many=True, read_only=True)
    # Stock material of the item itself (not of its options).
    components = serializers.SerializerMethodField()

    class Meta:
        model = CatalogItem
        fields = [
            "id", "name", "description", "unit", "prices", "price", "vat_rate", "unit_cost", "options",
            "components", "is_active", "created_at",
        ]
        read_only_fields = ["created_at"]

    def get_components(self, obj):
        links = [link for link in obj.components.all() if link.option_id is None]
        return CatalogItemComponentSerializer(links, many=True).data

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


class OrderItemSerializer(serializers.ModelSerializer):
    component_id = serializers.PrimaryKeyRelatedField(
        source="component", queryset=Component.objects.all(), required=False, allow_null=True
    )
    component_name = serializers.CharField(source="component.name", read_only=True, default=None)
    total_net = serializers.SerializerMethodField()
    # What the item's stock material costs per unit of the item; null without material, and
    # then `unit_cost` is what counts.
    stock_unit_cost = serializers.SerializerMethodField()

    class Meta:
        model = OrderItem
        fields = [
            "id", "position", "component_id", "component_name", "name", "description", "quantity", "unit",
            "unit_price", "discount_percent", "vat_rate", "unit_cost", "stock_unit_cost", "total_net",
        ]

    def get_total_net(self, obj) -> str:
        return str(line_net(obj.quantity, obj.unit_price, obj.discount_percent))

    def get_stock_unit_cost(self, obj):
        if obj.pk is None:
            return None
        materials = list(obj.materials.all())
        if not materials:
            return None
        total = sum((material.quantity * (material.unit_cost or 0) for material in materials), Decimal(0))
        return str(total.quantize(Decimal("0.0001")))

    def validate_discount_percent(self, value):
        if value < 0 or value > 100:
            raise serializers.ValidationError("Discount must be between 0 and 100 %.")
        return value

    def validate_vat_rate(self, value):
        if value < 0 or value > 100:
            raise serializers.ValidationError("VAT rate must be between 0 and 100 %.")
        return value


class OrderMaterialSerializer(serializers.ModelSerializer):
    """A warehouse component the order uses up. `quantity` is per unit of `order_item` when
    the line came with an item, else the total; `total_quantity` is always the total."""

    component_id = serializers.PrimaryKeyRelatedField(source="component", queryset=Component.objects.all())
    component_name = serializers.CharField(source="component.name", read_only=True)
    order_item_id = serializers.IntegerField(read_only=True, allow_null=True)
    order_item_name = serializers.CharField(source="order_item.name", read_only=True, default=None)
    total_quantity = serializers.SerializerMethodField()
    total_cost = serializers.SerializerMethodField()
    # In the order's warehouse, not counting this order's own hold (earlier lines of the same
    # component are taken off); null when unknown.
    available = serializers.SerializerMethodField()

    class Meta:
        model = OrderMaterial
        fields = [
            "id", "position", "order_item_id", "order_item_name", "component_id", "component_name",
            "quantity", "total_quantity", "unit_cost", "total_cost", "note", "issued_quantity", "available",
        ]
        read_only_fields = ["position", "issued_quantity"]

    def validate_quantity(self, value):
        if value <= 0:
            raise serializers.ValidationError("The quantity must be more than zero.")
        return value

    def get_total_quantity(self, obj) -> str:
        return str(obj.total_quantity)

    def get_total_cost(self, obj):
        if obj.unit_cost is None:
            return None
        return str((obj.total_quantity * obj.unit_cost).quantize(Decimal("0.01")))

    def get_available(self, obj):
        return (self.context.get("availability") or {}).get(obj.id)


class OrderExpenseSerializer(serializers.ModelSerializer):
    class Meta:
        model = OrderExpense
        fields = ["id", "date", "description", "supplier", "amount", "note", "created_at"]
        read_only_fields = ["created_at"]


class DocumentPaymentSerializer(serializers.ModelSerializer):
    class Meta:
        model = DocumentPayment
        fields = ["id", "date", "amount", "note"]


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
    is_editable = serializers.BooleanField(read_only=True)
    # The warehouse the order's stock material is reserved in and issued from.
    stock_warehouse_id = serializers.PrimaryKeyRelatedField(
        source="stock_warehouse",
        queryset=Warehouse.objects.filter(is_warehouse=True),
        required=False,
        allow_null=True,
    )
    # none / reserved / issued
    stock_state = serializers.SerializerMethodField()

    class Meta:
        model = Order
        fields = [
            "id", "number", "title", "status", "seller_id", "seller_name", "customer_id", "customer_name",
            "series_id", "series_name", "payment_method_id", "payment_method_name",
            "responsible_id", "responsible_name",
            "currency", "language", "customer_reference", "note", "internal_note", "is_editable",
            "totals", "payment", "stock_warehouse_id", "stock_state", "created_by_name", "created_at", "updated_at",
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

    def get_stock_state(self, obj) -> str:
        return stock_state(obj)

    def validate_stock_warehouse_id(self, value):
        if self.instance is not None and self.instance.stock_issued_at and value != self.instance.stock_warehouse:
            raise serializers.ValidationError("The material is already issued; return it to stock to change the warehouse.")
        return value

    def get_responsible_name(self, obj):
        return user_name(obj.responsible) or None

    def get_created_by_name(self, obj):
        return user_name(obj.created_by) or None

    def get_totals(self, obj):
        totals = order_totals(obj)
        totals.pop("line_totals")
        return _stringify(totals)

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
    materials = serializers.SerializerMethodField()
    stock = serializers.SerializerMethodField()

    class Meta(OrderListSerializer.Meta):
        fields = OrderListSerializer.Meta.fields + [
            "seller", "customer", "items", "materials", "stock", "expenses", "documents",
        ]

    def get_materials(self, obj):
        context = {**self.context, "availability": material_availability(obj)}
        return OrderMaterialSerializer(obj.materials.all(), many=True, context=context).data

    def get_stock(self, obj) -> dict:
        """Where the material is taken from and how far it got."""
        return {
            "state": stock_state(obj),
            "warehouse_id": str(obj.stock_warehouse_id) if obj.stock_warehouse_id else None,
            "warehouse_name": obj.stock_warehouse.full_path if obj.stock_warehouse_id else None,
            "reserved_at": obj.stock_reserved_at,
            "reserved_by_name": user_name(obj.stock_reserved_by) or None,
            "issued_at": obj.stock_issued_at,
            "issued_by_name": user_name(obj.stock_issued_by) or None,
            "warehouses": warehouse_choices(),
            # Per component: needed, free besides this order, on its way, missing, requested.
            "shortages": material_shortages(obj),
        }
