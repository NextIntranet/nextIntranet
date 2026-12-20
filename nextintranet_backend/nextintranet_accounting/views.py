import datetime

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db.models import ProtectedError, Q
from django.shortcuts import get_object_or_404
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from nextintranet_backend.permissions import AreaAccessPermission
from nextintranet_invoicing.calc import to_decimal

from . import links as link_registry
from . import proposals, services
from .models import AccountingSettings, Book, Category, Entry, EntryStatus
from .permissions import ACCOUNTING_AREA, AccountingModuleEnabled, accounting_enabled, has_accounting_level
from .serializers import BookSerializer, CategorySerializer, EntrySerializer


def _domain(call, *args, **kwargs):
    """Run a service call, reporting its domain errors as a 400 instead of a 500."""
    try:
        return call(*args, **kwargs)
    except DjangoValidationError as exc:
        raise ValidationError({"detail": "; ".join(exc.messages)})


def _date(raw, name):
    if raw in (None, ""):
        return None
    try:
        return datetime.date.fromisoformat(str(raw))
    except ValueError:
        raise ValidationError({"detail": f"Use the YYYY-MM-DD format for {name}."})


def _stringify(value):
    if isinstance(value, dict):
        return {key: _stringify(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_stringify(item) for item in value]
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, datetime.date):
        return value.isoformat()
    return str(value)


class AccountingSettingsView(APIView):
    """Module switch. Everyone signed in may read it (the menu depends on it); changing it takes
    admin access to the accounting area."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response({"enabled": accounting_enabled(), "can_manage": has_accounting_level(request.user, "admin")})

    def patch(self, request):
        if not has_accounting_level(request.user, "admin"):
            return Response(
                {"detail": "Only an accounting administrator can change the accounting settings."},
                status=status.HTTP_403_FORBIDDEN,
            )
        settings = AccountingSettings.get_solo()
        if "enabled" in request.data:
            settings.enabled = bool(request.data["enabled"])
            settings.save(update_fields=["enabled"])
        return self.get(request)


class AccountingViewMixin:
    permission_classes = [IsAuthenticated, AccountingModuleEnabled, AreaAccessPermission]
    required_permission_area = ACCOUNTING_AREA
    pagination_class = None

    def destroy(self, request, *args, **kwargs):
        try:
            return super().destroy(request, *args, **kwargs)
        except ProtectedError:
            return Response(
                {"detail": "It is used by existing entries and cannot be deleted; turn it off instead."},
                status=status.HTTP_409_CONFLICT,
            )


class BookViewSet(AccountingViewMixin, viewsets.ModelViewSet):
    queryset = Book.objects.select_related("seller")
    serializer_class = BookSerializer

    def perform_create(self, serializer):
        data = dict(serializer.validated_data)
        seller = data.pop("seller")
        book = _domain(services.create_book, seller, **data)
        serializer.instance = book

    def perform_update(self, serializer):
        data = serializer.validated_data
        if "currency" in data:
            _domain(services.set_book_currency, serializer.instance, data.pop("currency"))
        serializer.save()

    def _period(self, book, params):
        if params.get("year"):
            try:
                return services.fiscal_year(book, int(params["year"]))
            except ValueError:
                raise ValidationError({"detail": "The year is a number, e.g. 2026."})
        today = datetime.date.today()
        default_from, default_to = services.fiscal_year(book, services.fiscal_year_of(book, today))
        return (
            _date(params.get("date_from"), "date_from") or default_from,
            _date(params.get("date_to"), "date_to") or default_to,
        )

    @action(detail=True, methods=["post"], url_path="propose")
    def propose(self, request, pk=None):
        """Draft entries for the period's sales payments and order expenses that have none yet."""
        book = self.get_object()
        date_from, date_to = self._period(book, request.data)
        return Response(proposals.propose_missing(book, date_from, date_to))

    @action(detail=True, methods=["get"], url_path="report")
    def report(self, request, pk=None):
        """The book for a period: `date_from`/`date_to`, or `year` (the fiscal year starting in it)."""
        book = self.get_object()
        date_from, date_to = self._period(book, request.query_params)
        return Response(_stringify(_domain(services.report, book, date_from, date_to)))


