"""Order and document workflow: numbering, snapshots, issuing, payments."""
import datetime
import re
from decimal import Decimal

from django.contrib.contenttypes.models import ContentType
from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from nextintranet_warehouse.models.currency import Currency

from .calc import compute_totals, line_net, money, to_decimal
from .models import (
    DocumentPayment,
    CatalogItem,
    Customer,
    DocumentStatus,
    DocumentType,
    NumberSeries,
    Order,
    OrderDocument,
    OrderItem,
    OrderItemExtra,
    OrderStatus,
    PaymentMethod,
    Seller,
    SellerBankAccount,
)

NUMBER_TOKEN = re.compile(r"\{(year|yy|mm|order|seq(?::0?\d+d)?)\}")
QUOTE_VALIDITY_DAYS = 30
PAYABLE_TYPES = (DocumentType.PROFORMA, DocumentType.INVOICE)

SELLER_SNAPSHOT_FIELDS = (
    "name", "street", "city", "zip_code", "country", "company_id", "vat_id", "is_vat_payer",
    "register_note", "email", "phone", "website", "document_footer",
)
CUSTOMER_SNAPSHOT_FIELDS = (
    "name", "contact_person", "street", "city", "zip_code", "country", "company_id", "vat_id",
    "email", "phone",
)


def validate_number_format(value: str, *, document: bool = False) -> str:
    """A number format is text with {year}, {yy}, {mm} and {seq} / {seq:02d} tokens.

    Document formats may use {order} (the order's number) instead of a sequence of their own.
    """
    value = (value or "").strip()
    if not value:
        raise ValidationError("Number format cannot be empty.")
    leftover = NUMBER_TOKEN.sub("", value)
    if "{" in leftover or "}" in leftover:
        raise ValidationError("Use only {year}, {yy}, {mm}, {seq} or {seq:02d}, and {order} for documents.")
    tokens = NUMBER_TOKEN.findall(value)
    has_seq = any(token.startswith("seq") for token in tokens)
    if "order" in tokens and not document:
        raise ValidationError("{order} can be used only in document formats.")
    if not has_seq and "order" not in tokens:
        raise ValidationError(
            "Number format must contain {seq}" + (" or {order}." if document else " (e.g. AM-{yy}{mm}{seq:02d}).")
        )
    return value


# -- numbering ----------------------------------------------------------

def _format_parts(number_format: str):
    """(literal text, token after it or None) pairs covering the whole format."""
    position = 0
    for match in NUMBER_TOKEN.finditer(number_format):
        yield number_format[position:match.start()], match.group(1)
        position = match.end()
    yield number_format[position:], None


def _date_values(day: datetime.date, order_number: str = "") -> dict:
    return {
        "year": str(day.year),
        "yy": f"{day.year % 100:02d}",
        "mm": f"{day.month:02d}",
        "order": order_number,
    }


def number_prefix(number_format: str, day: datetime.date, order_number: str = "") -> str:
    """The fixed start of every number the format gives on that day (up to the sequence)."""
    values = _date_values(day, order_number)
    prefix = ""
    for literal, token in _format_parts(number_format):
        prefix += literal
        if token is None or token.startswith("seq"):
            break
        prefix += values[token]
    return prefix


def next_number(number_format: str, day: datetime.date, taken, order_number: str = "") -> str:
    """The next free number of a format, given the numbers already in use.

    The sequence continues from the highest number that differs only in its sequence, so
    it restarts by itself with a new year or month when the format contains them. A format
    without a sequence ("{order}P") gives one number; a repeat gets "-2", "-3", ...
    """
    values = _date_values(day, order_number)
    taken = set(taken)
    pattern, has_seq = "", False
    for literal, token in _format_parts(number_format):
        pattern += re.escape(literal)
        if token is None:
            continue
        if token.startswith("seq"):
            pattern += r"(\d+)"
            has_seq = True
        else:
            pattern += re.escape(values[token])

    if not has_seq:
        base = number_format.format(**values)
        candidate, repeat = base, 1
        while candidate in taken:
            repeat += 1
            candidate = f"{base}-{repeat}"
        return candidate

    highest = 0
    for number in taken:
        match = re.fullmatch(pattern, number)
        if match:
            highest = max(highest, int(match.group(1)))
    return number_format.format(seq=highest + 1, **values)


def order_series(order: Order) -> NumberSeries:
    """The order's series; an unsaved one with the built-in formats when it has none."""
    return order.series or NumberSeries()


def default_series(seller: Seller | None = None) -> NumberSeries | None:
    """The series a new order gets: the one this seller used last, else the default one."""
    if seller is not None:
        last = Order.objects.filter(seller=seller, series__is_active=True).order_by("-created_at").first()
        if last:
            return last.series
    active = NumberSeries.objects.filter(is_active=True)
    return active.filter(is_default=True).first() or active.first()


def next_order_number(series: NumberSeries | None = None, today: datetime.date | None = None) -> str:
    today = today or timezone.localdate()
    number_format = (series or NumberSeries()).order_format
    taken = Order.objects.filter(number__startswith=number_prefix(number_format, today)).values_list(
        "number", flat=True
    )
    return next_number(number_format, today, taken)


