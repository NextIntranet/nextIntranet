"""MCP tools for sales orders ("zakázky"): customers, orders, items, expenses and documents."""
import json
from decimal import Decimal
import uuid
from datetime import date

from django.conf import settings
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.db.models import Q
from mcp_server import MCPToolset
from rest_framework.exceptions import PermissionDenied
from rest_framework.renderers import JSONRenderer

from nextintranet_warehouse.mcp_tools import _clamp_list_limit, _mcp_actor_user
from nextintranet_warehouse.mcp_tools import _require_read as _require_mcp_read
from nextintranet_warehouse.mcp_tools import _require_write as _require_mcp_write
from nextintranet_warehouse.models.component import Component

from . import deliveries, services
from .models import (
    Carrier,
    Delivery,
    DeliveryStatus,
    CatalogItem,
    Customer,
    DocumentType,
    NumberSeries,
    Order,
    OrderDocument,
    OrderExpense,
    OrderItem,
    OrderItemExtra,
    OrderStatus,
    PaymentMethod,
    Seller,
)
from .permissions import SALES_DISABLED_MESSAGE, sales_enabled, sales_users
from .serializers import (
    CarrierSerializer,
    DeliverySerializer,
    CatalogItemSerializer,
    CustomerSerializer,
    NumberSeriesSerializer,
    OrderDetailSerializer,
    OrderDocumentSerializer,
    OrderExpenseSerializer,
    OrderItemExtraSerializer,
    OrderItemSerializer,
    OrderListSerializer,
    PaymentMethodSerializer,
    SellerSerializer,
)

CUSTOMER_FIELDS = (
    "name", "contact_person", "street", "city", "zip_code", "country", "company_id", "vat_id",
    "email", "phone", "note",
)
ITEM_FIELDS = ("name", "description", "quantity", "unit", "unit_price", "discount_percent", "vat_rate", "unit_cost", "is_service")


def _require_enabled():
    if not sales_enabled():
        raise PermissionDenied(SALES_DISABLED_MESSAGE)


def _require_read(request):
    _require_mcp_read(request)
    _require_enabled()


def _require_write(request):
    _require_mcp_write(request)
    _require_enabled()


def _json(data):
    """Serializer output as plain JSON types (UUIDs, dates and decimals become strings)."""
    return json.loads(JSONRenderer().render(data))


def _run(call, *args, **kwargs):
    try:
        return call(*args, **kwargs)
    except DjangoValidationError as exc:
        raise ValueError("; ".join(exc.messages))


def _parse_date(raw: str, field_name: str) -> date | None:
    value = (raw or "").strip()
    if not value:
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise ValueError(f"Invalid {field_name} '{raw}'. Use ISO format YYYY-MM-DD.")


def _orders():
    return Order.objects.select_related(
        "seller", "customer", "series", "created_by", "responsible", "payment_method"
    ).prefetch_related("items__component", "items__extras", "expenses", "documents__payments", "payments__document", "seller__bank_accounts",
        "deliveries__items__order_item__extras", "deliveries__parcels", "deliveries__carrier")


def _responsible_user(username: str):
    """A user who can be responsible for an order, by username."""
    user = sales_users("write").filter(username__iexact=(username or "").strip()).first()
    if user is None:
        known = ", ".join(candidate.get_username() for candidate in sales_users("write"))
        raise ValueError(f"User '{username}' cannot be responsible for an order. Users who can: {known}.")
    return user


def _resolve_order(order: str) -> Order:
    """Accept the order UUID or its number (e.g. 2026-001)."""
    ref = (order or "").strip()
    try:
        return _orders().get(id=uuid.UUID(ref))
    except ValueError:
        pass
    try:
        return _orders().get(number=ref)
    except Order.DoesNotExist:
        raise ValueError(f"Order '{order}' not found. Use the order UUID or number.")


def _order_payload(order: Order) -> dict:
    payload = _json(OrderDetailSerializer(_orders().get(pk=order.pk)).data)
    for document in payload["documents"]:
        document["pdf_url"] = _pdf_url(document["id"])
    return payload


def _document_payload(document: OrderDocument) -> dict:
    payload = _json(OrderDocumentSerializer(document).data)
    payload["pdf_url"] = _pdf_url(payload["id"])
    return payload


def _pdf_url(document_id) -> str:
    return f"{settings.SITE_URL.rstrip('/')}/api/v1/invoicing/documents/{document_id}/pdf/"


def _apply_item(order: Order, raw: dict) -> OrderItem:
    """Create or update one order line from an MCP item dict."""
    item = None
    if raw.get("item_id") is not None:
        item = order.items.filter(pk=raw["item_id"]).first()
        if item is None:
            raise ValueError(f"item_id {raw['item_id']} does not belong to this order.")

    data = {key: raw[key] for key in ITEM_FIELDS if key in raw and raw[key] is not None}
    if raw.get("component_id"):
        data["component_id"] = str(Component.objects.get(id=raw["component_id"]).id)
    catalog_item = None
    if raw.get("catalog_item_id"):
        catalog_item = CatalogItem.objects.filter(id=raw["catalog_item_id"]).first()
        if catalog_item is None:
            raise ValueError(f"Price list item {raw['catalog_item_id']} not found.")

    serializer = OrderItemSerializer(item, data=data, partial=True)
    if not serializer.is_valid():
        raise ValueError(json.dumps(serializer.errors, default=str))
    if item is not None:
        if "quantity" in serializer.validated_data:
            _run(deliveries.ensure_item_quantity, item, serializer.validated_data["quantity"])
        if serializer.validated_data.get("is_service") and not item.is_service:
            _run(deliveries.ensure_can_be_service, item)
        serializer.save()
    else:
        fields = dict(serializer.validated_data)
        if not fields.get("name") and catalog_item is None and not fields.get("component"):
            raise ValueError("A new item needs a name, a catalog_item_id or a component_id.")
        item = _run(
            services.create_order_item,
            order,
            fields,
            catalog_item,
            raw.get("option_ids") or (),
            raw.get("option_prices"),
        )
    _apply_extras(order, item, raw.get("extras") or (), raw.get("remove_extra_ids") or ())
    return item


