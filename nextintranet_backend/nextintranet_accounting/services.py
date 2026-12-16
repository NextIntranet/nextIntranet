"""Books, entries, links and reports of the accounting module."""
import datetime
from decimal import Decimal

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Count, Q, Sum
from django.db.models.functions import TruncMonth

from nextintranet_invoicing.calc import money, to_decimal
from nextintranet_invoicing.services import (
    base_currency, currency_rates, next_number, number_prefix, validate_currency, validate_number_format,
)

from . import links as link_registry
from .models import Book, BookMode, Category, Direction, Entry, EntryLink, EntrySource, EntryStatus

# The usual columns of the Czech book of income and expenses: (code, name, tax relevant).
DEFAULT_CATEGORIES = {
    Direction.INCOME: [
        ("sales", "Prodej zboží a služeb", True),
        ("other_income", "Ostatní příjmy", True),
        ("non_tax_income", "Příjmy nezahrnované do základu daně (úvěr, vklad)", False),
    ],
    Direction.EXPENSE: [
        ("goods", "Zboží", True),
        ("material", "Materiál", True),
        ("services", "Služby", True),
        ("travel", "Cestovné", True),
        ("wages", "Mzdy", True),
        ("insurance", "Sociální a zdravotní pojištění", True),
        ("overheads", "Provozní režie", True),
        ("assets", "Pořízení majetku (odpisuje se)", False),
        ("non_tax_expense", "Výdaje nezahrnované do základu daně (splátka úvěru, výběr)", False),
    ],
}

# Flat-rate expense percentages of income a sole trader can claim instead of actual expenses.
FLAT_RATES = (40, 60, 80)


# -- books ----------------------------------------------------------------

@transaction.atomic
def create_book(seller, *, name: str = "", mode: str = BookMode.TAX_RECORDS, **fields) -> Book:
    """A book with the default categories."""
    if mode == BookMode.DOUBLE_ENTRY:
        raise ValidationError("Double-entry accounting is not available yet; keep tax records for now.")
    for key in ("income_number_format", "expense_number_format"):
        if key in fields:
            fields[key] = validate_number_format(fields[key])
    book = Book.objects.create(
        seller=seller,
        name=name or seller.name,
        mode=mode,
        # The base currency of Settings → Currencies, the one the reports are kept in.
        currency=validate_currency(fields.pop("currency", None) or base_currency()),
        is_vat_payer=fields.pop("is_vat_payer", seller.is_vat_payer),
        **fields,
    )
    rows = []
    for direction, categories in DEFAULT_CATEGORIES.items():
        for position, (code, label, relevant) in enumerate(categories, start=1):
            rows.append(Category(book=book, direction=direction, code=code, name=label, tax_relevant=relevant, position=position))
    Category.objects.bulk_create(rows)
    return book


@transaction.atomic
def set_book_currency(book: Book, code: str) -> Book:
    """Change the currency a book is kept in. Only while nothing is posted: posted amounts were
    converted at the rates of their day. Drafts are converted again at today's rates."""
    code = validate_currency(code)
    if code == book.currency:
        return book
    if book.entries.filter(status=EntryStatus.POSTED).exists():
        raise ValidationError("The book has posted entries; its currency can no longer change.")
    book.currency = code
    book.save(update_fields=["currency"])
    for entry in book.entries.select_for_update():
        entry.book = book
        entry.rate = _rate(book, entry.currency)
        entry.amount_base = money(entry.amount * entry.rate)
        entry.save(update_fields=["rate", "amount_base", "updated_at"])
    return book


def fiscal_year(book: Book, year: int) -> tuple[datetime.date, datetime.date]:
    """First and last day of the fiscal year that starts in `year`."""
    start = datetime.date(year, book.fiscal_year_start or 1, 1)
    end_year, end_month = (year, 12) if start.month == 1 else (year + 1, start.month - 1)
    next_month = datetime.date(end_year + (end_month == 12), end_month % 12 + 1, 1)
    return start, next_month - datetime.timedelta(days=1)