def suggest_document_number(order: Order, doc_type: str, issue_date: datetime.date) -> str:
    """The next number of the order's series for this kind of document.

    An order has one quote number: a later quote of the same order is a new version of
    the first one and adds "-2", "-3", ... to its number instead of taking the next one.
    """
    if doc_type == DocumentType.QUOTE:
        first = order.documents.filter(doc_type=DocumentType.QUOTE).order_by("created_at", "issue_date").first()
        if first is not None:
            taken = set(
                OrderDocument.objects.filter(
                    seller=order.seller, doc_type=doc_type, number__startswith=first.number
                ).values_list("number", flat=True)
            )
            version = 2
            while f"{first.number}-{version}" in taken:
                version += 1
            return f"{first.number}-{version}"
    number_format = getattr(order_series(order), f"{doc_type}_format")
    taken = OrderDocument.objects.filter(
        seller=order.seller,
        doc_type=doc_type,
        number__startswith=number_prefix(number_format, issue_date, order.number),
    ).values_list("number", flat=True)
    return next_number(number_format, issue_date, taken, order.number)


def variable_symbol_for(number: str) -> str:
    return re.sub(r"\D", "", number or "")[-10:]


# -- orders -------------------------------------------------------------

def default_seller() -> Seller | None:
    active = Seller.objects.filter(is_active=True)
    return active.filter(is_default=True).first() or active.first()


def create_order(
    *,
    customer: Customer,
    seller: Seller | None = None,
    series: NumberSeries | None = None,
    number: str = "",
    user=None,
    **fields,
) -> Order:
    seller = seller or default_seller()
    if seller is None:
        raise ValidationError("Create a seller profile first.")
    series = series or default_series(seller)
    fields.setdefault("currency", seller.default_currency)
    # Whoever creates the order looks after it, unless told otherwise.
    if fields.get("responsible") is None:
        fields["responsible"] = user
    if fields.get("payment_method") is None:
        fields["payment_method"] = default_payment_method()
    with transaction.atomic():
        number = (number or "").strip() or next_order_number(series)
        if Order.objects.filter(number=number).exists():
            raise ValidationError(f"Order number {number} is already used.")
        return Order.objects.create(
            number=number, customer=customer, seller=seller, series=series, created_by=user, **fields
        )


# -- payment methods ----------------------------------------------------
# Used when no method is set up at all, and for documents issued before methods existed.
BUILTIN_PAYMENT_METHOD = {"name": "Bankovním převodem", "name_en": "Bank transfer", "is_transfer": True}


def default_payment_method() -> PaymentMethod | None:
    return PaymentMethod.objects.filter(is_active=True).order_by("-is_default", "position", "id").first()


def find_payment_method(text: str) -> PaymentMethod:
    """A payment method by its id or by its Czech or English name ("transfer" is any bank transfer)."""
    text = (text or "").strip()
    methods = PaymentMethod.objects.filter(is_active=True)
    found = None
    if text.isdigit():
        found = methods.filter(pk=int(text)).first()
    found = found or methods.filter(name__iexact=text).first() or methods.filter(name_en__iexact=text).first()
    if found is None and text.lower() == "transfer":
        found = methods.filter(is_transfer=True).first()
    if found is None:
        known = ", ".join(method.name_en or method.name for method in methods) or "none is set up"
        raise ValidationError(f"Unknown payment method '{text}'. Use one of: {known}.")
    return found


def payment_method_snapshot(method) -> dict:
    """What a document keeps of its payment method. `method` may already be such a copy."""
    if isinstance(method, dict):
        return {key: method.get(key, default) for key, default in BUILTIN_PAYMENT_METHOD.items()}
    if method is None:
        return dict(BUILTIN_PAYMENT_METHOD)
    return {"name": method.name, "name_en": method.name_en, "is_transfer": method.is_transfer}


def delete_order_notes(order: Order):
    """Remove the notes and files attached to an order; generic relations do not cascade."""
    from nextintranet_backend.models import Attachment, Note

    target = {"content_type": ContentType.objects.get_for_model(Order), "object_id": str(order.pk)}
    for attachment in Attachment.objects.filter(**target):
        attachment.file.delete(save=False)
        attachment.delete()
    Note.objects.filter(**target).delete()


def ensure_order_editable(order: Order):
    if not order.is_editable:
        raise ValidationError(
            f"Order is {order.get_status_display().lower()}; change its status back to edit items."
        )


# -- currencies ---------------------------------------------------------
# Currencies and their rates are the installation-wide list in Settings → Currencies,
# shared with purchases. Warehouse prices and unit costs are in the base currency.

def base_currency() -> str:
    base = Currency.objects.filter(is_base=True).first()
    return base.code if base else "CZK"


def currency_rates() -> dict[str, Decimal]:
    """Value of one unit of each known currency in the base currency."""
    return {currency.code: currency.rate_to_base for currency in Currency.objects.all()}


def validate_currency(code: str) -> str:
    code = (code or "").strip().upper()
    known = set(currency_rates())
    if known and code not in known:
        raise ValidationError(f"Unknown currency {code}. Add it in Settings → Currencies first.")
    return code


