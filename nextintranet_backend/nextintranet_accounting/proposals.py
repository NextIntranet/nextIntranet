"""Entries proposed from what happens in sales: recorded payments and order expenses.

Tax records count money when it moves, so a recorded sales payment (or refund) becomes an income
entry and an order expense an expense entry, linked to the payment, its document, the order and
the customer. Each book says per source whether that is a draft to confirm, a posted entry, or
nothing. A draft follows later changes of its source; a posted entry is the user's record and is
never changed or deleted behind their back — it is only flagged in its metadata.
"""
import datetime
import logging

from django.core.exceptions import ValidationError
from django.db import transaction

from . import services
from .models import Book, BookMode, Direction, Entry, EntrySource, EntryStatus, PaymentMethod, ProposalMode
from .permissions import accounting_enabled

log = logging.getLogger(__name__)

PAYMENT_TARGET = "invoicing.payment"
EXPENSE_KEY = "order_expense_id"


def book_for_seller(seller_id) -> Book | None:
    """The active tax-records book of a seller."""
    return Book.objects.filter(seller_id=seller_id, is_active=True, mode=BookMode.TAX_RECORDS).order_by("-is_default").first()


def default_book() -> Book | None:
    """The book for entries without a seller (purchases): the default one, else the only active one."""
    books = Book.objects.filter(is_active=True, mode=BookMode.TAX_RECORDS)
    return books.filter(is_default=True).first() or (books.first() if books.count() == 1 else None)


def _category_id(book: Book, direction: str, code: str):
    category = book.categories.filter(direction=direction, code=code, is_active=True).first()
    return category.id if category else None


def _create(book: Book, mode: str, links, **fields) -> Entry | None:
    """Create the proposed entry; a posted one needs a category, otherwise it stays a draft."""
    post = mode == ProposalMode.POST and fields.get("category") is not None
    try:
        return services.create_entry(book, links=links, post=post, **fields)
    except ValidationError as exc:
        # E.g. no exchange rate for the currency: the payment is recorded anyway; the entry can
        # be added later with "Propose entries" once the rate is known.
        log.warning("No accounting entry proposed: %s", "; ".join(exc.messages))
        return None


def _flag(entry: Entry, key: str) -> None:
    entry.metadata = {**(entry.metadata or {}), key: True}
    entry.save(update_fields=["metadata", "updated_at"])


# -- sales payments -------------------------------------------------------

def _payment_entry(payment_id) -> Entry | None:
    return Entry.objects.filter(
        source=EntrySource.SALES_PAYMENT, links__target=PAYMENT_TARGET, links__object_id=str(payment_id)
    ).first()


def _payment_fields(book: Book, payment) -> dict:
    order = payment.order
    document = payment.document
    method = order.payment_method
    what = f"{document.get_doc_type_display()} {document.number}" if document else f"order {order.number}"
    return {
        "date": payment.date,
        "direction": Direction.INCOME,
        "amount": payment.amount,
        "currency": order.currency,
        "category": _category_id(book, Direction.INCOME, "sales"),
        "counterparty": order.customer.name,
        "description": ("Refund of " if payment.amount < 0 else "Payment of ") + what,
        "document_number": document.number if document else order.number,
        "payment_method": PaymentMethod.BANK if (method is None or method.is_transfer) else PaymentMethod.OTHER,
    }


def _payment_links(payment) -> list[dict]:
    order = payment.order
    links = [{"target": PAYMENT_TARGET, "object_id": payment.id}]
    if payment.document_id:
        links.append({"target": "invoicing.document", "object_id": str(payment.document_id)})
    links += [
        {"target": "invoicing.order", "object_id": str(order.pk)},
        {"target": "invoicing.customer", "object_id": str(order.customer_id)},
    ]
    return links