def fiscal_year_of(book: Book, day: datetime.date) -> int:
    return day.year if day.month >= (book.fiscal_year_start or 1) else day.year - 1


# -- entries --------------------------------------------------------------

ENTRY_FIELDS = (
    "date", "direction", "category", "amount", "currency", "rate", "vat_rate", "vat_base", "vat_amount",
    "tax_relevant", "payment_method", "counterparty", "description", "document_number", "metadata",
)


def _rate(book: Book, currency: str, rate=None) -> Decimal:
    """Book-currency units per one unit of `currency`: the given rate, else today's from Settings → Currencies."""
    if currency == book.currency:
        return Decimal(1)
    if rate not in (None, ""):
        value = to_decimal(rate)
        if value <= 0:
            raise ValidationError("The exchange rate must be more than zero.")
        return value
    rates = currency_rates()
    source, target = rates.get(currency), rates.get(book.currency)
    if not source or not target:
        raise ValidationError(f"No exchange rate for {currency}; enter the rate used.")
    return (source / target).quantize(Decimal("0.000001"))


def _category(book: Book, direction: str, value) -> Category | None:
    if value in (None, ""):
        return None
    category = value if isinstance(value, Category) else book.categories.filter(pk=value).first()
    if category is None or category.book_id != book.pk:
        raise ValidationError("The category does not belong to this book.")
    if category.direction != direction:
        raise ValidationError(f"{category.name} is a {category.get_direction_display().lower()} category.")
    return category


def _apply(entry: Entry, fields: dict) -> None:
    book = entry.book
    unknown = set(fields) - set(ENTRY_FIELDS)
    if unknown:
        raise ValidationError(f"Unknown entry fields: {', '.join(sorted(unknown))}.")
    for key, value in fields.items():
        if key == "category":
            continue
        if key in ("amount", "vat_base", "vat_amount"):
            value = None if value in (None, "") else money(value)
        if key == "currency":
            value = validate_currency(value or book.currency)
        setattr(entry, key, value)
    if entry.direction not in Direction.values:
        raise ValidationError("The direction is income or expense.")
    if entry.amount is None or entry.amount == 0:
        raise ValidationError("Enter an amount other than zero; a refund is negative.")
    if "category" in fields or entry.category_id is None:
        entry.category = _category(book, entry.direction, fields.get("category", entry.category_id))
    elif entry.category and entry.category.direction != entry.direction:
        raise ValidationError("The category does not match the direction; pick another one.")
    if "tax_relevant" not in fields and ("category" in fields or entry._state.adding):
        entry.tax_relevant = entry.category.tax_relevant if entry.category else True
    entry.currency = entry.currency or book.currency
    entry.rate = _rate(book, entry.currency, fields.get("rate"))
    entry.amount_base = money(entry.amount * entry.rate)
    if not book.is_vat_payer:
        entry.vat_rate = entry.vat_base = entry.vat_amount = None


def _number(entry: Entry) -> str:
    book = entry.book
    number_format = book.income_number_format if entry.direction == Direction.INCOME else book.expense_number_format
    taken = Entry.objects.filter(
        book=book, number__startswith=number_prefix(number_format, entry.date)
    ).exclude(number="").values_list("number", flat=True)
    return next_number(number_format, entry.date, taken)