def convert_amount(amount, source: str, target: str, rates: dict | None = None) -> Decimal | None:
    """`amount` of `source` currency in `target` currency; None when a rate is missing."""
    if amount is None:
        return None
    amount = to_decimal(amount)
    if source == target:
        return amount
    rates = currency_rates() if rates is None else rates
    if not rates.get(source) or not rates.get(target):
        return None
    return money(amount * rates[source] / rates[target])


def price_in_currency(prices: dict | None, currency: str, rates: dict | None = None) -> tuple[Decimal, bool]:
    """A price list price in `currency` and whether it had to be converted.

    A price entered for that currency wins. Otherwise the base-currency price (or, without
    one, any other) is converted by the exchange rate.
    """
    prices = prices or {}
    if prices.get(currency) not in (None, ""):
        return to_decimal(prices[currency]), False
    base = base_currency()
    for source in [base, *sorted(code for code in prices if code != base)]:
        if prices.get(source) in (None, ""):
            continue
        converted = convert_amount(prices[source], source, currency, rates)
        if converted is not None:
            return converted, True
    return Decimal(0), False


def component_item_defaults(component, seller: Seller, currency: str) -> dict:
    """Prefill for an item picked from the warehouse; its prices are in the base currency."""
    unit_cost = component.last_purchase_price()
    if unit_cost is None:
        unit_cost = component.internal_price
    base, rates = base_currency(), currency_rates()

    def in_order_currency(value):
        if value is None:
            return None
        converted = convert_amount(Decimal(str(value)), base, currency, rates)
        return converted if converted is not None else Decimal(str(value))

    return {
        "name": component.name,
        "unit_price": in_order_currency(component.selling_price or 0),
        "unit_cost": in_order_currency(unit_cost),
        "unit": "" if component.unit_type == "float" else "ks",
        "vat_rate": seller.default_vat_rate if seller.is_vat_payer else Decimal(0),
    }


def option_prices_by_id(raw) -> dict:
    """Option prices a caller typed over the price list ones: {option id: price}."""
    if not raw:
        return {}
    if not isinstance(raw, dict):
        raise ValidationError("Option prices are given as {option id: price}.")
    prices = {}
    for option_id, price in raw.items():
        try:
            value = Decimal(str(price).strip())
        except ArithmeticError:
            raise ValidationError(f"The price of option {option_id} is not a number.")
        if not value.is_finite() or value < 0:
            raise ValidationError(f"The price of option {option_id} must be zero or more.")
        prices[str(option_id)] = value
    return prices


def catalog_item_defaults(
    item: CatalogItem, seller: Seller, currency: str, option_ids=(), option_prices=None
) -> tuple[dict, list[dict]]:
    """Prefill for an item picked from the price list, priced in the order's currency.

    The price list is a template: the line copies the item and keeps its price list price
    (`list_price`) only to show a deviation in the UI. Every ticked option becomes a
    sub-item of the line, priced by the price list or by `option_prices`. Returns the line
    fields and the sub-item fields.
    """
    if not seller.is_vat_payer:
        vat_rate = Decimal(0)
    else:
        vat_rate = item.vat_rate if item.vat_rate is not None else seller.default_vat_rate
    wanted = {str(option_id) for option_id in option_ids or ()}
    options = [option for option in item.options.all() if str(option.id) in wanted]
    if len(options) != len(wanted):
        raise ValidationError("An option does not belong to this price list item.")

    rates = currency_rates()
    typed = option_prices_by_id(option_prices)
    unit_price, _converted = price_in_currency(item.prices, currency, rates)
    extras = []
    for position, option in enumerate(options, start=1):
        listed = price_in_currency(option.prices, currency, rates)[0]
        price = typed.get(str(option.id))
        extras.append({
            "option": option,
            "name": option.name,
            "unit_price": listed if price is None else price,
            "list_price": listed,
            "position": position,
        })
    unit_cost = convert_amount(item.unit_cost, base_currency(), currency, rates)
    fields = {
        "catalog_item": item,
        "name": item.name,
        "description": item.description,
        "unit": item.unit,
        "unit_price": unit_price,
        "list_price": unit_price,
        "unit_cost": unit_cost if unit_cost is not None else item.unit_cost,
        "vat_rate": vat_rate,
        "is_service": item.is_service,
    }
    return fields, extras


def new_item_fields(
    order: Order, fields: dict, catalog_item: CatalogItem | None = None, option_ids=(), option_prices=None
) -> tuple[dict, list[dict]]:
    """Fields of a new order line and of its sub-items: what the caller gave, over the defaults of its source."""
    component = fields.get("component")
    extras: list[dict] = []
    if catalog_item is not None:
        defaults, extras = catalog_item_defaults(
            catalog_item, order.seller, order.currency, option_ids, option_prices
        )
        fields = {**defaults, **fields}
    elif component is not None:
        fields = {**component_item_defaults(component, order.seller, order.currency), **fields}
    elif "vat_rate" not in fields and order.seller.is_vat_payer:
        fields = {**fields, "vat_rate": order.seller.default_vat_rate}
    fields.setdefault("position", next_item_position(order))
    return fields, extras


