"""MCP tools of the accounting module: books, categories, entries with links, reports."""
import json
import uuid
from datetime import date

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db.models import Q
from mcp_server import MCPToolset
from rest_framework.exceptions import PermissionDenied
from rest_framework.renderers import JSONRenderer

from nextintranet_warehouse.mcp_tools import _clamp_list_limit, _mcp_actor_user
from nextintranet_warehouse.mcp_tools import _require_read as _require_mcp_read
from nextintranet_warehouse.mcp_tools import _require_write as _require_mcp_write

from . import links as link_registry
from . import proposals, services
from .models import Book, Entry, EntryStatus
from .permissions import ACCOUNTING_DISABLED_MESSAGE, accounting_enabled
from .serializers import BookSerializer, CategorySerializer, EntrySerializer
from .views import _stringify


def _require_enabled():
    if not accounting_enabled():
        raise PermissionDenied(ACCOUNTING_DISABLED_MESSAGE)


def _require_read(request):
    _require_mcp_read(request)
    _require_enabled()


def _require_write(request):
    _require_mcp_write(request)
    _require_enabled()


def _json(data):
    return json.loads(JSONRenderer().render(data))


def _run(call, *args, **kwargs):
    try:
        return call(*args, **kwargs)
    except DjangoValidationError as exc:
        raise ValueError("; ".join(exc.messages))


def _parse_date(raw: str, name: str) -> date | None:
    value = (raw or "").strip()
    if not value:
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise ValueError(f"Invalid {name} '{raw}'. Use ISO format YYYY-MM-DD.")


def _resolve_book(book: str = "") -> Book:
    """A book by UUID or name; the only active book when empty."""
    ref = (book or "").strip()
    if ref:
        try:
            return Book.objects.get(pk=uuid.UUID(ref))
        except (ValueError, Book.DoesNotExist):
            found = Book.objects.filter(name__iexact=ref).first()
            if found:
                return found
            raise ValueError(f"Book '{book}' not found. See list_accounting_books.")
    active = list(Book.objects.filter(is_active=True)[:2])
    if len(active) == 1:
        return active[0]
    raise ValueError("Name the book (see list_accounting_books)." if active else "There is no book yet; create one in Settings → Accounting.")


def _resolve_entry(entry_id: str) -> Entry:
    ref = (entry_id or "").strip()
    try:
        return Entry.objects.select_related("book").get(pk=uuid.UUID(ref))
    except (ValueError, Entry.DoesNotExist):
        found = Entry.objects.select_related("book").filter(number=ref).first()
        if found:
            return found
        raise ValueError(f"Entry '{entry_id}' not found. Use the entry UUID or number.")


def _category_id(book: Book, direction: str, category: str):
    """A category by id, code or name."""
    text = (category or "").strip()
    if not text:
        return None
    queryset = book.categories.filter(direction=direction)
    found = queryset.filter(pk=int(text)).first() if text.isdigit() else None
    found = found or queryset.filter(Q(code__iexact=text) | Q(name__iexact=text)).first()
    if found is None:
        names = ", ".join(f"{c.code or c.id}: {c.name}" for c in queryset)
        raise ValueError(f"Category '{category}' not found for {direction}. Categories: {names}.")
    return found.id


def _entry_payload(entry: Entry) -> dict:
    fresh = Entry.objects.select_related("category", "created_by").prefetch_related("links").get(pk=entry.pk)
    return _json(EntrySerializer(fresh).data)