def set_links(entry: Entry, links=(), remove_ids=()) -> None:
    """Add links: {target, object_id} for an intranet object, or {url, label} for an outside one."""
    last = entry.links.order_by("-position").first()
    position = last.position if last else 0
    existing = {(link.target, link.object_id, link.url) for link in entry.links.all()}
    for raw in links or ():
        if not isinstance(raw, dict):
            raise ValidationError("A link is {target, object_id} or {url, label}.")
        target = (raw.get("target") or "").strip()
        if raw.get("url") and target in ("", link_registry.URL_TARGET):
            url = str(raw["url"]).strip()
            if not url.startswith(("http://", "https://")):
                raise ValidationError("An outside link must start with http:// or https://.")
            key = (link_registry.URL_TARGET, "", url)
            if key in existing:
                continue
            position += 1
            EntryLink.objects.create(
                entry=entry, target=link_registry.URL_TARGET, url=url, label=str(raw.get("label") or url)[:255],
                position=position,
            )
            existing.add(key)
            continue
        registered = link_registry.get_link_target(target)
        if registered is None:
            keys = ", ".join(t.key for t in link_registry.link_targets())
            raise ValidationError(f"Unknown link target '{target}'. Targets: {keys}, or url.")
        obj = link_registry.resolve(target, raw.get("object_id"))
        if obj is None:
            raise ValidationError(f"{registered.title} '{raw.get('object_id')}' not found.")
        key = (target, str(obj.pk), "")
        if key in existing:
            continue
        position += 1
        EntryLink.objects.create(
            entry=entry, target=target, object_id=str(obj.pk), label=registered.label(obj)[:255], position=position
        )
        existing.add(key)
    if remove_ids:
        entry.links.filter(pk__in=list(remove_ids)).delete()


@transaction.atomic
def create_entry(book: Book, *, links=(), post: bool = True, source: str = EntrySource.MANUAL, user=None, **fields) -> Entry:
    """A new entry. Posted (numbered, counted) unless `post` is false, which leaves a draft."""
    if not book.is_active:
        raise ValidationError("The book is closed.")
    entry = Entry(book=book, source=source, created_by=user, status=EntryStatus.DRAFT)
    fields.setdefault("currency", book.currency)
    _apply(entry, fields)
    if post:
        entry.status = EntryStatus.POSTED
        entry.number = _number(entry)
    entry.save()
    set_links(entry, links)
    return entry


@transaction.atomic
def update_entry(entry: Entry, *, links=None, remove_link_ids=(), **fields) -> Entry:
    entry = Entry.objects.select_for_update().select_related("book").get(pk=entry.pk)
    if fields:
        _apply(entry, fields)
        entry.save()
    if links or remove_link_ids:
        set_links(entry, links or (), remove_link_ids)
    return entry


@transaction.atomic
def post_entries(entries) -> list[Entry]:
    """Confirm drafts: they get their numbers and start to count."""
    posted = []
    for entry in sorted(entries, key=lambda item: (item.date, item.created_at)):
        entry = Entry.objects.select_for_update().select_related("book").get(pk=entry.pk)
        if entry.status != EntryStatus.DRAFT:
            continue
        if entry.category_id is None:
            raise ValidationError(f"Pick a category for the entry of {entry.date:%d.%m.%Y} before posting it.")
        entry.status = EntryStatus.POSTED
        entry.number = _number(entry)
        entry.save(update_fields=["status", "number", "updated_at"])
        posted.append(entry)
    return posted


def delete_entry(entry: Entry) -> None:
    entry.delete()


def with_counts(queryset):
    """Entries with how many files are attached and comments written (notes registry)."""
    from django.contrib.contenttypes.models import ContentType
    from django.db.models import Count, IntegerField, OuterRef, Subquery
    from django.db.models.functions import Cast, Coalesce

    from nextintranet_backend.models.note import Attachment, Note

    content_type = ContentType.objects.get_for_model(Entry)

    def counted(model):
        rows = (
            model.objects.filter(content_type=content_type, object_id=Cast(OuterRef("pk"), models_char()))
            .order_by().values("object_id").annotate(total=Count("id")).values("total")
        )
        return Coalesce(Subquery(rows, output_field=IntegerField()), 0)

    return queryset.annotate(attachments_count=counted(Attachment), comments_count=counted(Note))


def models_char():
    from django.db.models import CharField

    return CharField()


def entry_comments(entry: Entry) -> dict:
    """The comments and attached files of an entry."""
    from django.contrib.contenttypes.models import ContentType

    from nextintranet_backend.models.note import Attachment, Note

    content_type = ContentType.objects.get_for_model(Entry)
    notes = Note.objects.filter(content_type=content_type, object_id=str(entry.pk)).select_related("author").order_by("created_at")
    files = Attachment.objects.filter(content_type=content_type, object_id=str(entry.pk)).order_by("created_at")
    return {
        "comments": [
            {"id": str(note.pk), "author": (note.author.get_full_name() or note.author.get_username()) if note.author else "",
             "body": note.body, "created_at": note.created_at.isoformat()}
            for note in notes
        ],
        "attachments": [
            {"id": str(item.pk), "name": item.original_name, "caption": item.caption, "mime_type": item.mime_type,
             "size": item.size, "url": item.file.url if item.file else ""}
            for item in files
        ],
    }