@transaction.atomic
def create_order_item(
    order: Order, fields: dict, catalog_item: CatalogItem | None = None, option_ids=(), option_prices=None
) -> OrderItem:
    """Add a line to the order, with the sub-items of the price list options ticked for it."""
    if option_ids and catalog_item is None:
        raise ValidationError("Options can only be given together with a price list item.")
    line_fields, extras = new_item_fields(order, fields, catalog_item, option_ids, option_prices)
    item = OrderItem.objects.create(order=order, **line_fields)
    OrderItemExtra.objects.bulk_create(OrderItemExtra(item=item, **extra) for extra in extras)
    return item


def next_extra_position(item: OrderItem) -> int:
    last = item.extras.order_by("-position").first()
    return (last.position + 1) if last else 1


def extra_from_option(item: OrderItem, option_id, currency: str) -> dict:
    """Fields of a sub-item made from one of the options of the line's price list item."""
    if item.catalog_item_id is None:
        raise ValidationError("Only a line made from the price list has price list options.")
    option = item.catalog_item.options.filter(pk=option_id).first()
    if option is None:
        raise ValidationError("The option does not belong to the line's price list item.")
    listed = price_in_currency(option.prices, currency, currency_rates())[0]
    return {"option": option, "name": option.name, "unit_price": listed, "list_price": listed}


def next_item_position(order: Order) -> int:
    last = order.items.order_by("-position").first()
    return (last.position + 1) if last else 1


def order_totals(order: Order) -> dict:
    items = list(order.items.all())
    lines = [_item_line(item) for item in items]
    totals = compute_totals(lines, order.seller.is_vat_payer)
    expenses = sum((expense.amount for expense in order.expenses.all()), Decimal(0))
    return {
        **totals,
        "expenses": money(expenses),
        "margin": money(totals["total_net"] - totals["total_cost"] - expenses),
    }


def _item_line(item: OrderItem) -> dict:
    return {
        "quantity": item.quantity,
        "unit_price": item.full_unit_price,
        "discount_percent": item.discount_percent,
        "vat_rate": item.vat_rate,
        "unit_cost": item.unit_cost,
    }


def paid_amount(document: OrderDocument) -> Decimal:
    """What was received for the document so far."""
    return money(sum((payment.amount for payment in document.payments.all()), Decimal(0)))


def remaining_amount(document: OrderDocument) -> Decimal:
    """What is still to be paid on an issued document."""
    if document.status != DocumentStatus.ISSUED:
        return Decimal(0)
    return max(money(document.amount_due - paid_amount(document)), Decimal(0))


def payment_summary(order: Order, today: datetime.date | None = None) -> dict:
    """What was received for the order and what is still to be paid, or was paid over.

    Once the order is invoiced the invoices ask for everything (less the proforma advances they
    deducted); before that, its proforma invoices do. Every payment of the order counts against
    that: also one without a document or on a cancelled document, and a refund (negative).
    """
    today = today or timezone.localdate()
    documents = list(order.documents.all())
    payable = [
        document for document in documents
        if document.doc_type in PAYABLE_TYPES and document.status != DocumentStatus.CANCELLED
    ]
    invoices = [document for document in payable if document.doc_type == DocumentType.INVOICE]
    counted = invoices or payable
    requested = sum((document.amount_due for document in counted), Decimal(0))
    # Advances an invoice deducted are inside its amount due already.
    deducted = {advance["id"] for invoice in invoices for advance in invoice.snapshot.get("advances", [])}
    payments = list(order.payments.all())
    received = sum((payment.amount for payment in payments), Decimal(0))
    toward = sum(
        (payment.amount for payment in payments if str(payment.document_id) not in deducted), Decimal(0)
    )
    balance = money(requested - toward)
    unpaid = [document for document in counted if document.status == DocumentStatus.ISSUED]
    due_dates = [document.due_date for document in unpaid if document.due_date]
    next_due = min(due_dates) if due_dates and balance > 0 else None
    if not counted:
        # Nothing asked for yet; money received in advance still shows in paid_amount.
        state = "none"
    elif counted and balance <= 0:
        state = "paid"
    elif next_due and next_due < today:
        state = "overdue"
    elif received > 0:
        state = "partial"
    else:
        state = "awaiting"
    return {
        "state": state,
        "paid_amount": money(received),
        "unpaid_amount": max(balance, Decimal(0)),
        "overpaid_amount": max(-balance, Decimal(0)),
        "next_due_date": next_due,
    }


# -- documents ----------------------------------------------------------

def _fields(instance, names) -> dict:
    return {name: getattr(instance, name) for name in names}


def user_name(user) -> str:
    if not user:
        return ""
    return user.get_full_name().strip() or user.get_username()


def pick_bank_account(seller: Seller, currency: str, account_id=None) -> SellerBankAccount | None:
    """The account a document is paid to: the chosen one, else the seller's account for the
    document's currency, else the default account."""
    accounts = list(seller.bank_accounts.all())
    if account_id:
        chosen = next((account for account in accounts if str(account.id) == str(account_id)), None)
        if chosen is None:
            raise ValidationError("The bank account does not belong to the seller of this order.")
        return chosen
    for account in accounts:
        if account.currency == currency:
            return account
    return next((account for account in accounts if account.is_default), accounts[0] if accounts else None)