class AccountingReadToolset(MCPToolset):
    """Read-only tools for accounting / tax records (účetnictví, daňová evidence)."""

    def list_accounting_books(self) -> list[dict]:
        """List the books: one per seller, mode tax_records (daňová evidence: cash-basis income and
        expenses) or double_entry; currency, fiscal year start, VAT payer, entry number formats."""
        _require_read(self.request)
        return _json(BookSerializer(Book.objects.select_related("seller"), many=True).data)

    def list_accounting_categories(self, book: str = "") -> list[dict]:
        """List the income and expense categories (columns of the book of income and expenses) with
        their code and whether they count toward the tax base.

        Args:
            book: Book UUID or name; the only active book when empty.
        """
        _require_read(self.request)
        return _json(CategorySerializer(_resolve_book(book).categories.all(), many=True).data)

    def list_accounting_link_targets(self, target: str = "", query: str = "") -> list[dict]:
        """Without target: list the kinds of intranet objects an entry can link to (sales orders,
        invoices, payments, delivery notes, customers, purchases, suppliers, components, assembly
        builds) plus "url" for outside links. With target: search that kind by text and return
        {target, object_id, label, path}, ready to pass in an entry's links.

        Args:
            target: Optional link target key, e.g. invoicing.order or warehouse.purchase.
            query: Text to search for within the target, e.g. an order or invoice number.
        """
        _require_read(self.request)
        if target:
            if link_registry.get_link_target(target) is None:
                raise ValueError(f"Unknown link target '{target}'.")
            return link_registry.search(target, query)
        return [{"key": item.key, "title": item.title} for item in link_registry.link_targets()] + [
            {"key": link_registry.URL_TARGET, "title": "Outside link (url, label)"}
        ]

    def list_accounting_entries(
        self,
        book: str = "",
        date_from: str = "",
        date_to: str = "",
        direction: str = "",
        status: str = "",
        category: str = "",
        linked_target: str = "",
        linked_id: str = "",
        query: str = "",
        limit: int = 200,
    ) -> list[dict]:
        """List entries (income and expenses) of a book with their links, newest first.

        Args:
            book: Book UUID or name; the only active book when empty.
            date_from, date_to: Optional period YYYY-MM-DD.
            direction: income or expense.
            status: draft (proposed, not counted) or posted.
            category: Category id, code or name (needs direction).
            linked_target, linked_id: Only entries linked to this object, e.g. invoicing.order + its UUID.
            query: Text in number, description, counterparty, document number or link labels.
            limit: Maximum number of entries (default 200).
        """
        _require_read(self.request)
        instance = _resolve_book(book)
        queryset = Entry.objects.filter(book=instance).select_related("category").prefetch_related("links")
        if _parse_date(date_from, "date_from"):
            queryset = queryset.filter(date__gte=_parse_date(date_from, "date_from"))
        if _parse_date(date_to, "date_to"):
            queryset = queryset.filter(date__lte=_parse_date(date_to, "date_to"))
        if direction:
            queryset = queryset.filter(direction=direction)
        if status:
            queryset = queryset.filter(status=status)
        if category:
            if not direction:
                raise ValueError("Give the direction together with the category.")
            queryset = queryset.filter(category_id=_category_id(instance, direction, category))
        if linked_target:
            queryset = queryset.filter(links__target=linked_target)
            if linked_id:
                queryset = queryset.filter(links__object_id=linked_id)
        if query:
            queryset = queryset.filter(
                Q(number__icontains=query) | Q(description__icontains=query) | Q(counterparty__icontains=query)
                | Q(document_number__icontains=query) | Q(links__label__icontains=query)
            )
        entries = services.with_counts(queryset.distinct())[: _clamp_list_limit(limit, 200, 1000)]
        return _json(EntrySerializer(entries, many=True).data)

    def get_accounting_entry(self, entry_id: str) -> dict:
        """One entry with its links, comments and attached files (name, caption, type, download URL).

        Args:
            entry_id: Entry UUID or number.
        """
        _require_read(self.request)
        entry = _resolve_entry(entry_id)
        return {**_entry_payload(entry), **services.entry_comments(entry)}

    def accounting_report(self, book: str = "", year: int = 0, date_from: str = "", date_to: str = "") -> dict:
        """Report of a book for a period from posted entries: income, expense, result, tax-relevant
        income and expense and the tax base, totals per category, month by month, the tax base with
        flat-rate expenses (40/60/80 %) for comparison, and how many drafts wait for confirmation.

        Args:
            book: Book UUID or name; the only active book when empty.
            year: The fiscal year starting in this year, e.g. 2026; the current one when empty.
            date_from, date_to: A custom period YYYY-MM-DD instead of the year.
        """
        _require_read(self.request)
        instance = _resolve_book(book)
        if date_from or date_to:
            start = _parse_date(date_from, "date_from")
            end = _parse_date(date_to, "date_to")
            default_start, default_end = services.fiscal_year(instance, services.fiscal_year_of(instance, date.today()))
            start, end = start or default_start, end or default_end
        else:
            start, end = services.fiscal_year(instance, year or services.fiscal_year_of(instance, date.today()))
        return _stringify(_run(services.report, instance, start, end))


