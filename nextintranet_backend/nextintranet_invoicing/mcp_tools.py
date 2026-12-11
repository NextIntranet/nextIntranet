"""MCP tools for sales orders ("zakázky"): customers, orders, items, stock material, expenses,
documents and the sales overview. See documentation/content/guide/sales/mcp.md."""
import json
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

from . import services, stock
from .analytics import sales_overview
from .models import (
    CatalogItem,
    CatalogItemComponent,
    Customer,
    DocumentType,
    NumberSeries,
    Order,
    OrderDocument,
    OrderExpense,
    OrderItem,
    OrderMaterial,
    OrderStatus,
    PaymentMethod,
    Seller,
)
from .permissions import SALES_DISABLED_MESSAGE, sales_enabled, sales_users
from .serializers import (
    CatalogItemComponentSerializer,
    CatalogItemSerializer,
    CustomerSerializer,
    NumberSeriesSerializer,
    OrderDetailSerializer,
    OrderDocumentSerializer,
    OrderExpenseSerializer,
    OrderItemSerializer,
    OrderListSerializer,
    OrderMaterialSerializer,
    PaymentMethodSerializer,
    SellerSerializer,
)

CUSTOMER_FIELDS = (
    "name", "contact_person", "street", "city", "zip_code", "country", "company_id", "vat_id",
    "email", "phone", "note",
)
ITEM_FIELDS = ("name", "description", "quantity", "unit", "unit_price", "discount_percent", "vat_rate", "unit_cost")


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
        "seller", "customer", "series", "created_by", "responsible", "payment_method",
        "stock_warehouse", "stock_reserved_by", "stock_issued_by",
    ).prefetch_related(
        "items__component", "items__materials", "materials__component", "materials__order_item",
        "expenses", "documents__payments", "seller__bank_accounts",
    )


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
        serializer.save()
        return item

    fields = _run(
        services.new_item_fields,
        order,
        dict(serializer.validated_data),
        catalog_item,
        raw.get("option_ids") or (),
        raw.get("option_prices"),
    )
    if not fields.get("name"):
        raise ValueError("A new item needs a name, a catalog_item_id or a component_id.")
    created = OrderItem.objects.create(order=order, **fields)
    # The stock material it stands for: the component itself, or what the price list item is made of.
    _run(stock.add_item_materials, order, created, catalog_item, raw.get("option_ids") or ())
    return created


def _apply_material(order: Order, raw: dict) -> OrderMaterial:
    """Create or update one stock material line from an MCP dict."""
    if raw.get("material_id") is not None:
        material = order.materials.filter(pk=raw["material_id"]).first()
        if material is None:
            raise ValueError(f"material_id {raw['material_id']} does not belong to this order.")
        data = {key: raw[key] for key in ("quantity", "unit_cost", "note") if key in raw and raw[key] is not None}
        if raw.get("component_id"):
            data["component_id"] = raw["component_id"]
        serializer = OrderMaterialSerializer(material, data=data, partial=True)
        if not serializer.is_valid():
            raise ValueError(json.dumps(serializer.errors, default=str))
        serializer.save()
        return material
    if not raw.get("component_id"):
        raise ValueError("A new material line needs a component_id.")
    component = Component.objects.filter(id=raw["component_id"]).first()
    if component is None:
        raise ValueError(f"Component {raw['component_id']} not found.")
    order_item = None
    if raw.get("order_item_id") is not None:
        order_item = order.items.filter(pk=raw["order_item_id"]).first()
        if order_item is None:
            raise ValueError(f"order_item_id {raw['order_item_id']} does not belong to this order.")
    return _run(
        stock.add_material,
        order,
        component,
        raw.get("quantity", 1),
        order_item=order_item,
        unit_cost=raw.get("unit_cost"),
        note=raw.get("note") or "",
    )


