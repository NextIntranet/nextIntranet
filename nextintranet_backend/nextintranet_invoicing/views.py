import datetime
import io

import requests
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.db.models import Count, ProtectedError, Q
from django.http import FileResponse
from django.shortcuts import get_object_or_404
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from nextintranet_backend.permissions import AreaAccessPermission

from . import deliveries, services
from .permissions import SALES_AREA, SalesModuleEnabled, has_sales_level, sales_enabled, sales_users
from .models import (
    Carrier,
    Delivery,
    CatalogItem,
    CatalogItemOption,
    Customer,
    DocumentType,
    NumberSeries,
    Order,
    OrderDocument,
    OrderExpense,
    OrderItem,
    OrderItemExtra,
    PaymentMethod,
    SalesSettings,
    Seller,
)
from .pdf import delivery_filename, document_filename, render_delivery_note, render_document
from .serializers import (
    CarrierSerializer,
    CatalogItemOptionSerializer,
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

ARES_URL = "https://ares.gov.cz/ekonomicke-subjekty-v-be/rest/ekonomicke-subjekty/{company_id}"


def _domain(call, *args, **kwargs):
    """Run a service call, reporting its domain errors as a 400 instead of a 500."""
    try:
        return call(*args, **kwargs)
    except DjangoValidationError as exc:
        raise ValidationError({"detail": "; ".join(exc.messages)})


def _payment_date(raw):
    try:
        return datetime.date.fromisoformat(raw) if raw else None
    except (TypeError, ValueError):
        raise ValidationError({"detail": "Use the YYYY-MM-DD format for the payment date."})


def _payment_amount(raw):
    """A payment amount as a decimal, or None when not given; negative is a refund."""
    if raw in (None, ""):
        return None
    try:
        return serializers.DecimalField(max_digits=14, decimal_places=2).to_internal_value(raw)
    except serializers.ValidationError:
        raise ValidationError({"detail": "The amount is not a number with at most two decimals."})


def _delivery_fields(data) -> dict:
    """The delivery fields a request sent; `carrier_id` becomes `carrier`."""
    fields = {key: data[key] for key in (*deliveries.DRAFT_FIELDS, "internal_note") if key in data}
    if "carrier_id" in data:
        fields["carrier"] = data["carrier_id"]
    return fields


def _save_changes(serializer, extra_fields=()):
    """Write only the fields this request sent.

    The UI saves every field on its own as the user tabs through a row, so two requests
    for one row often overlap; a full-row save would put the other request's field back.
    """
    instance = serializer.instance
    for field, value in serializer.validated_data.items():
        setattr(instance, field, value)
    instance.save(update_fields=[*serializer.validated_data.keys(), *extra_fields])


def _pdf_response(content: bytes, filename: str) -> FileResponse:
    return FileResponse(io.BytesIO(content), as_attachment=True, filename=filename, content_type="application/pdf")


class SalesSettingsView(APIView):
    """Module-wide sales settings. Everyone signed in may read them (the menu depends on
    them); changing them takes admin access to the sales area."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response({"enabled": sales_enabled(), "can_manage": has_sales_level(request.user, "admin")})

    def patch(self, request):
        if not has_sales_level(request.user, "admin"):
            return Response(
                {"detail": "Only a sales administrator can change the sales settings."},
                status=status.HTTP_403_FORBIDDEN,
            )
        settings = SalesSettings.get_solo()
        if "enabled" in request.data:
            settings.enabled = bool(request.data["enabled"])
            settings.save(update_fields=["enabled"])
        return self.get(request)


class SalesViewMixin:
    permission_classes = [IsAuthenticated, SalesModuleEnabled, AreaAccessPermission]
    required_permission_area = SALES_AREA

    def destroy(self, request, *args, **kwargs):
        try:
            return super().destroy(request, *args, **kwargs)
        except ProtectedError:
            return Response(
                {"detail": "It is used by existing orders or documents and cannot be deleted."},
                status=status.HTTP_409_CONFLICT,
            )


class SellerViewSet(SalesViewMixin, viewsets.ModelViewSet):
    queryset = Seller.objects.prefetch_related("bank_accounts")
    serializer_class = SellerSerializer
    pagination_class = None


class NumberSeriesViewSet(SalesViewMixin, viewsets.ModelViewSet):
    queryset = NumberSeries.objects.all()
    serializer_class = NumberSeriesSerializer
    pagination_class = None


class PaymentMethodViewSet(SalesViewMixin, viewsets.ModelViewSet):
    """The forms of payment orders can choose from (Settings → Sales)."""

    queryset = PaymentMethod.objects.all()
    serializer_class = PaymentMethodSerializer
    pagination_class = None

    def perform_create(self, serializer):
        last = PaymentMethod.objects.order_by("-position").first()
        serializer.save(position=(last.position + 1) if last else 1)


class CarrierViewSet(SalesViewMixin, viewsets.ModelViewSet):
    """Carriers deliveries can go with (Settings → Sales)."""

    queryset = Carrier.objects.all()
    serializer_class = CarrierSerializer
    pagination_class = None

    def perform_create(self, serializer):
        last = Carrier.objects.order_by("-position").first()
        serializer.save(position=(last.position + 1) if last else 1)


class CatalogItemViewSet(SalesViewMixin, viewsets.ModelViewSet):
    serializer_class = CatalogItemSerializer
    pagination_class = None

    def get_serializer_context(self):
        context = super().get_serializer_context()
        currency = self.request.query_params.get("currency", "").strip().upper()
        if currency:
            context.update(currency=currency, rates=services.currency_rates())
        return context

    def get_queryset(self):
        queryset = CatalogItem.objects.prefetch_related("options")
        if self.action != "list":
            return queryset
        params = self.request.query_params
        if params.get("active"):
            queryset = queryset.filter(is_active=True)
        search = params.get("search", "").strip()
        if search:
            queryset = queryset.filter(Q(name__icontains=search) | Q(description__icontains=search))
        return queryset

    def _item(self, item: CatalogItem, code: int = status.HTTP_200_OK) -> Response:
        item = self.get_queryset().get(pk=item.pk)
        return Response(self.get_serializer(item).data, status=code)

    # -- options: extras of the item that are ticked when it goes into an order
    @action(detail=True, methods=["post"], url_path="options")
    def add_option(self, request, pk=None):
        item = self.get_object()
        serializer = CatalogItemOptionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        last = item.options.order_by("-position").first()
        serializer.save(item=item, position=(last.position + 1) if last else 1)
        return self._item(item, status.HTTP_201_CREATED)

    @action(detail=True, methods=["patch", "delete"], url_path=r"options/(?P<option_id>\d+)")
    def option(self, request, pk=None, option_id=None):
        item = self.get_object()
        option = get_object_or_404(CatalogItemOption, pk=option_id, item=item)
        if request.method == "DELETE":
            option.delete()
        else:
            serializer = CatalogItemOptionSerializer(option, data=request.data, partial=True)
            serializer.is_valid(raise_exception=True)
            serializer.save()
        return self._item(item)


class CustomerViewSet(SalesViewMixin, viewsets.ModelViewSet):
    serializer_class = CustomerSerializer
    pagination_class = None

    def get_queryset(self):
        queryset = Customer.objects.annotate(orders_count=Count("orders"))
        search = self.request.query_params.get("search", "").strip()
        if search:
            queryset = queryset.filter(
                Q(name__icontains=search)
                | Q(contact_person__icontains=search)
                | Q(company_id__icontains=search)
                | Q(vat_id__icontains=search)
                | Q(city__icontains=search)
                | Q(email__icontains=search)
            )
        return queryset

    @action(detail=False, methods=["get"], url_path="ares")
    def ares(self, request):
        """Look a Czech company up in the public ARES register by its IČO."""
        company_id = "".join(ch for ch in request.query_params.get("company_id", "") if ch.isdigit())
        if not company_id or len(company_id) > 8:
            raise ValidationError({"detail": "Enter a valid company ID (IČO)."})
        company_id = company_id.zfill(8)
        try:
            response = requests.get(ARES_URL.format(company_id=company_id), timeout=6)
        except requests.RequestException:
            return Response({"detail": "ARES is not reachable."}, status=status.HTTP_502_BAD_GATEWAY)
        if response.status_code == 404:
            return Response({"detail": "Company not found in ARES."}, status=status.HTTP_404_NOT_FOUND)
        if not response.ok:
            return Response({"detail": "ARES lookup failed."}, status=status.HTTP_502_BAD_GATEWAY)

        data = response.json()
        seat = data.get("sidlo") or {}
        house = "/".join(str(part) for part in (seat.get("cisloDomovni"), seat.get("cisloOrientacni")) if part)
        street_name = seat.get("nazevUlice") or seat.get("nazevCastiObce") or seat.get("nazevObce") or ""
        zip_code = str(seat.get("psc") or "")
        return Response({
            "name": data.get("obchodniJmeno") or "",
            "company_id": data.get("ico") or company_id,
            "vat_id": data.get("dic") or "",
            "street": f"{street_name} {house}".strip(),
            "city": seat.get("nazevObce") or "",
            "zip_code": f"{zip_code[:3]} {zip_code[3:]}" if len(zip_code) == 5 else zip_code,
            "country": seat.get("nazevStatu") or "",
        })


class _IssueSerializer(serializers.Serializer):
    doc_type = serializers.ChoiceField(choices=DocumentType.choices)
    number = serializers.CharField(required=False, allow_blank=True, max_length=32)
    issue_date = serializers.DateField(required=False, allow_null=True)
    due_date = serializers.DateField(required=False, allow_null=True)
    taxable_date = serializers.DateField(required=False, allow_null=True)
    valid_until = serializers.DateField(required=False, allow_null=True)
    payment_method_id = serializers.PrimaryKeyRelatedField(
        source="payment_method", queryset=PaymentMethod.objects.all(), required=False, allow_null=True
    )
    bank_account_id = serializers.UUIDField(required=False, allow_null=True)


class OrderViewSet(SalesViewMixin, viewsets.ModelViewSet):
    pagination_class = None

    def get_queryset(self):
        queryset = Order.objects.select_related(
            "seller", "customer", "series", "created_by", "responsible", "payment_method"
        ).prefetch_related("items__component", "items__extras", "expenses", "documents__payments", "payments__document", "seller__bank_accounts",
            "deliveries__items__order_item__extras", "deliveries__parcels", "deliveries__carrier")
        if self.action != "list":
            return queryset
        params = self.request.query_params
        if params.get("responsible"):
            mine = params["responsible"] == "me"
            queryset = queryset.filter(responsible_id=self.request.user.id if mine else params["responsible"])
        if params.get("status"):
            queryset = queryset.filter(status__in=params["status"].split(","))
        if params.get("customer"):
            queryset = queryset.filter(customer_id=params["customer"])
        if params.get("seller"):
            queryset = queryset.filter(seller_id=params["seller"])
        search = params.get("search", "").strip()
        if search:
            queryset = queryset.filter(
                Q(number__icontains=search)
                | Q(title__icontains=search)
                | Q(customer__name__icontains=search)
                | Q(customer_reference__icontains=search)
                | Q(documents__number__icontains=search)
            ).distinct()
        return queryset

    def get_serializer_class(self):
        return OrderListSerializer if self.action == "list" else OrderDetailSerializer

    def _detail(self, order: Order, code: int = status.HTTP_200_OK) -> Response:
        order = self.get_queryset().get(pk=order.pk)
        return Response(OrderDetailSerializer(order, context=self.get_serializer_context()).data, status=code)

    def _check_responsible(self, responsible, current=None):
        """Handing an order to someone else is for sales administrators only."""
        if responsible is None or responsible == current:
            return
        if current is None and responsible == self.request.user:
            return
        if not has_sales_level(self.request.user, "admin"):
            raise PermissionDenied("Only a sales administrator can change who is responsible for an order.")

    @action(detail=False, methods=["get"], url_path="responsible-users")
    def responsible_users(self, request):
        """Who can be made responsible for an order: the users that can edit orders."""
        return Response([
            {"id": user.id, "username": user.get_username(), "display_name": services.user_name(user)}
            for user in sales_users("write")
        ])

    def create(self, request, *args, **kwargs):
        serializer = OrderListSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        fields = dict(serializer.validated_data)
        fields.pop("status", None)
        self._check_responsible(fields.get("responsible"))
        order = _domain(
            services.create_order,
            customer=fields.pop("customer"),
            seller=fields.pop("seller", None),
            series=fields.pop("series", None),
            number=fields.pop("number", ""),
            user=request.user,
            **fields,
        )
        return self._detail(order, status.HTTP_201_CREATED)

    def update(self, request, *args, **kwargs):
        order = self.get_object()
        serializer = OrderListSerializer(order, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        if "responsible" in serializer.validated_data:
            # An order nobody is responsible for can be taken by whoever edits it.
            self._check_responsible(serializer.validated_data["responsible"], current=order.responsible)
        _save_changes(serializer, extra_fields=["updated_at"])
        return self._detail(order)

    def destroy(self, request, *args, **kwargs):
        order = self.get_object()
        if order.documents.exists() or order.payments.exists() or order.deliveries.exists():
            return Response(
                {"detail": "The order has documents, payments or deliveries; cancel the order instead of deleting it."},
                status=status.HTTP_409_CONFLICT,
            )
        with transaction.atomic():
            services.delete_order_notes(order)
            order.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    # -- items ----------------------------------------------------------
    @action(detail=True, methods=["post"], url_path="items")
    def add_item(self, request, pk=None):
        order = self.get_object()
        _domain(services.ensure_order_editable, order)
        serializer = OrderItemSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        catalog_item = None
        if request.data.get("catalog_item_id"):
            try:
                catalog_item = CatalogItem.objects.get(pk=request.data["catalog_item_id"])
            except (CatalogItem.DoesNotExist, DjangoValidationError, ValueError):
                raise ValidationError({"detail": "Price list item not found."})
        option_ids = request.data.get("option_ids") or []
        if not isinstance(option_ids, list):
            raise ValidationError({"detail": "Options are given as a list of option ids."})
        _domain(
            services.create_order_item,
            order,
            dict(serializer.validated_data),
            catalog_item,
            option_ids,
            request.data.get("option_prices"),
        )
        return self._detail(order, status.HTTP_201_CREATED)

    @action(detail=True, methods=["patch", "delete"], url_path=r"items/(?P<item_id>\d+)")
    def item(self, request, pk=None, item_id=None):
        order = self.get_object()
        _domain(services.ensure_order_editable, order)
        item = get_object_or_404(OrderItem, pk=item_id, order=order)
        if request.method == "DELETE":
            with transaction.atomic():
                _domain(deliveries.release_item, item)
                item.delete()
        else:
            serializer = OrderItemSerializer(item, data=request.data, partial=True)
            serializer.is_valid(raise_exception=True)
            if "quantity" in serializer.validated_data:
                _domain(deliveries.ensure_item_quantity, item, serializer.validated_data["quantity"])
            if serializer.validated_data.get("is_service") and not item.is_service:
                _domain(deliveries.ensure_can_be_service, item)
            _save_changes(serializer)
        return self._detail(order)

    # -- sub-items: surcharges of a line, printed under it with one price for the line
    @action(detail=True, methods=["post"], url_path=r"items/(?P<item_id>\d+)/extras")
    def add_extra(self, request, pk=None, item_id=None):
        order = self.get_object()
        _domain(services.ensure_order_editable, order)
        item = get_object_or_404(OrderItem, pk=item_id, order=order)
        if request.data.get("option_id"):
            fields = _domain(services.extra_from_option, item, request.data["option_id"], order.currency)
            serializer = OrderItemExtraSerializer(data={k: v for k, v in request.data.items() if k != "option_id"})
            serializer.is_valid(raise_exception=True)
            fields.update(serializer.validated_data)
        else:
            serializer = OrderItemExtraSerializer(data=request.data)
            serializer.is_valid(raise_exception=True)
            fields = dict(serializer.validated_data)
        fields.setdefault("position", services.next_extra_position(item))
        OrderItemExtra.objects.create(item=item, **fields)
        return self._detail(order, status.HTTP_201_CREATED)

    @action(detail=True, methods=["patch", "delete"], url_path=r"items/(?P<item_id>\d+)/extras/(?P<extra_id>\d+)")
    def extra(self, request, pk=None, item_id=None, extra_id=None):
        order = self.get_object()
        _domain(services.ensure_order_editable, order)
        extra = get_object_or_404(OrderItemExtra, pk=extra_id, item_id=item_id, item__order=order)
        if request.method == "DELETE":
            extra.delete()
        else:
            serializer = OrderItemExtraSerializer(extra, data=request.data, partial=True)
            serializer.is_valid(raise_exception=True)
            _save_changes(serializer)
        return self._detail(order)

    @action(detail=True, methods=["post"], url_path="items/reorder")
    def reorder_items(self, request, pk=None):
        order = self.get_object()
        _domain(services.ensure_order_editable, order)
        items = {item.id: item for item in order.items.all()}
        ids = [item_id for item_id in request.data.get("ids", []) if item_id in items]
        for position, item_id in enumerate(ids, start=1):
            OrderItem.objects.filter(pk=item_id).update(position=position)
        return self._detail(order)

    # -- payments: money received for the order, or given back -------------
    @action(detail=True, methods=["post"], url_path="payments")
    def add_payment(self, request, pk=None):
        """Record a payment: `amount` (negative for a refund; empty pays what is left on the
        document), `paid_at`, optional `document_id`, `note` and `metadata`."""
        order = self.get_object()
        _domain(
            services.record_payment,
            order,
            _payment_amount(request.data.get("amount")),
            _payment_date(request.data.get("paid_at")),
            document=request.data.get("document_id") or None,
            note=str(request.data.get("note") or ""),
            metadata=request.data.get("metadata"),
            user=request.user,
        )
        return self._detail(order, status.HTTP_201_CREATED)

    @action(detail=True, methods=["patch", "delete"], url_path=r"payments/(?P<payment_id>\d+)")
    def payment(self, request, pk=None, payment_id=None):
        """Change a payment's note, metadata (merged; null removes a key), amount, date
        (`paid_at`) or document (`document_id`, null for none) with PATCH, or take it back with DELETE."""
        order = self.get_object()
        if request.method == "DELETE":
            _domain(services.remove_payment, order, int(payment_id))
        else:
            changes = {
                "note": request.data.get("note"),
                "metadata": request.data.get("metadata"),
                "amount": _payment_amount(request.data.get("amount")),
                "paid_at": _payment_date(request.data.get("paid_at")),
            }
            if "document_id" in request.data:
                changes["document"] = request.data.get("document_id") or None
            _domain(services.update_payment, order, int(payment_id), **changes)
        return self._detail(order)

    # -- deliveries: what left the house, in which parcels -----------------
    def _delivery(self, order, delivery_id) -> Delivery:
        return get_object_or_404(Delivery, pk=delivery_id, order=order)

    @action(detail=True, methods=["post"], url_path="deliveries")
    def add_delivery(self, request, pk=None):
        """A draft delivery: `items` [{order_item_id, quantity, note}] (everything left when
        omitted), address fields, `carrier_id`, `note`, `internal_note`."""
        order = self.get_object()
        fields = _delivery_fields(request.data)
        _domain(
            deliveries.create_delivery, order, items=request.data.get("items"), user=request.user, **fields
        )
        return self._detail(order, status.HTTP_201_CREATED)

    @action(detail=True, methods=["patch", "delete"], url_path=r"deliveries/(?P<delivery_id>[0-9a-f-]{36})")
    def delivery(self, request, pk=None, delivery_id=None):
        order = self.get_object()
        delivery = self._delivery(order, delivery_id)
        if request.method == "DELETE":
            _domain(deliveries.delete_delivery, delivery)
        else:
            _domain(
                deliveries.update_delivery, delivery, items=request.data.get("items"), **_delivery_fields(request.data)
            )
        return self._detail(order)

    @action(detail=True, methods=["post"], url_path=r"deliveries/(?P<delivery_id>[0-9a-f-]{36})/dispatch")
    def dispatch_delivery(self, request, pk=None, delivery_id=None):
        order = self.get_object()
        _domain(
            deliveries.dispatch_delivery,
            self._delivery(order, delivery_id),
            dispatch_date=_payment_date(request.data.get("dispatch_date")),
            number=str(request.data.get("number") or ""),
            user=request.user,
        )
        return self._detail(order)

    @action(detail=True, methods=["post"], url_path=r"deliveries/(?P<delivery_id>[0-9a-f-]{36})/delivered")
    def delivered(self, request, pk=None, delivery_id=None):
        order = self.get_object()
        _domain(
            deliveries.mark_delivered,
            self._delivery(order, delivery_id),
            _payment_date(request.data.get("delivered_at")),
        )
        return self._detail(order)

    @action(detail=True, methods=["post"], url_path=r"deliveries/(?P<delivery_id>[0-9a-f-]{36})/cancel")
    def cancel_delivery(self, request, pk=None, delivery_id=None):
        order = self.get_object()
        _domain(deliveries.cancel_delivery, self._delivery(order, delivery_id))
        return self._detail(order)

    @action(detail=True, methods=["post"], url_path=r"deliveries/(?P<delivery_id>[0-9a-f-]{36})/parcels")
    def delivery_parcels(self, request, pk=None, delivery_id=None):
        """Create or update parcels (`parcels`: [{parcel_id?, tracking_number, tracking_url,
        weight_kg, note}]) and remove some (`remove_ids`)."""
        order = self.get_object()
        _domain(
            deliveries.set_parcels,
            self._delivery(order, delivery_id),
            request.data.get("parcels") or [],
            request.data.get("remove_ids") or [],
        )
        return self._detail(order)

    @action(detail=True, methods=["get"], url_path=r"deliveries/(?P<delivery_id>[0-9a-f-]{36})/pdf")
    def delivery_pdf(self, request, pk=None, delivery_id=None):
        """The delivery note; a draft gets a preview."""
        order = self.get_object()
        delivery = self._delivery(order, delivery_id)
        return _pdf_response(render_delivery_note(delivery), delivery_filename(delivery))

    # -- expenses -------------------------------------------------------
    @action(detail=True, methods=["post"], url_path="expenses")
    def add_expense(self, request, pk=None):
        order = self.get_object()
        serializer = OrderExpenseSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        serializer.save(order=order, created_by=request.user)
        return self._detail(order, status.HTTP_201_CREATED)

    @action(detail=True, methods=["patch", "delete"], url_path=r"expenses/(?P<expense_id>\d+)")
    def expense(self, request, pk=None, expense_id=None):
        order = self.get_object()
        expense = get_object_or_404(OrderExpense, pk=expense_id, order=order)
        if request.method == "DELETE":
            expense.delete()
        else:
            serializer = OrderExpenseSerializer(expense, data=request.data, partial=True)
            serializer.is_valid(raise_exception=True)
            _save_changes(serializer)
        return self._detail(order)

    # -- documents ------------------------------------------------------
    def _doc_type(self, raw: str) -> str:
        if raw not in DocumentType.values:
            raise ValidationError({"detail": f"Unknown document type '{raw}'."})
        return raw

    @action(detail=True, methods=["get"], url_path="document-defaults")
    def document_defaults(self, request, pk=None):
        """Suggested number and dates for the issue dialog."""
        order = self.get_object()
        doc_type = self._doc_type(request.query_params.get("doc_type", ""))
        dates = services.default_document_dates(order, doc_type)
        account = services.pick_bank_account(order.seller, order.currency)
        method = order.payment_method or services.default_payment_method()
        return Response({
            "doc_type": doc_type,
            "number": services.suggest_document_number(order, doc_type, dates["issue_date"]),
            "bank_account_id": account.id if account else None,
            "payment_method_id": method.id if method else None,
            **dates,
        })

    @action(detail=True, methods=["post"], url_path="documents")
    def issue_document(self, request, pk=None):
        order = self.get_object()
        serializer = _IssueSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        fields = dict(serializer.validated_data)
        _domain(services.issue_document, order, fields.pop("doc_type"), user=request.user, **fields)
        return self._detail(order, status.HTTP_201_CREATED)

    @action(detail=True, methods=["get"], url_path=r"preview/(?P<doc_type>[a-z]+)")
    def preview(self, request, pk=None, doc_type=None):
        order = self.get_object()
        document = _domain(services.build_document, order, self._doc_type(doc_type), user=request.user)
        return _pdf_response(render_document(document, preview=True), document_filename(document))


class DocumentViewSet(SalesViewMixin, viewsets.ReadOnlyModelViewSet):
    serializer_class = OrderDocumentSerializer
    pagination_class = None

    def get_queryset(self):
        queryset = OrderDocument.objects.select_related("order", "seller").prefetch_related("payments")
        if self.action != "list":
            return queryset
        params = self.request.query_params
        if params.get("doc_type"):
            queryset = queryset.filter(doc_type__in=params["doc_type"].split(","))
        if params.get("status"):
            queryset = queryset.filter(status__in=params["status"].split(","))
        if params.get("order"):
            queryset = queryset.filter(order_id=params["order"])
        return queryset

    def _change(self, call, *args, **kwargs) -> Response:
        document = _domain(call, self.get_object(), *args, **kwargs)
        return Response(self.get_serializer(self.get_queryset().get(pk=document.pk)).data)

    @action(detail=True, methods=["get"], url_path="pdf")
    def pdf(self, request, pk=None):
        document = self.get_object()
        return _pdf_response(render_document(document), document_filename(document))

    @action(detail=True, methods=["post"], url_path="pay")
    def pay(self, request, pk=None):
        paid_at = _payment_date(request.data.get("paid_at"))
        # Without an amount the whole rest is paid; with one this is a payment in part.
        amount = _payment_amount(request.data.get("amount"))
        note = str(request.data.get("note") or "")[:255]
        return self._change(
            services.pay_document, paid_at, amount, note=note, metadata=request.data.get("metadata"), user=request.user
        )

    @action(detail=True, methods=["post"], url_path="unpay")
    def unpay(self, request, pk=None):
        return self._change(services.unpay_document)

    @action(detail=True, methods=["patch", "delete"], url_path=r"payments/(?P<payment_id>\d+)")
    def payment(self, request, pk=None, payment_id=None):
        """Change the note or metadata of one payment of a document (PATCH), or take it back (DELETE).

        Metadata is merged into what is stored; a key set to null is removed.
        """
        if request.method == "PATCH":
            document = self.get_object()
            if not document.payments.filter(pk=payment_id).exists():
                raise ValidationError({"detail": "This payment does not belong to the document."})
            _domain(
                services.update_payment,
                document.order,
                int(payment_id),
                note=request.data.get("note"),
                metadata=request.data.get("metadata"),
            )
            return Response(self.get_serializer(self.get_queryset().get(pk=document.pk)).data)
        return self._change(services.unpay_document, payment_id=int(payment_id))

    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel(self, request, pk=None):
        return self._change(services.cancel_document)

    @action(detail=True, methods=["post"], url_path="refresh")
    def refresh(self, request, pk=None):
        return self._change(services.refresh_document, user=request.user)