def _apply_extras(order: Order, item: OrderItem, extras, remove_ids) -> None:
    """Create or update the sub-items of a line, then remove the listed ones."""
    if not isinstance(extras, (list, tuple)):
        raise ValueError("extras must be a list of objects.")
    for index, raw in enumerate(extras):
        if not isinstance(raw, dict):
            raise ValueError(f"extras[{index}] must be an object.")
        data = {key: raw[key] for key in ("name", "unit_price") if raw.get(key) is not None}
        extra = None
        if raw.get("extra_id") is not None:
            extra = item.extras.filter(pk=raw["extra_id"]).first()
            if extra is None:
                raise ValueError(f"extras[{index}]: extra_id {raw['extra_id']} does not belong to this item.")
        serializer = OrderItemExtraSerializer(extra, data=data, partial=True)
        if not serializer.is_valid():
            raise ValueError(f"extras[{index}]: {json.dumps(serializer.errors, default=str)}")
        if extra is not None:
            serializer.save()
            continue
        fields = {}
        if raw.get("option_id") is not None:
            fields = _run(services.extra_from_option, item, raw["option_id"], order.currency)
        fields.update(serializer.validated_data)
        if not fields.get("name"):
            raise ValueError(f"extras[{index}]: a new sub-item needs a name or an option_id.")
        fields.setdefault("position", services.next_extra_position(item))
        OrderItemExtra.objects.create(item=item, **fields)
    if remove_ids:
        item.extras.filter(pk__in=remove_ids).delete()


def _resolve_delivery(delivery_id: str) -> Delivery:
    try:
        return Delivery.objects.select_related("order").get(pk=uuid.UUID(str(delivery_id).strip()))
    except (ValueError, Delivery.DoesNotExist):
        raise ValueError(f"Delivery '{delivery_id}' not found. See list_sales_deliveries.")


def _resolve_carrier(value: str) -> Carrier:
    text = str(value).strip()
    carrier = Carrier.objects.filter(pk=int(text)).first() if text.isdigit() else None
    carrier = carrier or Carrier.objects.filter(name__iexact=text).first()
    if carrier is None:
        names = ", ".join(Carrier.objects.filter(is_active=True).values_list("name", flat=True))
        raise ValueError(f"Carrier '{value}' not found. Carriers: {names}.")
    return carrier


def _delivery_items(items):
    if items is None:
        return None
    if not isinstance(items, list):
        raise ValueError("items must be a list of {item_id, quantity, note}.")
    return [
        {"order_item": raw.get("item_id", raw.get("order_item_id")), "quantity": raw.get("quantity"), "note": raw.get("note", "")}
        for raw in items
    ]


def _delivery_payload(delivery: Delivery) -> dict:
    payload = _json(DeliverySerializer(Delivery.objects.prefetch_related("items__order_item__extras", "parcels").get(pk=delivery.pk)).data)
    payload["pdf_url"] = (
        f"{settings.SITE_URL.rstrip('/')}/api/v1/invoicing/orders/{delivery.order_id}/deliveries/{delivery.pk}/pdf/"
    )
    payload["order_delivery"] = _json(OrderDetailSerializer(_orders().get(pk=delivery.order_id)).data)["delivery"]
    return payload