class CategoryViewSet(AccountingViewMixin, viewsets.ModelViewSet):
    serializer_class = CategorySerializer

    def get_queryset(self):
        queryset = Category.objects.all()
        if self.request.query_params.get("book"):
            queryset = queryset.filter(book_id=self.request.query_params["book"])
        return queryset

    def perform_create(self, serializer):
        book = serializer.validated_data["book"]
        last = book.categories.filter(direction=serializer.validated_data["direction"]).order_by("-position").first()
        serializer.save(position=(last.position + 1) if last else 1)


ENTRY_INPUT = (
    "date", "direction", "amount", "currency", "rate", "vat_rate", "vat_base", "vat_amount", "tax_relevant",
    "payment_method", "counterparty", "description", "document_number", "metadata",
)


def _entry_fields(data) -> dict:
    fields = {key: data[key] for key in ENTRY_INPUT if key in data}
    if "date" in fields:
        fields["date"] = _date(fields["date"], "date")
    if "category_id" in data:
        fields["category"] = data["category_id"]
    return fields


class EntryViewSet(AccountingViewMixin, viewsets.ModelViewSet):
    serializer_class = EntrySerializer

    def get_queryset(self):
        queryset = services.with_counts(
            Entry.objects.select_related("book", "category", "created_by").prefetch_related("links")
        )
        if self.action != "list":
            return queryset
        params = self.request.query_params
        if params.get("book"):
            queryset = queryset.filter(book_id=params["book"])
        if params.get("date_from"):
            queryset = queryset.filter(date__gte=_date(params["date_from"], "date_from"))
        if params.get("date_to"):
            queryset = queryset.filter(date__lte=_date(params["date_to"], "date_to"))
        for key in ("direction", "status", "source"):
            if params.get(key):
                queryset = queryset.filter(**{f"{key}__in": params[key].split(",")})
        if params.get("category"):
            queryset = queryset.filter(category_id=params["category"])
        if params.get("target"):
            queryset = queryset.filter(links__target=params["target"])
            if params.get("object_id"):
                queryset = queryset.filter(links__object_id=params["object_id"])
        if params.get("q"):
            text = params["q"]
            queryset = queryset.filter(
                Q(number__icontains=text) | Q(description__icontains=text) | Q(counterparty__icontains=text)
                | Q(document_number__icontains=text) | Q(links__label__icontains=text)
            )
        return queryset.distinct()

    def create(self, request, *args, **kwargs):
        book = get_object_or_404(Book, pk=request.data.get("book_id"))
        entry = _domain(
            services.create_entry,
            book,
            links=request.data.get("links") or [],
            post=request.data.get("post", True) not in (False, "false", "0", 0),
            user=request.user,
            **_entry_fields(request.data),
        )
        return Response(self.get_serializer(self.get_queryset().get(pk=entry.pk)).data, status=status.HTTP_201_CREATED)

    def partial_update(self, request, *args, **kwargs):
        entry = self.get_object()
        _domain(
            services.update_entry,
            entry,
            links=request.data.get("links"),
            remove_link_ids=request.data.get("remove_link_ids") or [],
            **_entry_fields(request.data),
        )
        return Response(self.get_serializer(self.get_queryset().get(pk=entry.pk)).data)

    def update(self, request, *args, **kwargs):
        return self.partial_update(request, *args, **kwargs)

    @action(detail=False, methods=["post"], url_path="post")
    def post_drafts(self, request):
        """Confirm drafts (`ids`): they get their numbers and start to count."""
        entries = list(Entry.objects.filter(pk__in=request.data.get("ids") or [], status=EntryStatus.DRAFT))
        posted = _domain(services.post_entries, entries)
        return Response({"posted": len(posted)})


class LinkTargetsView(APIView):
    """The kinds of intranet objects an entry can link to, and a search among one of them."""

    permission_classes = [IsAuthenticated, AccountingModuleEnabled, AreaAccessPermission]
    required_permission_area = ACCOUNTING_AREA

    def get(self, request):
        target = request.query_params.get("target")
        if target:
            if link_registry.get_link_target(target) is None:
                raise ValidationError({"detail": f"Unknown link target '{target}'."})
            return Response(link_registry.search(target, request.query_params.get("q", "")))
        return Response([{"key": item.key, "title": item.title} for item in link_registry.link_targets()])
