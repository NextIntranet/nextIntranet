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

from . import services, stock
from .analytics import sales_overview
from .permissions import SALES_AREA, SalesModuleEnabled, has_sales_level, sales_enabled, sales_users
from .models import (
    CatalogItem,
    CatalogItemComponent,
    CatalogItemOption,
    Customer,
    DocumentType,
    NumberSeries,
    Order,
    OrderDocument,
    OrderExpense,
    OrderItem,
    OrderMaterial,
    PaymentMethod,
    SalesSettings,
    Seller,
)
from .pdf import document_filename, render_document
from .serializers import (
    CatalogItemComponentSerializer,
    CatalogItemOptionSerializer,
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

ARES_URL = "https://ares.gov.cz/ekonomicke-subjekty-v-be/rest/ekonomicke-subjekty/{company_id}"


def _domain(call, *args, **kwargs):
    """Run a service call, reporting its domain errors as a 400 instead of a 500."""
    try:
        return call(*args, **kwargs)
    except DjangoValidationError as exc:
        raise ValidationError({"detail": "; ".join(exc.messages)})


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
        queryset = CatalogItem.objects.prefetch_related(
            "options__components__component", "components__component"
        )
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

    # -- components: the stock material the item (or one of its options) is made of
    @action(detail=True, methods=["post"], url_path="components")
    def add_component(self, request, pk=None):
        item = self.get_object()
        serializer = CatalogItemComponentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        option = None
        if request.data.get("option_id") not in (None, ""):
            option = item.options.filter(pk=request.data["option_id"]).first()
            if option is None:
                raise ValidationError({"detail": "The option does not belong to this item."})
        last = item.components.order_by("-position").first()
        serializer.save(item=item, option=option, position=(last.position + 1) if last else 1)
        return self._item(item, status.HTTP_201_CREATED)

    @action(detail=True, methods=["patch", "delete"], url_path=r"components/(?P<component_link_id>\d+)")
    def component(self, request, pk=None, component_link_id=None):
        item = self.get_object()
        link = get_object_or_404(CatalogItemComponent, pk=component_link_id, item=item)
        if request.method == "DELETE":
            link.delete()
        else:
            serializer = CatalogItemComponentSerializer(link, data=request.data, partial=True)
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
    # With an invoice: book the order's stock material out of the warehouse at the same time.
    issue_stock = serializers.BooleanField(required=False, default=False)


class OrderViewSet(SalesViewMixin, viewsets.ModelViewSet):
    pagination_class = None

    def get_queryset(self):
        queryset = Order.objects.select_related(
            "seller", "customer", "series", "created_by", "responsible", "payment_method",
            "stock_warehouse", "stock_reserved_by", "stock_issued_by",
        ).prefetch_related(
            "items__component", "items__materials", "materials__component", "materials__order_item",
            "expenses", "documents__payments", "seller__bank_accounts",
        )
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

    @action(detail=False, methods=["get"], url_path="analytics")
    def analytics(self, request):
        """Revenue, costs and margin of invoiced orders per month, the margin share spread,
        top customers and the pipeline, all in the base currency."""
        queryset = Order.objects.all()
        params = request.query_params
        if params.get("responsible"):
            mine = params["responsible"] == "me"
            queryset = queryset.filter(responsible_id=request.user.id if mine else params["responsible"])
        if params.get("seller"):
            queryset = queryset.filter(seller_id=params["seller"])
        if params.get("customer"):
            queryset = queryset.filter(customer_id=params["customer"])
        try:
            months = int(params.get("months") or 12)
        except ValueError:
            raise ValidationError({"detail": "months must be a whole number."})
        return Response(sales_overview(queryset, months))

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
        if order.documents.exists():
            return Response(
                {"detail": "The order has issued documents; cancel the order instead of deleting it."},
                status=status.HTTP_409_CONFLICT,
            )
        if order.stock_issued_at:
            return Response(
                {"detail": "The order's material is issued from stock; return it to stock before deleting the order."},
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
        if not isinstance(option_ids, list) or (option_ids and catalog_item is None):
            raise ValidationError({"detail": "Options can only be given as a list together with a price list item."})
        fields = _domain(
            services.new_item_fields,
            order,
            dict(serializer.validated_data),
            catalog_item,
            option_ids,
            request.data.get("option_prices"),
        )
        with transaction.atomic():
            item = OrderItem.objects.create(order=order, **fields)
            _domain(stock.add_item_materials, order, item, catalog_item, option_ids)
        return self._detail(order, status.HTTP_201_CREATED)

    @action(detail=True, methods=["patch", "delete"], url_path=r"items/(?P<item_id>\d+)")
    def item(self, request, pk=None, item_id=None):
        order = self.get_object()
        _domain(services.ensure_order_editable, order)
        item = get_object_or_404(OrderItem, pk=item_id, order=order)
        if order.stock_issued_at and item.materials.exists() and (
            request.method == "DELETE" or "quantity" in request.data
        ):
            raise ValidationError(
                {"detail": "The item's material is already issued from stock; return it to stock first."}
            )
        if request.method == "DELETE":
            item.delete()
        else:
            serializer = OrderItemSerializer(item, data=request.data, partial=True)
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

    # -- stock material -------------------------------------------------
    @action(detail=True, methods=["post"], url_path="materials")
    def add_material(self, request, pk=None):
        order = self.get_object()
        serializer = OrderMaterialSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        order_item = None
        if request.data.get("order_item_id") not in (None, ""):
            order_item = order.items.filter(pk=request.data["order_item_id"]).first()
            if order_item is None:
                raise ValidationError({"detail": "The item does not belong to this order."})
        _domain(
            stock.add_material,
            order,
            data["component"],
            data.get("quantity", 1),
            order_item=order_item,
            unit_cost=data.get("unit_cost"),
            note=data.get("note", ""),
        )
        return self._detail(order, status.HTTP_201_CREATED)

    @action(detail=True, methods=["patch", "delete"], url_path=r"materials/(?P<material_id>\d+)")
    def material(self, request, pk=None, material_id=None):
        order = self.get_object()
        _domain(stock.ensure_material_editable, order)
        material = get_object_or_404(OrderMaterial, pk=material_id, order=order)
        if request.method == "DELETE":
            material.delete()
        else:
            serializer = OrderMaterialSerializer(material, data=request.data, partial=True)
            serializer.is_valid(raise_exception=True)
            _save_changes(serializer)
        return self._detail(order)

    @action(detail=True, methods=["post"], url_path=r"stock/(?P<step>reserve|release|issue|return)")
    def stock_step(self, request, pk=None, step=None):
        """reserve: hold the material in the warehouse; release: drop the hold; issue: book it
        out of stock; return: put issued material back."""
        order = self.get_object()
        warehouse_id = request.data.get("warehouse_id") or None
        if step == "reserve":
            _domain(stock.reserve_stock, order, request.user, warehouse_id)
        elif step == "release":
            _domain(stock.release_stock, order, request.user)
        elif step == "issue":
            _domain(stock.issue_stock, order, request.user, warehouse_id)
        else:
            _domain(stock.return_stock, order, request.user)
        return self._detail(order)

    @action(detail=True, methods=["post"], url_path="stock/request-missing")
    def stock_request_missing(self, request, pk=None):
        """Purchase requests for every component the warehouse is short of."""
        order = self.get_object()
        _domain(stock.request_missing_material, order, request.user)
        return self._detail(order)

    @action(detail=True, methods=["post"], url_path="stock/check")
    def stock_check(self, request, pk=None):
        """What a new line would take from stock and whether the warehouse has it, before adding:
        `catalog_item_id` (+ `option_ids`) or `component_id`, and `quantity`."""
        order = self.get_object()
        catalog_item = component = None
        if request.data.get("catalog_item_id"):
            catalog_item = get_object_or_404(CatalogItem, pk=request.data["catalog_item_id"])
        elif request.data.get("component_id"):
            from nextintranet_warehouse.models.component import Component

            component = get_object_or_404(Component, pk=request.data["component_id"])
        else:
            raise ValidationError({"detail": "Give a catalog_item_id or a component_id."})
        parts = stock.item_parts(catalog_item, request.data.get("option_ids") or (), component)
        return Response(_domain(stock.check_parts, order, parts, request.data.get("quantity") or 1, request.user))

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
        issue_stock = fields.pop("issue_stock", False)
        doc_type = fields.pop("doc_type")
        with transaction.atomic():
            _domain(services.issue_document, order, doc_type, user=request.user, **fields)
            if issue_stock and doc_type == DocumentType.INVOICE:
                order.refresh_from_db()
                if not order.stock_issued_at and order.materials.exists():
                    _domain(stock.issue_stock, order, request.user)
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
        raw = request.data.get("paid_at")
        try:
            paid_at = datetime.date.fromisoformat(raw) if raw else None
        except (TypeError, ValueError):
            raise ValidationError({"detail": "Use the YYYY-MM-DD format for the payment date."})
        # Without an amount the whole rest is paid; with one this is a payment in part.
        amount = request.data.get("amount")
        if amount not in (None, ""):
            try:
                amount = serializers.DecimalField(max_digits=14, decimal_places=2).to_internal_value(amount)
            except serializers.ValidationError:
                raise ValidationError({"detail": "The paid amount is not a number with at most two decimals."})
        note = str(request.data.get("note") or "")[:255]
        return self._change(services.pay_document, paid_at, amount, note=note, user=request.user)

    @action(detail=True, methods=["post"], url_path="unpay")
    def unpay(self, request, pk=None):
        return self._change(services.unpay_document)

    @action(detail=True, methods=["delete"], url_path=r"payments/(?P<payment_id>\d+)")
    def payment(self, request, pk=None, payment_id=None):
        """Take back one payment of a document."""
        return self._change(services.unpay_document, payment_id=int(payment_id))

    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel(self, request, pk=None):
        return self._change(services.cancel_document)

    @action(detail=True, methods=["post"], url_path="refresh")
    def refresh(self, request, pk=None):
        return self._change(services.refresh_document, user=request.user)