class SalesReadToolset(MCPToolset):
    """Read-only tools for sales orders (zakázky), customers and issued documents."""

    def list_sellers(self) -> list[dict]:
        """List seller profiles (our issuing companies/persons). Each says whether it is a VAT payer,
        which decides if documents show VAT, and lists its bank_accounts (one may be kept per
        currency; a document uses the one for its currency, else the default)."""
        _require_read(self.request)
        return _json(SellerSerializer(Seller.objects.prefetch_related("bank_accounts"), many=True).data)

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
        """List the sales price list: predefined items (services, fees, products and kits) with
        their unit, VAT rate, unit cost, unit prices and options (optional extras with their
        own prices, chosen when the item is added to an order). `components` lists the
        warehouse components an item is made of (per unit); an option's own `components` are
        used only when it is ticked.

        `prices` holds the price entered per currency, e.g. {"CZK": "1500", "EUR": "60"}. Pass
        `currency` to also get `price`: what an order in that currency would use, with
        `converted` true when it was computed by the exchange rate instead of entered.

        Args:
            query: Optional text search across name and description.
            currency: Optional currency code of the order being prepared, e.g. EUR.
            limit: Maximum number of results (default 200, max 500).
        """
        _require_read(self.request)
        queryset = CatalogItem.objects.filter(is_active=True).prefetch_related(
            "options__components__component", "components__component"
        )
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
        """Get a sales order with its seller, customer, items, stock material, expenses, issued
        documents, totals and payment state.

        `materials` lists the warehouse components the order uses up: quantity is per unit of
        order_item_id for a line that came with an item, else the total (total_quantity is
        always the total); `available` gives on_hand / free in the order's warehouse without
        this order's own hold. `stock` says where the material is taken from (warehouse_id,
        warehouses to choose from), its state (none, reserved or issued) and `shortages`: per
        component needed, free besides this order, incoming, missing, requested (open purchase
        request), ordered (on a running purchase) and to_request. `totals` has
        total_net, total_vat, total, stock_cost (all material), item_cost (typed unit costs
        of items without material), total_cost (the two together), expenses and margin.

        Args:
            order: Order UUID or order number (e.g. 2026-001).
        """
        _require_read(self.request)
        return _order_payload(_resolve_order(order))

    def check_sales_order_stock(
        self,
        order: str,
        catalog_item_id: str = "",
        option_ids: list[int] | None = None,
        component_id: str = "",
        quantity: float = 1,
    ) -> dict:
        """Before adding a line: what it would take from stock and whether the warehouse has it.

        Free stock is counted in the order's warehouse (else the acting user's home warehouse,
        else everywhere), besides other holds and besides what the order already needs of the
        same component. Returns warehouse_id, warehouse_name, `enough` and `lines`
        (component_id, component_name, per_unit, needed, on_hand, free, incoming, enough).

        Args:
            order: Order UUID or number.
            catalog_item_id: Price list item; its components plus those of the ticked options.
            option_ids: Ticked options of the price list item.
            component_id: Warehouse component, when not a price list item.
            quantity: Quantity of the line.
        """
        _require_read(self.request)
        instance = _resolve_order(order)
        catalog_item = component = None
        if catalog_item_id:
            catalog_item = CatalogItem.objects.get(id=catalog_item_id)
        elif component_id:
            component = Component.objects.get(id=component_id)
        else:
            raise ValueError("Give a catalog_item_id or a component_id.")
        parts = stock.item_parts(catalog_item, option_ids or (), component)
        return _json(_run(stock.check_parts, instance, parts, quantity, _mcp_actor_user(self.request)))

    def get_sales_overview(self, months: int = 12, responsible: str = "", seller_id: str = "", customer_id: str = "") -> dict:
        """The sales overview behind the charts on the Orders page, in the base currency.

        Orders count in the month of their first invoice that is not cancelled; orders without
        one are the pipeline (draft / quoted / in_progress, by count and net value). Returns
        `totals` (revenue without VAT, stock_cost, item_cost, expenses, margin, margin_percent),
        `monthly` rows with the same figures, `margin_buckets` (how many orders fall into
        each margin share band: loss, 0–10 %, …, 50 % +), `top_customers` by revenue,
        `products` (the ten best selling items by name: orders, quantity, revenue, cost,
        margin and margin_percent before order expenses; `products_count` says how many there
        are), `pipeline` and `orders` (each invoiced order with revenue, margin and margin_percent,
        largest first). Amounts of other currencies are converted with today's rates;
        `unconverted_currencies` lists any without a rate.

        Args:
            months: How many months back, the current one included (default 12, max 60).
            responsible: Username of a responsible user to limit the overview to.
            seller_id: Optional seller UUID.
            customer_id: Optional customer UUID.
        """
        _require_read(self.request)
        queryset = Order.objects.all()
        if responsible:
            queryset = queryset.filter(responsible=_responsible_user(responsible))
        if seller_id:
            queryset = queryset.filter(seller_id=seller_id)
        if customer_id:
            queryset = queryset.filter(customer_id=customer_id)
        return _json(sales_overview(queryset, months))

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
        stock_warehouse_id: str = "",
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
            stock_warehouse_id: UUID of the warehouse the stock material is reserved in and
                issued from (see `stock.warehouses` in get_sales_order).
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
            "stock_warehouse_id": stock_warehouse_id,
        }
        serializer = OrderListSerializer(instance, data={k: v for k, v in data.items() if v}, partial=True)
        if not serializer.is_valid():
            raise ValueError(json.dumps(serializer.errors, default=str))
        serializer.save()
        return _order_payload(instance)

    def set_sales_order_items(self, order: str, items: list[dict], remove_item_ids: list[int] | None = None) -> dict:
        """Add or update items of a sales order, and optionally remove items.

        Each entry in items is a dict with: item_id (int, omit to create); for a new item one of
        catalog_item_id (price list item, see list_sales_catalog_items; add option_ids, a list of
        the item's option ids, to include optional extras: their prices are added and they are
        listed with them in the description; option_prices, {option id: price}, replaces price
        list prices), component_id (warehouse component) or name (manual item);
        plus description, quantity, unit, unit_price, discount_percent, vat_rate, unit_cost.
        Values given here win over the source's defaults.
        unit_price is without VAT when the seller is a VAT payer; vat_rate is ignored for sellers
        who are not VAT payers.

        A new item also brings its stock material (see set_sales_order_materials): a warehouse
        item its own component, a price list item the components it is made of plus those of
        the ticked options. Removing an item removes its material.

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
                instance.items.filter(pk__in=remove_item_ids).delete()
        return _order_payload(instance)

    def set_sales_order_materials(
        self, order: str, materials: list[dict], remove_material_ids: list[int] | None = None
    ) -> dict:
        """Add or update the stock material of a sales order (the warehouse components it uses
        up), and optionally remove lines. Material is a cost of the order and is what gets
        reserved and issued from stock; it is not printed on documents.

        Each entry is a dict with: material_id (int, omit to create); for a new line
        component_id (warehouse component UUID, see search_components) and optionally
        order_item_id (the order item it belongs to: quantity then counts per unit of that
        item); plus quantity, unit_cost (per unit, in the order currency; defaults to the last
        purchase price, else the internal price, converted) and note.
        Material cannot be changed once it is issued from stock.

        Args:
            order: Order UUID or number.
            materials: List of material definitions (see above).
            remove_material_ids: Integer ids of material lines to delete.
        """
        _require_write(self.request)
        instance = _resolve_order(order)
        _run(stock.ensure_material_editable, instance)
        with transaction.atomic():
            for index, raw in enumerate(materials or []):
                if not isinstance(raw, dict):
                    raise ValueError(f"materials[{index}] must be an object.")
                try:
                    _apply_material(instance, raw)
                except ValueError as exc:
                    raise ValueError(f"materials[{index}]: {exc}")
            if remove_material_ids:
                instance.materials.filter(pk__in=remove_material_ids).delete()
        return _order_payload(instance)

    def reserve_sales_order_stock(self, order: str, warehouse_id: str = "") -> dict:
        """Reserve the order's stock material: the order holds it in its warehouse, so other
        orders, BOMs and reservations see it as taken. The hold follows the material list as
        it changes and ends when the material is issued or the order is cancelled.

        Args:
            order: Order UUID or number.
            warehouse_id: Warehouse to hold the material in; the order's warehouse, else the
                acting user's home warehouse (or the only one) when empty.
        """
        _require_write(self.request)
        instance = _resolve_order(order)
        _run(stock.reserve_stock, instance, _mcp_actor_user(self.request), warehouse_id or None)
        return _order_payload(instance)

    def release_sales_order_stock(self, order: str) -> dict:
        """Drop the reservation of the order's stock material without issuing anything.

        Args:
            order: Order UUID or number.
        """
        _require_write(self.request)
        instance = _resolve_order(order)
        _run(stock.release_stock, instance, _mcp_actor_user(self.request))
        return _order_payload(instance)

    def issue_sales_order_stock(self, order: str, warehouse_id: str = "") -> dict:
        """Issue the order's stock material: book every line out of the warehouse (a `sell`
        stock operation per packet, oldest packets first) when the order is completed. Either
        everything is issued or nothing: when a line lacks stock the error says what is
        missing. Each line's unit_cost becomes what the stock was actually worth. Issuing ends
        the reservation.

        Args:
            order: Order UUID or number.
            warehouse_id: Warehouse to take the material from; the order's own when empty.
        """
        _require_write(self.request)
        instance = _resolve_order(order)
        _run(stock.issue_stock, instance, _mcp_actor_user(self.request), warehouse_id or None)
        return _order_payload(instance)

    def return_sales_order_stock(self, order: str) -> dict:
        """Undo issuing: put the order's material back into the packets it was taken from
        (the issue operations are set to zero and stay in the history). A reserved order
        holds the material again.

        Args:
            order: Order UUID or number.
        """
        _require_write(self.request)
        instance = _resolve_order(order)
        _run(stock.return_stock, instance, _mcp_actor_user(self.request))
        return _order_payload(instance)

    def request_missing_sales_order_material(self, order: str) -> dict:
        """Create purchase requests for the stock material the order's warehouse is short of.

        One open request per component (asking again updates it, with the order's warehouse
        as the target); the quantity is what is missing minus what is already ordered on a
        running purchase. See `stock.shortages` in the result.

        Args:
            order: Order UUID or number.
        """
        _require_write(self.request)
        instance = _resolve_order(order)
        _run(stock.request_missing_material, instance, _mcp_actor_user(self.request))
        return _order_payload(instance)

    def set_sales_catalog_item_components(
        self, catalog_item_id: str, components: list[dict], remove_component_ids: list[int] | None = None
    ) -> dict:
        """Say which warehouse components a price list item is made of, e.g. a camera kit is a
        camera and a flash disk. Adding the item to an order lists them as the order's stock
        material, per unit of the item. A component given with option_id belongs to that
        option and is used only when the option is ticked.

        Each entry is a dict with: component_link_id (int, omit to create), component_id
        (warehouse component UUID), quantity (per unit of the item, default 1) and option_id
        (int, optional).

        Args:
            catalog_item_id: UUID of the price list item.
            components: List of component definitions (see above).
            remove_component_ids: Integer ids of component links to delete.
        """
        _require_write(self.request)
        item = CatalogItem.objects.get(id=catalog_item_id)
        with transaction.atomic():
            for index, raw in enumerate(components or []):
                if not isinstance(raw, dict):
                    raise ValueError(f"components[{index}] must be an object.")
                link = None
                if raw.get("component_link_id") is not None:
                    link = item.components.filter(pk=raw["component_link_id"]).first()
                    if link is None:
                        raise ValueError(f"components[{index}]: component_link_id does not belong to this item.")
                data = {key: raw[key] for key in ("component_id", "quantity") if raw.get(key) is not None}
                serializer = CatalogItemComponentSerializer(link, data=data, partial=link is not None)
                if not serializer.is_valid():
                    raise ValueError(f"components[{index}]: " + json.dumps(serializer.errors, default=str))
                extra = {}
                if "option_id" in raw:
                    option = None
                    if raw["option_id"] not in (None, ""):
                        option = item.options.filter(pk=raw["option_id"]).first()
                        if option is None:
                            raise ValueError(f"components[{index}]: option {raw['option_id']} is not an option of this item.")
                    extra["option"] = option
                if link is None:
                    last = item.components.order_by("-position").first()
                    extra["position"] = (last.position + 1) if last else 1
                serializer.save(item=item, **extra)
            if remove_component_ids:
                CatalogItemComponent.objects.filter(item=item, pk__in=remove_component_ids).delete()
        item = CatalogItem.objects.prefetch_related("options__components__component", "components__component").get(pk=item.pk)
        return _json(CatalogItemSerializer(item).data)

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
        issue_stock: bool = False,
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
            issue_stock: With an invoice, also issue the order's stock material from the
                warehouse (see issue_sales_order_stock), all in one step: when stock is short,
                nothing is issued and no invoice is created.
        """
        _require_write(self.request)
        instance = _resolve_order(order)
        if doc_type not in DocumentType.values:
            raise ValueError(f"Invalid doc_type '{doc_type}'. Use one of: {', '.join(DocumentType.values)}.")
        with transaction.atomic():
            document = self._issue(instance, doc_type, number, issue_date, due_date, taxable_date, valid_until,
                                   payment_method, bank_account_id)
            if issue_stock and doc_type == DocumentType.INVOICE:
                instance.refresh_from_db()
                if not instance.stock_issued_at and instance.materials.exists():
                    _run(stock.issue_stock, instance, _mcp_actor_user(self.request))
        return _document_payload(document)

    def _issue(self, instance, doc_type, number, issue_date, due_date, taxable_date, valid_until,
               payment_method, bank_account_id):
        return _run(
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

    def mark_sales_document_paid(self, document_id: str, paid_at: str = "", amount: str = "", note: str = "") -> dict:
        """Record a payment received for a proforma invoice or an invoice. Without an amount the
        whole rest is paid; with a smaller one the document stays issued, partly paid (see its
        paid_amount, remaining_amount and payments). Paying the last open invoice in full moves
        the order to paid.

        Args:
            document_id: UUID of the document.
            paid_at: Payment date in ISO format YYYY-MM-DD (default today).
            amount: Amount received, for a payment in part; everything that is left when empty.
            note: Optional note to the payment.
        """
        _require_write(self.request)
        document = OrderDocument.objects.select_related("order").get(id=document_id)
        paid = _run(
            services.pay_document,
            document,
            _parse_date(paid_at, "paid_at"),
            amount or None,
            note=note,
            user=_mcp_actor_user(self.request),
        )
        return _document_payload(paid)

    def cancel_sales_document(self, document_id: str) -> dict:
        """Cancel an issued document. It keeps its number and stays in the records as cancelled.

        Args:
            document_id: UUID of the document.
        """
        _require_write(self.request)
        document = OrderDocument.objects.select_related("order").get(id=document_id)
        return _document_payload(_run(services.cancel_document, document))