class AccountingWriteToolset(MCPToolset):
    """Tools that add and change accounting entries."""

    def create_accounting_entry(
        self,
        direction: str,
        amount: str,
        entry_date: str = "",
        category: str = "",
        book: str = "",
        currency: str = "",
        rate: str = "",
        description: str = "",
        counterparty: str = "",
        document_number: str = "",
        payment_method: str = "bank",
        tax_relevant: bool | None = None,
        links: list[dict] | None = None,
        post: bool = True,
        metadata: dict | None = None,
    ) -> dict:
        """Add an income or expense entry. Any operation can be entered; link it to the intranet
        objects it is about (see list_accounting_link_targets): links is a list of
        {target, object_id} or {url, label}. A posted entry gets its number and counts in reports;
        post=False leaves a draft to confirm later.

        Args:
            direction: income or expense.
            amount: Amount as paid, e.g. "1500" ("-200" for a refund).
            entry_date: Day the money moved, YYYY-MM-DD (default today).
            category: Category id, code or name (see list_accounting_categories).
            book: Book UUID or name; the only active book when empty.
            currency: Currency of the amount; the book currency when empty.
            rate: Book-currency units per unit of the currency; today's rate when empty.
            description: What it is.
            counterparty: Who paid or was paid.
            document_number: Number of the source document (invoice, receipt).
            payment_method: bank, cash, card, offset or other.
            tax_relevant: Override whether it counts toward the tax base (the category decides when empty).
            links: [{target, object_id} | {url, label}].
            post: Post it now (default) or leave a draft.
            metadata: Optional free-form data, e.g. {"bank_transaction_id": "..."}.
        """
        _require_write(self.request)
        instance = _resolve_book(book)
        fields = {
            "date": _parse_date(entry_date, "entry_date") or date.today(),
            "direction": direction,
            "amount": amount,
            "currency": currency or instance.currency,
            "description": description,
            "counterparty": counterparty,
            "document_number": document_number,
            "payment_method": payment_method or "bank",
            "metadata": metadata or {},
        }
        if rate:
            fields["rate"] = rate
        if category:
            fields["category"] = _category_id(instance, direction, category)
        if tax_relevant is not None:
            fields["tax_relevant"] = tax_relevant
        entry = _run(
            services.create_entry, instance, links=links or [], post=post, user=_mcp_actor_user(self.request), **fields
        )
        return _entry_payload(entry)

    def update_accounting_entry(
        self,
        entry_id: str,
        amount: str = "",
        entry_date: str = "",
        category: str = "",
        currency: str = "",
        rate: str = "",
        description: str | None = None,
        counterparty: str | None = None,
        document_number: str | None = None,
        payment_method: str = "",
        tax_relevant: bool | None = None,
        add_links: list[dict] | None = None,
        remove_link_ids: list[int] | None = None,
    ) -> dict:
        """Change an entry; omitted arguments stay as they are. add_links adds links
        ({target, object_id} | {url, label}); remove_link_ids removes links by id.

        Args:
            entry_id: Entry UUID or number.
        """
        _require_write(self.request)
        entry = _resolve_entry(entry_id)
        fields = {}
        if amount:
            fields["amount"] = amount
        if entry_date:
            fields["date"] = _parse_date(entry_date, "entry_date")
        if category:
            fields["category"] = _category_id(entry.book, entry.direction, category)
        if currency:
            fields["currency"] = currency
        if rate:
            fields["rate"] = rate
        for key, value in (("description", description), ("counterparty", counterparty), ("document_number", document_number)):
            if value is not None:
                fields[key] = value
        if payment_method:
            fields["payment_method"] = payment_method
        if tax_relevant is not None:
            fields["tax_relevant"] = tax_relevant
        _run(services.update_entry, entry, links=add_links or [], remove_link_ids=remove_link_ids or [], **fields)
        return _entry_payload(entry)

    def post_accounting_entries(self, entry_ids: list[str]) -> dict:
        """Confirm draft entries: they get their numbers and start to count in reports.

        Args:
            entry_ids: UUIDs or numbers of the drafts.
        """
        _require_write(self.request)
        entries = [_resolve_entry(entry_id) for entry_id in entry_ids or []]
        posted = _run(services.post_entries, [entry for entry in entries if entry.status == EntryStatus.DRAFT])
        return {"posted": [entry.number for entry in posted]}

    def propose_accounting_entries(self, book: str = "", year: int = 0, date_from: str = "", date_to: str = "") -> dict:
        """Create draft entries for the sales payments (and refunds) and order expenses of a period
        that have no entry yet, e.g. those recorded before accounting was turned on. New payments
        and expenses get theirs automatically as the book is set up (sales_payments /
        order_expenses: off, propose, post). Confirm drafts with post_accounting_entries.

        Args:
            book: Book UUID or name; the only active book when empty.
            year: Fiscal year starting in this year; the current one when empty.
            date_from, date_to: A custom period YYYY-MM-DD instead of the year.
        """
        _require_write(self.request)
        instance = _resolve_book(book)
        if date_from or date_to:
            default_start, default_end = services.fiscal_year(instance, services.fiscal_year_of(instance, date.today()))
            start = _parse_date(date_from, "date_from") or default_start
            end = _parse_date(date_to, "date_to") or default_end
        else:
            start, end = services.fiscal_year(instance, year or services.fiscal_year_of(instance, date.today()))
        return _run(proposals.propose_missing, instance, start, end)

    def add_accounting_entry_comment(self, entry_id: str, text: str) -> dict:
        """Write a comment to an entry (Markdown), e.g. why it is or is not tax-relevant or what is
        still missing. Files (a PDF receipt) are attached in the intranet's entry dialog.

        Args:
            entry_id: Entry UUID or number.
            text: The comment.
        """
        _require_write(self.request)
        entry = _resolve_entry(entry_id)
        _run(services.add_comment, entry, text, _mcp_actor_user(self.request))
        return services.entry_comments(entry)

    def delete_accounting_entry(self, entry_id: str) -> dict:
        """Delete an entry entered by mistake.

        Args:
            entry_id: Entry UUID or number.
        """
        _require_write(self.request)
        entry = _resolve_entry(entry_id)
        number = entry.number
        _run(services.delete_entry, entry)
        return {"deleted": number or str(entry_id)}