class SalesReadToolset(MCPToolset):
    """Read-only tools for sales orders (zakázky), customers and issued documents."""

    def list_sellers(self) -> list[dict]:
        """List seller profiles (our issuing companies/persons). Each says whether it is a VAT payer,
        which decides if documents show VAT, and lists its bank_accounts (one may be kept per
        currency; a document uses the one for its currency, else the default)."""
        _require_read(self.request)
        return _json(SellerSerializer(Seller.objects.prefetch_related("bank_accounts"), many=True).data)

    def list_sales_carriers(self) -> list[dict]:
        """List the carriers deliveries can go with (Settings → Sales), with their tracking link
        template ({tracking} is replaced by a parcel's number)."""
        _require_read(self.request)
        return _json(CarrierSerializer(Carrier.objects.filter(is_active=True), many=True).data)

    def list_sales_deliveries(self, order: str) -> dict:
        """List the deliveries of an order (delivery notes with their lines and parcels) and its
        delivery state: per line ordered, delivered (dispatched deliveries), planned (drafts)
        and left to deliver; state none / partial / delivered. Services are not delivered.

        Args:
            order: Order UUID or number.
        """
        _require_read(self.request)
        instance = _resolve_order(order)
        payload = _order_payload(instance)
        return {"order": payload["number"], "delivery": payload["delivery"], "deliveries": payload["deliveries"]}

    def list_sales_payment_methods(self) -> list[dict]:
        """List the forms of payment an order can have (set up in Settings → Sales). A method with
        is_transfer prints the seller's bank account and the payment QR code on documents."""
        _require_read(self.request)
        return _json(PaymentMethodSerializer(PaymentMethod.objects.filter(is_active=True), many=True).data)

    def list_number_series(self) -> list[dict]:
        """List number series ("číselníky"): how orders and their documents are numbered.

        Formats use {year}, {yy}, {mm}, {seq} and, for documents, {order} (the order's number).
        next_order_number is what the next order of the series would get.
        """
        _require_read(self.request)
        return _json(NumberSeriesSerializer(NumberSeries.objects.all(), many=True).data)

    def list_sales_catalog_items(self, query: str = "", currency: str = "", limit: int = 200) -> list[dict]:
        """List the sales price list: predefined items (services, fees, products that are not
        warehouse components) with their unit, VAT rate, unit cost, unit prices and options
        (optional extras with their own prices, chosen when the item is added to an order).

        `prices` holds the price entered per currency, e.g. {"CZK": "1500", "EUR": "60"}. Pass
        `currency` to also get `price`: what an order in that currency would use, with
        `converted` true when it was computed by the exchange rate instead of entered.

        Args:
            query: Optional text search across name and description.
            currency: Optional currency code of the order being prepared, e.g. EUR.
            limit: Maximum number of results (default 200, max 500).
        """
        _require_read(self.request)
        queryset = CatalogItem.objects.filter(is_active=True).prefetch_related("options")
        if query:
            queryset = queryset.filter(Q(name__icontains=query) | Q(description__icontains=query))
        context = {}
        if currency:
            context = {"currency": currency.strip().upper(), "rates": services.currency_rates()}
        items = queryset[:_clamp_list_limit(limit, 200, 500)]
        return _json(CatalogItemSerializer(items, many=True, context=context).data)

    def list_customers(self, query: str = "", limit: int = 100) -> list[dict]:
        """List customers from the address book (recipients of orders and documents).

        Args:
            query: Optional text search across name, company ID (IČO), VAT ID (DIČ), city and e-mail.
            limit: Maximum number of results (default 100, max 500).
        """
        _require_read(self.request)
        queryset = Customer.objects.all()
        if query:
            queryset = queryset.filter(
                Q(name__icontains=query) | Q(company_id__icontains=query) | Q(vat_id__icontains=query)
                | Q(city__icontains=query) | Q(email__icontains=query)
            )
        return _json(CustomerSerializer(queryset[:_clamp_list_limit(limit, 100, 500)], many=True).data)

    def list_sales_orders(self, query: str = "", status: str = "", customer_id: str = "", limit: int = 100) -> list[dict]:
        """List sales orders (zakázky): one row per order with customer, status, totals and payment state.

        Statuses: draft, quoted (quote sent), in_progress, awaiting_payment, paid, cancelled.
        The payment block is derived from proformas and invoices: state none / awaiting / overdue / paid.

        Args:
            query: Optional text search across order number, title, customer name and document numbers.
            status: Optional status filter; several statuses separated by commas.
            customer_id: Optional customer UUID.
            limit: Maximum number of results (default 100, max 500).
        """
        _require_read(self.request)
        queryset = _orders()
        if query:
            queryset = queryset.filter(
                Q(number__icontains=query) | Q(title__icontains=query) | Q(customer__name__icontains=query)
                | Q(documents__number__icontains=query)
            ).distinct()
        if status:
            queryset = queryset.filter(status__in=[value.strip() for value in status.split(",")])
        if customer_id:
            queryset = queryset.filter(customer_id=customer_id)
        return _json(OrderListSerializer(queryset[:_clamp_list_limit(limit, 100, 500)], many=True).data)

    def get_sales_order(self, order: str) -> dict:
        """Get a sales order with its seller, customer, items, expenses, issued documents, totals
        (net, VAT, cost, expenses, margin) and payment state.

        Args:
            order: Order UUID or order number (e.g. 2026-001).
        """
        _require_read(self.request)
        return _order_payload(_resolve_order(order))

    def list_sales_documents(self, doc_type: str = "", status: str = "", order: str = "", limit: int = 200) -> list[dict]:
        """List issued documents (quotes, proforma invoices, invoices) with totals and a pdf_url.

        Args:
            doc_type: Optional filter — quote, proforma or invoice.
            status: Optional filter — issued (unpaid), paid, cancelled or replaced (a quote
                that a newer version took the place of).
            order: Optional order UUID or number.
            limit: Maximum number of results (default 200, max 500).
        """
        _require_read(self.request)
        queryset = OrderDocument.objects.select_related("order")
        if doc_type:
            queryset = queryset.filter(doc_type=doc_type)
        if status:
            queryset = queryset.filter(status=status)
        if order:
            queryset = queryset.filter(order=_resolve_order(order))
        return [_document_payload(document) for document in queryset[:_clamp_list_limit(limit, 200, 500)]]