def _bank_snapshot(account: SellerBankAccount | None) -> dict:
    """Bank details as they are printed; the keys stay the ones older documents were issued with."""
    return {
        "bank_account_id": str(account.id) if account else None,
        "bank_account": account.account_number if account else "",
        "bank_name": account.bank_name if account else "",
        "iban": account.iban if account else "",
        "swift": account.swift if account else "",
    }


def _open_advances(order: Order) -> list[dict]:
    """Money received on the order's proformas that no active invoice has deducted yet."""
    used = set()
    for invoice in order.documents.filter(doc_type=DocumentType.INVOICE).exclude(status=DocumentStatus.CANCELLED):
        used.update(advance["id"] for advance in invoice.snapshot.get("advances", []))
    advances = []
    proformas = order.documents.filter(doc_type=DocumentType.PROFORMA).exclude(status=DocumentStatus.CANCELLED)
    for proforma in proformas.prefetch_related("payments"):
        payments = list(proforma.payments.all())
        if str(proforma.id) in used or not payments:
            continue
        advances.append({
            "id": str(proforma.id),
            "number": proforma.number,
            "paid_at": max(payment.date for payment in payments).isoformat(),
            "amount": str(money(sum((payment.amount for payment in payments), Decimal(0)))),
        })
    return advances


def build_snapshot(order: Order, doc_type: str, *, user=None, bank_account_id=None, payment_method=None) -> dict:
    """Freeze everything a document shows. Decimals are stored as strings.

    `payment_method` is a method from Settings or the copy an issued document already
    holds; without one the order's method is used.
    """
    items = list(order.items.all())
    if not items:
        raise ValidationError("Add at least one item before issuing a document.")
    if any(not item.name.strip() for item in items):
        raise ValidationError("Every item needs a name.")
    if any(not extra.name.strip() for item in items for extra in item.extras.all()):
        raise ValidationError("Every sub-item needs a name.")

    totals = compute_totals([_item_line(item) for item in items], order.seller.is_vat_payer)
    advances = _open_advances(order) if doc_type == DocumentType.INVOICE else []
    advance_deducted = min(
        sum((Decimal(advance["amount"]) for advance in advances), Decimal(0)), totals["total"]
    )

    return {
        "language": order.language,
        "order": {
            "number": order.number,
            "title": order.title,
            "customer_reference": order.customer_reference,
        },
        "seller": {
            **_fields(order.seller, SELLER_SNAPSHOT_FIELDS),
            **_bank_snapshot(pick_bank_account(order.seller, order.currency, bank_account_id)),
        },
        "customer": _fields(order.customer, CUSTOMER_SNAPSHOT_FIELDS),
        "payment_method": payment_method_snapshot(
            payment_method or order.payment_method or default_payment_method()
        ),
        "items": [
            {
                "name": item.name,
                "description": item.description,
                "quantity": str(item.quantity),
                "unit": item.unit,
                # One price for the whole line: the base item and its sub-items together.
                "unit_price": str(item.full_unit_price),
                "discount_percent": str(item.discount_percent),
                "vat_rate": str(item.vat_rate if order.seller.is_vat_payer else Decimal(0)),
                "total_net": str(line_net(item.quantity, item.full_unit_price, item.discount_percent)),
                # Printed in brackets after the name and after each sub-item's bullet.
                "base_price": str(item.unit_price),
                "extras": [
                    {"name": extra.name, "unit_price": str(extra.unit_price)} for extra in item.extras.all()
                ],
            }
            for item in items
        ],
        "vat_breakdown": [
            {key: str(value) for key, value in row.items()} for row in totals["vat_breakdown"]
        ],
        "total_net": str(totals["total_net"]),
        "total_vat": str(totals["total_vat"]),
        "total": str(totals["total"]),
        "advances": advances,
        "advance_deducted": str(money(advance_deducted)),
        "amount_due": str(money(totals["total"] - advance_deducted)),
        "note": order.note,
        "issued_by": user_name(user),
    }


def _apply_snapshot(document: OrderDocument, snapshot: dict):
    document.snapshot = snapshot
    document.total_net = Decimal(snapshot["total_net"])
    document.total_vat = Decimal(snapshot["total_vat"])
    document.total = Decimal(snapshot["total"])
    document.advance_deducted = Decimal(snapshot["advance_deducted"])
    document.amount_due = Decimal(snapshot["amount_due"])


def default_document_dates(order: Order, doc_type: str, issue_date: datetime.date | None = None) -> dict:
    issue_date = issue_date or timezone.localdate()
    payable = doc_type in PAYABLE_TYPES
    return {
        "issue_date": issue_date,
        "due_date": issue_date + datetime.timedelta(days=order.seller.default_due_days) if payable else None,
        "taxable_date": issue_date if doc_type == DocumentType.INVOICE and order.seller.is_vat_payer else None,
        "valid_until": (
            issue_date + datetime.timedelta(days=QUOTE_VALIDITY_DAYS) if doc_type == DocumentType.QUOTE else None
        ),
    }