@transaction.atomic
def sync_sales_payment(payment) -> Entry | None:
    """Propose (or update the proposed) income entry of a sales payment."""
    if not accounting_enabled():
        return None
    existing = _payment_entry(payment.pk)
    book = existing.book if existing else book_for_seller(payment.order.seller_id)
    if book is None or (existing is None and book.sales_payments == ProposalMode.OFF):
        return existing
    fields = _payment_fields(book, payment)
    if existing is None:
        return _create(book, book.sales_payments, _payment_links(payment), source=EntrySource.SALES_PAYMENT, **fields)
    if existing.status == EntryStatus.DRAFT:
        fields.pop("category")  # the user may have picked another one
        return services.update_entry(existing, **fields)
    if existing.amount != payment.amount or existing.date != payment.date:
        _flag(existing, "source_changed")
    return existing


def drop_sales_payment(payment_id) -> None:
    """The payment was taken back: its draft goes away, a posted entry is flagged for review."""
    entry = _payment_entry(payment_id)
    if entry is None:
        return
    if entry.status == EntryStatus.DRAFT:
        entry.delete()
    else:
        _flag(entry, "source_removed")


# -- order expenses -------------------------------------------------------

def _expense_entry(expense_id) -> Entry | None:
    return Entry.objects.filter(source=EntrySource.ORDER_EXPENSE, **{f"metadata__{EXPENSE_KEY}": expense_id}).first()


def _expense_fields(book: Book, expense) -> dict:
    order = expense.order
    return {
        "date": expense.date,
        "direction": Direction.EXPENSE,
        "amount": expense.amount,
        "currency": order.currency,
        "category": _category_id(book, Direction.EXPENSE, "services"),
        "counterparty": expense.supplier,
        "description": f"{expense.description} (order {order.number})",
        "metadata": {EXPENSE_KEY: expense.pk},
    }


@transaction.atomic
def sync_order_expense(expense) -> Entry | None:
    """Propose (or update the proposed) expense entry of an order expense."""
    if not accounting_enabled():
        return None
    existing = _expense_entry(expense.pk)
    book = existing.book if existing else book_for_seller(expense.order.seller_id)
    if book is None or (existing is None and book.order_expenses == ProposalMode.OFF):
        return existing
    fields = _expense_fields(book, expense)
    if existing is None:
        links = [{"target": "invoicing.order", "object_id": str(expense.order_id)}]
        return _create(book, book.order_expenses, links, source=EntrySource.ORDER_EXPENSE, **fields)
    if existing.status == EntryStatus.DRAFT:
        fields.pop("category")
        fields["metadata"] = {**(existing.metadata or {}), **fields["metadata"]}
        return services.update_entry(existing, **fields)
    if existing.amount != expense.amount or existing.date != expense.date:
        _flag(existing, "source_changed")
    return existing


def drop_order_expense(expense_id) -> None:
    entry = _expense_entry(expense_id)
    if entry is None:
        return
    if entry.status == EntryStatus.DRAFT:
        entry.delete()
    else:
        _flag(entry, "source_removed")


# -- catching up ----------------------------------------------------------

def propose_missing(book: Book, date_from: datetime.date, date_to: datetime.date) -> dict:
    """Drafts for the sales payments and order expenses of the period that have no entry yet,
    e.g. those recorded before the module was turned on. Always drafts, whatever the book says."""
    from nextintranet_invoicing.models import DocumentPayment, OrderExpense

    created = {"sales_payments": 0, "order_expenses": 0}
    payments = DocumentPayment.objects.filter(
        order__seller_id=book.seller_id, date__gte=date_from, date__lte=date_to
    ).select_related("order__customer", "order__payment_method", "document")
    for payment in payments:
        if _payment_entry(payment.pk) is None and _create(
            book, ProposalMode.PROPOSE, _payment_links(payment), source=EntrySource.SALES_PAYMENT,
            **_payment_fields(book, payment),
        ):
            created["sales_payments"] += 1
    expenses = OrderExpense.objects.filter(order__seller_id=book.seller_id, date__gte=date_from, date__lte=date_to)
    for expense in expenses.select_related("order"):
        if _expense_entry(expense.pk) is None and _create(
            book, ProposalMode.PROPOSE, [{"target": "invoicing.order", "object_id": str(expense.order_id)}],
            source=EntrySource.ORDER_EXPENSE, **_expense_fields(book, expense),
        ):
            created["order_expenses"] += 1
    return created