def add_comment(entry: Entry, body: str, user=None):
    from django.contrib.contenttypes.models import ContentType

    from nextintranet_backend.models.note import Note

    text = (body or "").strip()
    if not text:
        raise ValidationError("The comment is empty.")
    return Note.objects.create(
        content_type=ContentType.objects.get_for_model(Entry), object_id=str(entry.pk), author=user, body=text
    )


def linked_entries(target: str, object_id) -> list[Entry]:
    """The entries that point at an intranet object (for its "Accounting" card)."""
    return list(
        Entry.objects.filter(links__target=target, links__object_id=str(object_id)).select_related("book", "category").distinct()
    )


# -- reports --------------------------------------------------------------

def report(book: Book, date_from: datetime.date, date_to: datetime.date) -> dict:
    """Posted entries of a period: totals, tax base, by category and by month, flat-rate comparison."""
    if date_from > date_to:
        raise ValidationError("The period ends before it starts.")
    posted = Entry.objects.filter(book=book, status=EntryStatus.POSTED, date__gte=date_from, date__lte=date_to)

    def total(queryset) -> Decimal:
        return money(queryset.aggregate(total=Sum("amount_base"))["total"] or 0)

    income = posted.filter(direction=Direction.INCOME)
    expense = posted.filter(direction=Direction.EXPENSE)
    tax_income = total(income.filter(tax_relevant=True))
    tax_expense = total(expense.filter(tax_relevant=True))

    categories = []
    rows = posted.values("direction", "category_id", "category__name", "category__code").annotate(
        total=Sum("amount_base"), count=Count("id")
    )
    by_category = {(row["direction"], row["category_id"]): row for row in rows}
    for category in book.categories.all():
        row = by_category.pop((category.direction, category.id), None)
        if row is None and not category.is_active:
            continue
        categories.append({
            "id": category.id, "direction": category.direction, "name": category.name, "code": category.code,
            "tax_relevant": category.tax_relevant,
            "total": money(row["total"]) if row else Decimal("0.00"), "count": row["count"] if row else 0,
        })
    for (direction, _category_id), row in by_category.items():  # entries without a category
        categories.append({
            "id": None, "direction": direction, "name": "Uncategorized", "code": "", "tax_relevant": True,
            "total": money(row["total"]), "count": row["count"],
        })

    months = {}
    for row in posted.annotate(month=TruncMonth("date")).values("month", "direction").annotate(total=Sum("amount_base")):
        key = row["month"].strftime("%Y-%m")
        months.setdefault(key, {"month": key, "income": Decimal("0.00"), "expense": Decimal("0.00")})
        months[key][row["direction"]] = money(row["total"])

    flat = [
        {"percent": rate, "expense": money(tax_income * rate / 100), "tax_base": money(tax_income - tax_income * rate / 100)}
        for rate in FLAT_RATES
    ]
    drafts = Entry.objects.filter(book=book, status=EntryStatus.DRAFT, date__gte=date_from, date__lte=date_to)
    return {
        "book": str(book.pk),
        "currency": book.currency,
        "date_from": date_from,
        "date_to": date_to,
        "income": total(income),
        "expense": total(expense),
        "result": total(income) - total(expense),
        "tax_income": tax_income,
        "tax_expense": tax_expense,
        "tax_base": tax_income - tax_expense,
        "flat_rate": flat,
        "categories": categories,
        "months": sorted(months.values(), key=lambda row: row["month"]),
        "entries": posted.count(),
        "drafts": drafts.count(),
        "without_links": posted.filter(~Q(links__isnull=False)).count(),
    }