def build_document(order: Order, doc_type: str, *, user=None, number: str = "", **overrides) -> OrderDocument:
    """An unsaved document for the order's current state (used for issuing and for previews)."""
    if doc_type not in DocumentType.values:
        raise ValidationError(f"Unknown document type '{doc_type}'.")
    dates = default_document_dates(order, doc_type, overrides.get("issue_date"))
    for field in ("due_date", "taxable_date", "valid_until"):
        if overrides.get(field) is not None and dates[field] is not None:
            dates[field] = overrides[field]

    document = OrderDocument(
        order=order,
        seller=order.seller,
        doc_type=doc_type,
        number=number,
        currency=order.currency,
        variable_symbol=variable_symbol_for(number),
        issued_by=user,
        **dates,
    )
    snapshot = build_snapshot(
        order,
        doc_type,
        user=user,
        bank_account_id=overrides.get("bank_account_id"),
        payment_method=overrides.get("payment_method"),
    )
    _apply_snapshot(document, snapshot)
    return document


@transaction.atomic
def issue_document(order: Order, doc_type: str, *, user=None, number: str = "", **overrides) -> OrderDocument:
    if doc_type not in DocumentType.values:
        raise ValidationError(f"Unknown document type '{doc_type}'.")
    order = Order.objects.select_for_update().get(pk=order.pk)
    if order.status == OrderStatus.CANCELLED:
        raise ValidationError("A cancelled order cannot issue documents.")

    issue_date = overrides.get("issue_date") or timezone.localdate()
    number = (number or "").strip() or suggest_document_number(order, doc_type, issue_date)
    if OrderDocument.objects.filter(seller=order.seller, doc_type=doc_type, number=number).exists():
        raise ValidationError(f"Document number {number} is already used.")

    document = build_document(order, doc_type, user=user, number=number, **{**overrides, "issue_date": issue_date})
    if doc_type == DocumentType.INVOICE and document.amount_due <= 0 and document.advance_deducted > 0:
        # Fully covered by paid proformas: nothing left to pay.
        document.status = DocumentStatus.PAID
        document.paid_at = issue_date
    document.save()
    if doc_type == DocumentType.QUOTE:
        # One quote is in force per order: the new version takes the place of the earlier ones.
        order.documents.filter(doc_type=doc_type, status=DocumentStatus.ISSUED).exclude(pk=document.pk).update(
            status=DocumentStatus.REPLACED
        )
    elif doc_type == DocumentType.PROFORMA:
        # A new proforma asks for the money instead of the earlier ones that nobody paid yet;
        # those are cancelled so the customer is not asked twice. One paid in part stays.
        replaced_proformas(order).exclude(pk=document.pk).update(status=DocumentStatus.CANCELLED)
    _advance_order_status(order, document)
    return document


def replaced_proformas(order: Order):
    """The proformas of the order a new one cancels: issued and with no payment received."""
    return order.documents.filter(
        doc_type=DocumentType.PROFORMA, status=DocumentStatus.ISSUED, payments__isnull=True
    )


@transaction.atomic
def refresh_document(document: OrderDocument, *, user=None) -> OrderDocument:
    """Re-read the order into a quote or an issued proforma, keeping its number and dates.

    A proforma paid in part keeps its payments and becomes paid when they now cover it; what
    was paid over shows on the order as an overpayment.
    """
    if document.doc_type == DocumentType.INVOICE:
        raise ValidationError("An issued invoice cannot be changed; cancel it and issue a new one.")
    if document.status != DocumentStatus.ISSUED:
        raise ValidationError(f"A {document.get_status_display().lower()} document cannot be updated.")
    order = document.order
    # Stay on the account the document was issued with, unless it is gone or of another seller.
    account_id = (document.snapshot.get("seller") or {}).get("bank_account_id")
    if account_id and not order.seller.bank_accounts.filter(pk=account_id).exists():
        account_id = None
    snapshot = build_snapshot(
        order,
        document.doc_type,
        user=user or document.issued_by,
        bank_account_id=account_id,
        # Like the account, the payment method stays the one the document was issued with.
        payment_method=document.snapshot.get("payment_method"),
    )
    _apply_snapshot(document, snapshot)
    document.currency = document.order.currency
    document.save()
    # A proforma paid in part may now be covered; paid over shows on the order.
    _sync_document_status(document)
    return document


def _sync_document_status(document: OrderDocument, paid_at: datetime.date | None = None):
    """Mark a proforma or invoice paid once its payments cover it, and issued again when they no longer do."""
    if document.doc_type not in PAYABLE_TYPES or document.status not in (DocumentStatus.ISSUED, DocumentStatus.PAID):
        return
    received = paid_amount(document)
    covered = received >= document.amount_due
    if document.status == DocumentStatus.ISSUED and covered and (received > 0 or document.amount_due == 0):
        last = document.payments.order_by("-date").first()
        document.status = DocumentStatus.PAID
        document.paid_at = paid_at or (last.date if last else timezone.localdate())
        document.save(update_fields=["status", "paid_at"])
        _advance_order_status(document.order, document)
    elif document.status == DocumentStatus.PAID and not covered:
        document.status = DocumentStatus.ISSUED
        document.paid_at = None
        document.save(update_fields=["status", "paid_at"])
        order = document.order
        if document.doc_type == DocumentType.INVOICE and order.status == OrderStatus.PAID:
            _set_order_status(order, OrderStatus.AWAITING_PAYMENT)