class SalesWriteToolset(MCPToolset):
    """Write tools for sales orders (zakázky), customers and documents."""

    def create_customer(
        self,
        name: str,
        company_id: str = "",
        vat_id: str = "",
        street: str = "",
        city: str = "",
        zip_code: str = "",
        country: str = "",
        contact_person: str = "",
        email: str = "",
        phone: str = "",
        note: str = "",
    ) -> dict:
        """Add a customer to the address book.

        Args:
            name: Company or person name.
            company_id: Company ID (IČO).
            vat_id: VAT ID (DIČ).
            street: Street and house number.
            city: City.
            zip_code: ZIP code.
            country: Country.
            contact_person: Contact person.
            email: E-mail.
            phone: Phone.
            note: Internal note.
        """
        _require_write(self.request)
        values = locals()
        customer = Customer.objects.create(**{field: values[field] for field in CUSTOMER_FIELDS})
        return _json(CustomerSerializer(customer).data)

    def update_customer(
        self,
        customer_id: str,
        name: str = "",
        company_id: str = "",
        vat_id: str = "",
        street: str = "",
        city: str = "",
        zip_code: str = "",
        country: str = "",
        contact_person: str = "",
        email: str = "",
        phone: str = "",
        note: str = "",
    ) -> dict:
        """Update a customer. Empty arguments keep the current value.

        Args:
            customer_id: UUID of the customer.
            name: New name.
            company_id: New company ID (IČO).
            vat_id: New VAT ID (DIČ).
            street: New street.
            city: New city.
            zip_code: New ZIP code.
            country: New country.
            contact_person: New contact person.
            email: New e-mail.
            phone: New phone.
            note: New internal note.
        """
        _require_write(self.request)
        values = locals()
        customer = Customer.objects.get(id=customer_id)
        for field in CUSTOMER_FIELDS:
            if values[field]:
                setattr(customer, field, values[field])
        customer.save()
        return _json(CustomerSerializer(customer).data)

    def create_sales_order(
        self,
        customer_id: str,
        title: str = "",
        seller_id: str = "",
        series_id: str = "",
        currency: str = "",
        language: str = "",
        customer_reference: str = "",
        note: str = "",
        internal_note: str = "",
        items: list[dict] | None = None,
        payment_method: str = "",
        responsible: str = "",
    ) -> dict:
        """Create a sales order (zakázka) in draft status, optionally with its items.

        Each entry in items is a dict with: catalog_item_id (price list item; fills name, unit,
        price, VAT and cost), component_id (warehouse component; fills name, price and cost) or
        name (manual item), plus description, quantity, unit, unit_price, discount_percent,
        vat_rate, unit_cost. unit_price is without VAT when the seller is a VAT payer.
        option_ids, option_prices and extras (sub-items) work as in set_sales_order_items.

        Args:
            customer_id: UUID of the customer (see list_customers / create_customer).
            title: Short title of the order.
            seller_id: UUID of the seller profile; the default seller when empty.
            series_id: UUID of the number series (see list_number_series); when empty, the
                series this seller used last, else the default one.
            currency: Currency code; the seller's default currency when empty.
            language: Document language, cs or en (default cs).
            customer_reference: The customer's own reference, e.g. PO number.
            note: Note printed on documents.
            internal_note: Internal note, never printed.
            items: Optional list of item definitions (see above).
            payment_method: Name or id of a payment method (see list_sales_payment_methods); the
                default method when empty.
            responsible: Username of the user responsible for the order; the acting user when empty.
        """
        _require_write(self.request)
        fields = {"title": title, "customer_reference": customer_reference, "note": note, "internal_note": internal_note}
        if payment_method:
            fields["payment_method"] = _run(services.find_payment_method, payment_method)
        if responsible:
            fields["responsible"] = _responsible_user(responsible)
        if currency:
            fields["currency"] = currency.strip().upper()
        if language:
            fields["language"] = language
        with transaction.atomic():
            order = _run(
                services.create_order,
                customer=Customer.objects.get(id=customer_id),
                seller=Seller.objects.get(id=seller_id) if seller_id else None,
                series=NumberSeries.objects.get(id=series_id) if series_id else None,
                user=_mcp_actor_user(self.request),
                **fields,
            )
            for index, raw in enumerate(items or []):
                try:
                    _apply_item(order, raw)
                except (ValueError, Component.DoesNotExist) as exc:
                    raise ValueError(f"items[{index}]: {exc}")
        return _order_payload(order)

    def update_sales_order(
        self,
        order: str,
        title: str = "",
        status: str = "",
        customer_id: str = "",
        seller_id: str = "",
        currency: str = "",
        language: str = "",
        customer_reference: str = "",
        note: str = "",
        internal_note: str = "",
        payment_method: str = "",
        responsible: str = "",
    ) -> dict:
        """Update the header of a sales order or move it to another status. Empty arguments keep
        the current value.

        Status is one of draft, quoted, in_progress, awaiting_payment, paid, cancelled. Issuing and
        paying documents moves the status forward automatically; set it here to correct it or to
        reopen an order (items are editable only in draft, quoted and in_progress).

        Args:
            order: Order UUID or number.
            title: New title.
            status: New status.
            customer_id: New customer UUID.
            seller_id: New seller UUID.
            currency: New currency code.
            language: New document language (cs or en).
            customer_reference: New customer reference.
            note: New note printed on documents.
            internal_note: New internal note.
            payment_method: Name or id of the new payment method (see list_sales_payment_methods).
            responsible: Username of the user who takes over the order.
        """
        _require_write(self.request)
        instance = _resolve_order(order)
        if status and status not in OrderStatus.values:
            raise ValueError(f"Invalid status '{status}'. Use one of: {', '.join(OrderStatus.values)}.")
        data = {
            "title": title, "status": status, "customer_id": customer_id, "seller_id": seller_id,
            "currency": currency, "language": language, "customer_reference": customer_reference,
            "note": note, "internal_note": internal_note,
            "payment_method_id": _run(services.find_payment_method, payment_method).id if payment_method else "",
            "responsible_id": _responsible_user(responsible).id if responsible else "",
        }
        serializer = OrderListSerializer(instance, data={k: v for k, v in data.items() if v}, partial=True)
        if not serializer.is_valid():
            raise ValueError(json.dumps(serializer.errors, default=str))
        serializer.save()
        return _order_payload(instance)

    def set_sales_order_items(self, order: str, items: list[dict], remove_item_ids: list[int] | None = None) -> dict:
        """Add or update items of a sales order, and optionally remove items.

        Each entry in items is a dict with: item_id (int, omit to create); for a new item one of
        catalog_item_id (price list item, see list_sales_catalog_items; the price list is a
        template: the line copies it and remembers the price list price only to show deviations
        in the UI; add option_ids, a list of the item's option ids, to add those options as
        sub-items; option_prices, {option id: price}, replaces their price list prices),
        component_id (warehouse component) or name (manual item);
        plus description, quantity, unit, unit_price, discount_percent, vat_rate, unit_cost and
        is_service (a service is never delivered). Values given here win over the source's
        defaults. A line cannot go below what was already delivered, nor be removed then.
        unit_price is the price of the base item without its sub-items, without VAT when the
        seller is a VAT payer; vat_rate is ignored for sellers who are not VAT payers.

        Sub-items (extras) are surcharges sold with every unit of the line, e.g. a glass dome to
        a camera. Their prices are added to the line's unit price; the document shows one line
        with one price and lists them as bullets with their prices in brackets. An item entry
        may carry extras, a list of {extra_id (omit to create), option_id (an option of the
        line's price list item), name, unit_price}, and remove_extra_ids, ids of sub-items to
        delete. In the result, full_unit_price is the base price plus the sub-items.

        Args:
            order: Order UUID or number.
            items: List of item definitions (see above).
            remove_item_ids: Integer ids of items to delete.
        """
        _require_write(self.request)
        instance = _resolve_order(order)
        _run(services.ensure_order_editable, instance)
        with transaction.atomic():
            for index, raw in enumerate(items or []):
                if not isinstance(raw, dict):
                    raise ValueError(f"items[{index}] must be an object.")
                try:
                    _apply_item(instance, raw)
                except (ValueError, Component.DoesNotExist) as exc:
                    raise ValueError(f"items[{index}]: {exc}")
            if remove_item_ids:
                for removed in instance.items.filter(pk__in=remove_item_ids):
                    _run(deliveries.release_item, removed)
                    removed.delete()
        return _order_payload(instance)

    def create_sales_catalog_item(
        self,
        name: str,
        unit_price: float = 0,
        currency: str = "",
        description: str = "",
        unit: str = "ks",
        vat_rate: float | None = None,
        unit_cost: float | None = None,
    ) -> dict:
        """Add a predefined item to the sales price list. Prices in further currencies are
        added with update_sales_catalog_item.

        Args:
            name: Item name as printed on documents.
            unit_price: Price per unit (without VAT for VAT-paying sellers).
            currency: Currency of unit_price; the base currency when empty.
            description: Optional description printed under the name.
            unit: Unit of measure, e.g. ks, hod, m.
            vat_rate: VAT rate in percent; None uses the seller's default rate.
            unit_cost: What one unit costs us, in the base currency (for the margin overview only).
        """
        _require_write(self.request)
        serializer = CatalogItemSerializer(data={
            "name": name, "description": description, "unit": unit,
            "prices": {currency.strip().upper() or services.base_currency(): str(unit_price)},
            "vat_rate": None if vat_rate is None else str(vat_rate),
            "unit_cost": None if unit_cost is None else str(unit_cost),
        })
        if not serializer.is_valid():
            raise ValueError(json.dumps(serializer.errors, default=str))
        return _json(CatalogItemSerializer(serializer.save()).data)

    def update_sales_catalog_item(
        self,
        catalog_item_id: str,
        name: str = "",
        unit_price: float | None = None,
        currency: str = "",
        description: str = "",
        unit: str = "",
        vat_rate: float | None = None,
        unit_cost: float | None = None,
        is_active: bool | None = None,
    ) -> dict:
        """Update a price list item. Empty / None arguments keep the current value. Orders that
        already use the item keep the values they were created with.

        Args:
            catalog_item_id: UUID of the price list item.
            name: New name.
            unit_price: New unit price in `currency`; prices in other currencies stay.
            currency: Currency of unit_price; the base currency when empty.
            description: New description.
            unit: New unit of measure.
            vat_rate: New VAT rate in percent.
            unit_cost: New unit cost.
            is_active: False hides the item from the price list.
        """
        _require_write(self.request)
        item = CatalogItem.objects.get(id=catalog_item_id)
        data = {"name": name, "description": description, "unit": unit}
        data = {key: value for key, value in data.items() if value}
        for key, value in (("vat_rate", vat_rate), ("unit_cost", unit_cost)):
            if value is not None:
                data[key] = str(value)
        if unit_price is not None:
            data["prices"] = {currency.strip().upper() or services.base_currency(): str(unit_price)}
        if is_active is not None:
            data["is_active"] = is_active
        serializer = CatalogItemSerializer(item, data=data, partial=True)
        if not serializer.is_valid():
            raise ValueError(json.dumps(serializer.errors, default=str))
        return _json(CatalogItemSerializer(serializer.save()).data)

    def add_sales_order_expense(
        self,
        order: str,
        description: str,
        amount: float,
        expense_date: str = "",
        supplier: str = "",
        note: str = "",
    ) -> dict:
        """Record an expense (cost) that arose on a sales order; it lowers the order margin.

        Args:
            order: Order UUID or number.
            description: What the expense was.
            amount: Amount without VAT, in the order currency.
            expense_date: Date in ISO format YYYY-MM-DD (default today).
            supplier: Who was paid.
            note: Optional note.
        """
        _require_write(self.request)
        instance = _resolve_order(order)
        serializer = OrderExpenseSerializer(data={
            "description": description,
            "amount": str(amount),
            "date": (_parse_date(expense_date, "expense_date") or date.today()).isoformat(),
            "supplier": supplier,
            "note": note,
        })
        if not serializer.is_valid():
            raise ValueError(json.dumps(serializer.errors, default=str))
        serializer.save(order=instance, created_by=_mcp_actor_user(self.request))
        return _order_payload(instance)

    def delete_sales_order_expense(self, order: str, expense_id: int) -> dict:
        """Delete an expense from a sales order.

        Args:
            order: Order UUID or number.
            expense_id: Integer id of the expense.
        """
        _require_write(self.request)
        instance = _resolve_order(order)
        deleted, _details = OrderExpense.objects.filter(order=instance, pk=expense_id).delete()
        if not deleted:
            raise ValueError(f"Expense {expense_id} does not belong to this order.")
        return _order_payload(instance)

    def issue_sales_document(
        self,
        order: str,
        doc_type: str,
        number: str = "",
        issue_date: str = "",
        due_date: str = "",
        taxable_date: str = "",
        valid_until: str = "",
        payment_method: str = "",
        bank_account_id: str = "",
    ) -> dict:
        """Issue a document from a sales order: a frozen snapshot of the order with its own number.

        doc_type is quote (nabídka), proforma (zálohová faktura) or invoice (faktura; a tax document
        when the seller is a VAT payer). An invoice deducts the order's paid proformas. Issuing moves
        the order forward: quote -> quoted, proforma -> in_progress, invoice -> awaiting_payment.
        An order keeps one quote number: a further quote is a new version of the first one
        (N20260001-2, -3, ...) and the earlier version becomes replaced.

        Args:
            order: Order UUID or number.
            doc_type: quote, proforma or invoice.
            number: Document number; the next one of the order's number series when empty.
            issue_date: ISO date YYYY-MM-DD (default today).
            due_date: ISO date for proforma/invoice (default issue date + the seller's due days).
            taxable_date: ISO date of taxable supply for an invoice (default issue date).
            valid_until: ISO date a quote is valid until (default issue date + 30 days).
            payment_method: Name or id of a payment method (see list_sales_payment_methods); the
                order's own method when empty.
            bank_account_id: UUID of one of the seller's bank accounts (see list_sellers). When
                empty: the seller's account for the order's currency, else the default account.
                The amount is never converted to the account's currency.
        """
        _require_write(self.request)
        instance = _resolve_order(order)
        if doc_type not in DocumentType.values:
            raise ValueError(f"Invalid doc_type '{doc_type}'. Use one of: {', '.join(DocumentType.values)}.")
        document = _run(
            services.issue_document,
            instance,
            doc_type,
            user=_mcp_actor_user(self.request),
            number=number,
            issue_date=_parse_date(issue_date, "issue_date"),
            due_date=_parse_date(due_date, "due_date"),
            taxable_date=_parse_date(taxable_date, "taxable_date"),
            valid_until=_parse_date(valid_until, "valid_until"),
            payment_method=_run(services.find_payment_method, payment_method) if payment_method else None,
            bank_account_id=bank_account_id or None,
        )
        return _document_payload(document)

    def mark_sales_document_paid(
        self, document_id: str, paid_at: str = "", amount: str = "", note: str = "", metadata: dict | None = None
    ) -> dict:
        """Record a payment received for a proforma invoice or an invoice. Without an amount the
        whole rest is paid; with a smaller one the document stays issued, partly paid (see its
        paid_amount, remaining_amount and payments); a larger one is an overpayment and a negative
        one a refund. Paying the last open invoice in full moves the order to paid. For money
        without a document use record_sales_order_payment.

        Args:
            document_id: UUID of the document.
            paid_at: Payment date in ISO format YYYY-MM-DD (default today).
            amount: Amount received, for a payment in part; everything that is left when empty.
            note: Optional note to the payment.
            metadata: Optional data of other systems kept with the payment, e.g. the bank
                transaction it was paired with: {"bank_transaction_id": "...", "account": "..."}.
        """
        _require_write(self.request)
        document = OrderDocument.objects.select_related("order").get(id=document_id)
        paid = _run(
            services.pay_document,
            document,
            _parse_date(paid_at, "paid_at"),
            amount or None,
            note=note,
            metadata=metadata,
            user=_mcp_actor_user(self.request),
        )
        return _document_payload(paid)

    def record_sales_order_payment(
        self,
        order: str,
        amount: str,
        paid_at: str = "",
        document_id: str = "",
        note: str = "",
        metadata: dict | None = None,
    ) -> dict:
        """Record money received for an order, or given back. A negative amount is a refund. With
        document_id the payment goes to that proforma invoice or invoice (more than is left is an
        overpayment and the document is paid); without one it belongs to the order only, e.g. money
        that came without a document, until it is paired with one (update_sales_payment). The
        order's payment summary counts every payment: paid_amount, unpaid_amount, overpaid_amount.

        Args:
            order: Order UUID or number.
            amount: The amount, e.g. "1500" or "-200" for a refund.
            paid_at: Payment date in ISO format YYYY-MM-DD (default today).
            document_id: Optional UUID of the proforma invoice or invoice it pays.
            note: Optional note.
            metadata: Optional data of other systems, e.g. {"bank_transaction_id": "..."}.
        """
        _require_write(self.request)
        instance = _resolve_order(order)
        _run(
            services.record_payment,
            instance,
            amount,
            _parse_date(paid_at, "paid_at"),
            document=document_id or None,
            note=note,
            metadata=metadata,
            user=_mcp_actor_user(self.request),
        )
        return _order_payload(instance)

    def update_sales_payment(
        self,
        order: str,
        payment_id: int,
        note: str | None = None,
        metadata: dict | None = None,
        document_id: str | None = None,
        amount: str = "",
        paid_at: str = "",
    ) -> dict:
        """Change a payment of an order: its note, its metadata (e.g. to pair it with a bank
        transaction; merged into what it has, a key set to null is removed), its amount, date or
        the document it pays. A payment whose proforma an invoice deducted (locked_by) keeps its
        amount, date and document; only its note and metadata change.

        Args:
            order: Order UUID or number.
            payment_id: Integer id of the payment (see the order's payments).
            note: New note; omit to keep it.
            metadata: Keys to set, e.g. {"bank_transaction_id": "..."}; null removes a key.
            document_id: UUID of the proforma invoice or invoice it pays; "" for none; omit to keep it.
            amount: New amount (negative for a refund); omit to keep it.
            paid_at: New date YYYY-MM-DD; omit to keep it.
        """
        _require_write(self.request)
        instance = _resolve_order(order)
        changes = {
            "note": note,
            "metadata": metadata,
            "amount": amount or None,
            "paid_at": _parse_date(paid_at, "paid_at") if paid_at else None,
        }
        if document_id is not None:
            changes["document"] = document_id or None
        _run(services.update_payment, instance, payment_id, **changes)
        return _order_payload(instance)

    # -- deliveries -------------------------------------------------------
    def create_sales_delivery(
        self,
        order: str,
        items: list[dict] | None = None,
        carrier: str = "",
        recipient: str = "",
        contact_person: str = "",
        phone: str = "",
        street: str = "",
        city: str = "",
        zip_code: str = "",
        country: str = "",
        note: str = "",
        internal_note: str = "",
        dispatch: bool = False,
        dispatch_date: str = "",
    ) -> dict:
        """Create a delivery (delivery note) of an order. An order can be delivered in several
        deliveries (partial delivery). Without items it takes everything left to deliver; items is
        a list of {item_id, quantity, note} (note e.g. serial numbers). Services are never
        delivered. The address is the customer's unless given. The delivery is a draft (no number,
        not counted) until dispatched; pass dispatch=True to dispatch it at once. Add tracking
        numbers with set_sales_delivery_parcels, also after dispatch.

        Args:
            order: Order UUID or number.
            items: Optional lines [{item_id, quantity, note}]; everything left when omitted.
            carrier: Carrier name or id (see list_sales_carriers); the default carrier when empty.
            recipient, contact_person, phone, street, city, zip_code, country: Delivery address
                fields; each empty one is taken from the customer.
            note: Note printed on the delivery note.
            internal_note: Note not printed.
            dispatch: Dispatch right away (number, frozen delivery note, counted as delivered).
            dispatch_date: Dispatch date YYYY-MM-DD (default today).
        """
        _require_write(self.request)
        instance = _resolve_order(order)
        address = {
            "recipient": recipient, "contact_person": contact_person, "phone": phone, "street": street,
            "city": city, "zip_code": zip_code, "country": country,
        }
        fields = {key: value for key, value in address.items() if value}
        if note:
            fields["note"] = note
        if internal_note:
            fields["internal_note"] = internal_note
        if carrier:
            fields["carrier"] = _resolve_carrier(carrier)
        with transaction.atomic():
            delivery = _run(
                deliveries.create_delivery,
                instance,
                items=_delivery_items(items),
                user=_mcp_actor_user(self.request),
                **fields,
            )
            if dispatch:
                _run(
                    deliveries.dispatch_delivery,
                    delivery,
                    dispatch_date=_parse_date(dispatch_date, "dispatch_date"),
                    user=_mcp_actor_user(self.request),
                )
        return _delivery_payload(delivery)

    def update_sales_delivery(
        self,
        delivery_id: str,
        items: list[dict] | None = None,
        carrier: str | None = None,
        recipient: str | None = None,
        contact_person: str | None = None,
        phone: str | None = None,
        street: str | None = None,
        city: str | None = None,
        zip_code: str | None = None,
        country: str | None = None,
        note: str | None = None,
        internal_note: str | None = None,
    ) -> dict:
        """Change a delivery. Lines (items, replacing all: [{item_id, quantity, note}]), address and
        printed note only while it is a draft; carrier and internal_note also after dispatch.
        Omitted arguments stay as they are.

        Args:
            delivery_id: UUID of the delivery.
            items: New lines of a draft; omit to keep them.
            carrier: Carrier name or id; "" for none.
        """
        _require_write(self.request)
        delivery = _resolve_delivery(delivery_id)
        candidates = {
            "recipient": recipient, "contact_person": contact_person, "phone": phone, "street": street,
            "city": city, "zip_code": zip_code, "country": country, "note": note, "internal_note": internal_note,
        }
        fields = {key: value for key, value in candidates.items() if value is not None}
        if carrier is not None:
            fields["carrier"] = _resolve_carrier(carrier) if carrier else None
        _run(deliveries.update_delivery, delivery, items=_delivery_items(items), **fields)
        return _delivery_payload(delivery)

    def dispatch_sales_delivery(self, delivery_id: str, dispatch_date: str = "", number: str = "") -> dict:
        """Dispatch a draft delivery: it gets its number from the order's series, its delivery
        note is frozen and its units count as delivered. Refused when a line has more than is
        left to deliver.

        Args:
            delivery_id: UUID of the delivery.
            dispatch_date: YYYY-MM-DD, default today.
            number: Optional own number; the next number of the series when empty.
        """
        _require_write(self.request)
        delivery = _resolve_delivery(delivery_id)
        _run(
            deliveries.dispatch_delivery,
            delivery,
            dispatch_date=_parse_date(dispatch_date, "dispatch_date"),
            number=number,
            user=_mcp_actor_user(self.request),
        )
        return _delivery_payload(delivery)

    def mark_sales_delivery_delivered(self, delivery_id: str, delivered_at: str = "") -> dict:
        """Record that the customer received a dispatched delivery.

        Args:
            delivery_id: UUID of the delivery.
            delivered_at: YYYY-MM-DD, default today.
        """
        _require_write(self.request)
        delivery = _resolve_delivery(delivery_id)
        _run(deliveries.mark_delivered, delivery, _parse_date(delivered_at, "delivered_at"))
        return _delivery_payload(delivery)

    def cancel_sales_delivery(self, delivery_id: str) -> dict:
        """Cancel a delivery: a draft is deleted; a dispatched one keeps its number and its units
        no longer count as delivered.

        Args:
            delivery_id: UUID of the delivery.
        """
        _require_write(self.request)
        delivery = _resolve_delivery(delivery_id)
        if delivery.status == DeliveryStatus.DRAFT:
            order = delivery.order
            _run(deliveries.delete_delivery, delivery)
            return {"deleted": True, "order": order.number}
        _run(deliveries.cancel_delivery, delivery)
        return _delivery_payload(delivery)

    def set_sales_delivery_parcels(
        self, delivery_id: str, parcels: list[dict] | None = None, remove_parcel_ids: list[int] | None = None
    ) -> dict:
        """Add or change the parcels of a delivery with their tracking numbers, and remove some.
        Works also after dispatch. Each parcel: {parcel_id (omit to add), tracking_number,
        tracking_url (optional; otherwise the carrier's link with the number filled in),
        weight_kg, note}.

        Args:
            delivery_id: UUID of the delivery.
            parcels: Parcels to add or change.
            remove_parcel_ids: Ids of parcels to remove.
        """
        _require_write(self.request)
        delivery = _resolve_delivery(delivery_id)
        _run(deliveries.set_parcels, delivery, parcels or [], remove_parcel_ids or [])
        return _delivery_payload(delivery)

    def remove_sales_payment(self, order: str, payment_id: int) -> dict:
        """Take back a payment recorded by mistake. Its document is no longer paid if it is not covered.

        Args:
            order: Order UUID or number.
            payment_id: Integer id of the payment (see the order's payments).
        """
        _require_write(self.request)
        instance = _resolve_order(order)
        _run(services.remove_payment, instance, payment_id)
        return _order_payload(instance)

    def refresh_sales_document(self, document_id: str) -> dict:
        """Update an issued quote or proforma invoice from its order after the items changed. It
        keeps its number and dates. A proforma paid in part keeps its payments and becomes paid
        when they now cover it; an update below what was already received is refused. An
        invoice cannot be updated: cancel it and issue a new one.

        Args:
            document_id: UUID of the document.
        """
        _require_write(self.request)
        document = OrderDocument.objects.select_related("order").get(id=document_id)
        return _document_payload(_run(services.refresh_document, document, user=_mcp_actor_user(self.request)))

    def cancel_sales_document(self, document_id: str) -> dict:
        """Cancel an issued document. It keeps its number and stays in the records as cancelled.
        Payments already received on it stay recorded on the order and still count toward its
        balance; move them to another document with update_sales_payment. The result's warning
        says so when the document had some.

        Args:
            document_id: UUID of the document.
        """
        _require_write(self.request)
        document = OrderDocument.objects.select_related("order").get(id=document_id)
        payload = _document_payload(_run(services.cancel_document, document))
        if Decimal(payload.get("paid_amount") or 0) > 0:
            payload["warning"] = (
                f"{payload['paid_amount']} {payload['currency']} was received on this document. The payment "
                "stays on the order and counts toward its balance; move it to another document with update_sales_payment."
            )
        return payload