def _payment_document(order: Order, document) -> OrderDocument | None:
    """The document a payment of the order goes to: a live proforma or invoice of that order, or none."""
    if document in (None, ""):
        return None
    if not isinstance(document, OrderDocument):
        document = order.documents.filter(pk=document).first()
    if document is None or document.order_id != order.pk:
        raise ValidationError("The document does not belong to this order.")
    if document.doc_type not in PAYABLE_TYPES:
        raise ValidationError("Payments go to proforma invoices and invoices, not to quotes.")
    if document.status == DocumentStatus.CANCELLED:
        raise ValidationError("The document is cancelled; record the payment without a document or on another one.")
    if document.doc_type == DocumentType.PROFORMA and _settling_invoice(document):
        raise ValidationError("This proforma is settled by an invoice; record the payment on the invoice.")
    return document


@transaction.atomic
def record_payment(
    order: Order,
    amount=None,
    paid_at: datetime.date | None = None,
    *,
    document=None,
    note: str = "",
    metadata: dict | None = None,
    user=None,
) -> DocumentPayment:
    """Record money received for the order, or given back (a negative amount).

    With a document the payment goes to it: without an amount it pays all that is left, and
    the document becomes paid once covered. More than is left is allowed (an overpayment).
    Without a document the payment belongs to the order only, until it is paired with one.
    """
    order = Order.objects.select_for_update().get(pk=order.pk)
    document = _payment_document(order, document)
    if document is not None:
        document = OrderDocument.objects.select_for_update().get(pk=document.pk)
    paid_at = paid_at or timezone.localdate()
    if amount in (None, ""):
        if document is None:
            raise ValidationError("Enter the amount of the payment.")
        amount = remaining_amount(document)
        if amount <= 0:
            raise ValidationError("Nothing is left to pay on this document; enter the amount of the payment.")
    amount = money(amount)
    if amount == 0:
        raise ValidationError("Enter an amount other than zero; a refund is negative.")
    payment = DocumentPayment.objects.create(
        order=order,
        document=document,
        date=paid_at,
        amount=amount,
        note=(note or "").strip()[:255],
        metadata=merged_metadata({}, metadata),
        created_by=user,
    )
    if document is not None:
        _sync_document_status(document, paid_at)
    return payment


def pay_document(
    document: OrderDocument,
    paid_at: datetime.date | None = None,
    amount=None,
    *,
    note: str = "",
    metadata: dict | None = None,
    user=None,
) -> OrderDocument:
    """Record a payment for a document: all that is left, or `amount` (more is an overpayment, negative a refund)."""
    if document.doc_type not in PAYABLE_TYPES:
        raise ValidationError("Only proforma invoices and invoices can be marked as paid.")
    record_payment(document.order, amount, paid_at, document=document, note=note, metadata=metadata, user=user)
    document.refresh_from_db()
    return document


def merged_metadata(stored: dict, changes) -> dict:
    """Payment metadata with `changes` merged in: a key set to None is removed."""
    if changes in (None, ""):
        return dict(stored or {})
    if not isinstance(changes, dict):
        raise ValidationError("Metadata is an object of keys and values.")
    merged = dict(stored or {})
    for key, value in changes.items():
        if value is None:
            merged.pop(str(key), None)
        else:
            merged[str(key)] = value
    return merged


_UNCHANGED = object()


def payment_lock(payment: DocumentPayment) -> OrderDocument | None:
    """The invoice that deducted the payment's proforma as an advance, if any.

    Such a payment is part of an issued invoice: its amount, date and document cannot change
    and it cannot be removed, or the invoice would no longer be right. Its note and metadata can.
    """
    document = payment.document
    if document is None or document.doc_type != DocumentType.PROFORMA or document.status == DocumentStatus.CANCELLED:
        return None
    return _settling_invoice(document)


def _ensure_unlocked(payment: DocumentPayment):
    invoice = payment_lock(payment)
    if invoice is not None:
        raise ValidationError(
            f"Invoice {invoice.number} deducted this payment as an advance; cancel the invoice first to change it."
        )


@transaction.atomic
def update_payment(
    order: Order,
    payment_id,
    *,
    note=None,
    metadata=None,
    amount=None,
    paid_at: datetime.date | None = None,
    document=_UNCHANGED,
) -> DocumentPayment:
    """Change a payment of the order: its note, metadata, amount, date or document.

    A payment can be moved to another live proforma or invoice of the order, or off any
    document (`document=None`); the paid state of the documents follows. The note and
    metadata can be changed always, also on a cancelled document or one an invoice deducted,
    so a payment can be paired with its bank transaction whenever that happens.
    """
    payment = DocumentPayment.objects.select_for_update().filter(order=order, pk=payment_id).first()
    if payment is None:
        raise ValidationError("This payment does not belong to the order.")
    fields = []
    if amount not in (None, "") and money(amount) != payment.amount:
        _ensure_unlocked(payment)
        if money(amount) == 0:
            raise ValidationError("Enter an amount other than zero; a refund is negative.")
        payment.amount = money(amount)
        fields.append("amount")
    if paid_at is not None and paid_at != payment.date:
        _ensure_unlocked(payment)
        payment.date = paid_at
        fields.append("date")
    if note is not None:
        payment.note = str(note).strip()[:255]
        fields.append("note")
    if metadata is not None:
        payment.metadata = merged_metadata(payment.metadata, metadata)
        fields.append("metadata")
    previous = payment.document
    if document is not _UNCHANGED:
        target = _payment_document(order, document)
        if (target.pk if target else None) != (previous.pk if previous else None):
            _ensure_unlocked(payment)
            payment.document = target
            fields.append("document")
    if fields:
        payment.save(update_fields=fields)
    if {"document", "amount", "date"} & set(fields):
        for changed in {previous, payment.document} - {None}:
            if changed is not None:
                changed.refresh_from_db()
                _sync_document_status(changed)
    return payment


@transaction.atomic
def remove_payment(order: Order, payment_id) -> None:
    """Take back one payment of the order; its document is no longer paid if it is not covered."""
    payment = DocumentPayment.objects.select_for_update().filter(order=order, pk=payment_id).first()
    if payment is None:
        raise ValidationError("This payment does not belong to the order.")
    document = payment.document
    _ensure_unlocked(payment)
    payment.delete()
    if document is not None:
        _sync_document_status(document)


@transaction.atomic
def unpay_document(document: OrderDocument, payment_id=None) -> OrderDocument:
    """Take back the payments of a document, or only the one given."""
    document = OrderDocument.objects.select_for_update().select_related("order").get(pk=document.pk)
    if document.status == DocumentStatus.CANCELLED:
        raise ValidationError("Document is cancelled.")
    payments = document.payments.all()
    if payment_id is not None:
        payments = payments.filter(pk=payment_id)
        if not payments.exists():
            raise ValidationError("This payment does not belong to the document.")
    elif document.status != DocumentStatus.PAID and not payments.exists():
        raise ValidationError("Document is not marked as paid.")
    if document.doc_type == DocumentType.PROFORMA and _settling_invoice(document):
        raise ValidationError("This proforma is already settled by an invoice.")

    payments.delete()
    if document.status == DocumentStatus.PAID and payment_id is None:
        # "Mark as unpaid" asks for the document again, also one paid by deducted advances alone.
        document.status = DocumentStatus.ISSUED
        document.paid_at = None
        document.save(update_fields=["status", "paid_at"])
        order = document.order
        if document.doc_type == DocumentType.INVOICE and order.status == OrderStatus.PAID:
            _set_order_status(order, OrderStatus.AWAITING_PAYMENT)
        return document
    _sync_document_status(document)
    return document


@transaction.atomic
def cancel_document(document: OrderDocument) -> OrderDocument:
    if document.status == DocumentStatus.CANCELLED:
        return document
    if document.status == DocumentStatus.REPLACED:
        raise ValidationError("This quote was replaced by a newer version and is no longer in force.")
    if document.doc_type == DocumentType.PROFORMA and _settling_invoice(document):
        raise ValidationError("This proforma is settled by an invoice; cancel the invoice first.")
    document.status = DocumentStatus.CANCELLED
    document.save(update_fields=["status"])
    order = document.order
    if document.doc_type == DocumentType.INVOICE and order.status in (OrderStatus.AWAITING_PAYMENT, OrderStatus.PAID):
        has_invoice = order.documents.filter(doc_type=DocumentType.INVOICE).exclude(
            status=DocumentStatus.CANCELLED
        ).exists()
        if not has_invoice:
            _set_order_status(order, OrderStatus.IN_PROGRESS)
    return document


def _settling_invoice(proforma: OrderDocument) -> OrderDocument | None:
    invoices = proforma.order.documents.filter(doc_type=DocumentType.INVOICE).exclude(
        status=DocumentStatus.CANCELLED
    )
    for invoice in invoices:
        if any(advance["id"] == str(proforma.id) for advance in invoice.snapshot.get("advances", [])):
            return invoice
    return None


def _set_order_status(order: Order, status: str):
    if order.status != status:
        order.status = status
        order.save(update_fields=["status", "updated_at"])


def _advance_order_status(order: Order, document: OrderDocument):
    """Documents only ever push the order forward; moving it back is a manual decision."""
    if order.status == OrderStatus.CANCELLED:
        return
    target = None
    if document.doc_type == DocumentType.QUOTE:
        if order.status == OrderStatus.DRAFT:
            target = OrderStatus.QUOTED
    elif document.doc_type == DocumentType.PROFORMA:
        if order.status in (OrderStatus.DRAFT, OrderStatus.QUOTED):
            target = OrderStatus.IN_PROGRESS
    elif document.doc_type == DocumentType.INVOICE:
        invoices = order.documents.filter(doc_type=DocumentType.INVOICE).exclude(status=DocumentStatus.CANCELLED)
        if invoices.filter(status=DocumentStatus.ISSUED).exists():
            target = OrderStatus.AWAITING_PAYMENT
        elif invoices.exists():
            target = OrderStatus.PAID
    if target:
        _set_order_status(order, target)
