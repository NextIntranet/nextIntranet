"""Deliveries of orders: what physically left, in which parcels, and what is still to deliver.

An order can be delivered in several deliveries (partial delivery); each says how many units of
which lines it contains and has a delivery note. A draft has no number and does not count; a
dispatched (or delivered) delivery counts toward what was delivered. Services are not delivered.
See docs/deliveries-plan.md.
"""
import datetime
from decimal import Decimal

from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from .calc import to_decimal
from .models import (
    DELIVERY_COUNTED_STATUSES,
    Carrier,
    Delivery,
    DeliveryItem,
    DeliveryParcel,
    DeliveryStatus,
    Order,
    OrderItem,
    OrderStatus,
)
from .services import (
    CUSTOMER_SNAPSHOT_FIELDS,
    SELLER_SNAPSHOT_FIELDS,
    _fields,
    next_number,
    number_prefix,
    order_series,
    user_name,
)

ADDRESS_FIELDS = ("recipient", "contact_person", "phone", "street", "city", "zip_code", "country")
# Fields of a delivery that change what its delivery note says; frozen once it is dispatched.
DRAFT_FIELDS = (*ADDRESS_FIELDS, "note")
# Fields that stay editable after dispatch.
OPEN_FIELDS = ("carrier", "internal_note")


# -- quantities -----------------------------------------------------------

def _counts(order: Order) -> tuple[dict, dict]:
    """Units of each line in counted deliveries and in drafts: ({item id: qty}, {item id: qty})."""
    delivered: dict[int, Decimal] = {}
    planned: dict[int, Decimal] = {}
    for delivery in order.deliveries.all():
        if delivery.status == DeliveryStatus.CANCELLED:
            continue
        target = delivered if delivery.status in DELIVERY_COUNTED_STATUSES else planned
        for line in delivery.items.all():
            target[line.order_item_id] = target.get(line.order_item_id, Decimal(0)) + line.quantity
    return delivered, planned


def line_quantities(order: Order) -> dict[int, dict]:
    """Per deliverable line: ordered, delivered, planned (in drafts) and left to deliver."""
    delivered, planned = _counts(order)
    result = {}
    for item in order.items.all():
        if item.is_service:
            continue
        done = delivered.get(item.id, Decimal(0))
        result[item.id] = {
            "ordered": item.quantity,
            "delivered": done,
            "planned": planned.get(item.id, Decimal(0)),
            "left": max(item.quantity - done, Decimal(0)),
        }
    return result


def delivery_summary(order: Order) -> dict:
    """The delivery state of the order: none, partial or delivered, with unit counts."""
    lines = line_quantities(order)
    ordered = sum((line["ordered"] for line in lines.values()), Decimal(0))
    delivered = sum((min(line["delivered"], line["ordered"]) for line in lines.values()), Decimal(0))
    if not lines or ordered <= 0:
        state = "none"
    elif delivered <= 0:
        state = "none"
    elif delivered < ordered:
        state = "partial"
    else:
        state = "delivered"
    return {
        "state": state,
        "ordered_units": ordered,
        "delivered_units": delivered,
        "lines": {str(item_id): line for item_id, line in lines.items()},
    }


def ensure_item_quantity(item: OrderItem, quantity) -> None:
    """An order line cannot go below what was already delivered of it."""
    delivered, _planned = _counts(item.order)
    done = delivered.get(item.id, Decimal(0))
    if to_decimal(quantity) < done:
        raise ValidationError(f"{done.normalize()} {item.unit or 'units'} of {item.name} were delivered already.")


def ensure_can_be_service(item: OrderItem) -> None:
    """A line becomes a service only while nothing of it was delivered; drafts drop it."""
    if item.delivery_items.filter(delivery__status__in=DELIVERY_COUNTED_STATUSES).exists():
        raise ValidationError(f"{item.name} was delivered already; it cannot become a service.")
    item.delivery_items.filter(delivery__status=DeliveryStatus.DRAFT).delete()


def release_item(item: OrderItem) -> None:
    """Before an order line is deleted: drop it from drafts; refuse when it was delivered."""
    if item.delivery_items.filter(delivery__status__in=DELIVERY_COUNTED_STATUSES).exists():
        raise ValidationError(f"{item.name} was delivered already; it cannot be removed from the order.")
    item.delivery_items.filter(delivery__status=DeliveryStatus.DRAFT).delete()
    # A line on a cancelled delivery only stays for the record.
    if item.delivery_items.exists():
        raise ValidationError(f"{item.name} is on a cancelled delivery note; it cannot be removed from the order.")


# -- creating and editing ---------------------------------------------------

def default_address(order: Order) -> dict:
    customer = order.customer
    return {
        "recipient": customer.name,
        "contact_person": customer.contact_person,
        "phone": customer.phone,
        "street": customer.street,
        "city": customer.city,
        "zip_code": customer.zip_code,
        "country": customer.country,
    }


def default_carrier() -> Carrier | None:
    return Carrier.objects.filter(is_active=True, is_default=True).first()


def _carrier(value) -> Carrier | None:
    if value in (None, ""):
        return None
    if isinstance(value, Carrier):
        return value
    carrier = Carrier.objects.filter(pk=value).first()
    if carrier is None:
        raise ValidationError("Unknown carrier.")
    return carrier


def _set_items(delivery: Delivery, items) -> None:
    """Replace the lines of a draft: [{order_item, quantity, note}]; quantity 0 leaves a line out."""
    order = delivery.order
    by_id = {item.id: item for item in order.items.all()}
    rows = []
    seen = set()
    for index, raw in enumerate(items or []):
        item_id = raw.get("order_item", raw.get("order_item_id", raw.get("item_id")))
        item_id = getattr(item_id, "pk", item_id)
        try:
            item = by_id[int(item_id)]
        except (KeyError, TypeError, ValueError):
            raise ValidationError(f"Line {index + 1}: the item does not belong to this order.")
        if item.is_service:
            raise ValidationError(f"{item.name} is a service; services are not delivered.")
        if item.id in seen:
            raise ValidationError(f"{item.name} is on the delivery twice.")
        seen.add(item.id)
        quantity = to_decimal(raw.get("quantity"))
        if quantity < 0:
            raise ValidationError(f"{item.name}: the quantity cannot be negative.")
        if quantity == 0:
            continue
        rows.append(DeliveryItem(delivery=delivery, order_item=item, quantity=quantity, note=str(raw.get("note") or "")[:500]))
    delivery.items.all().delete()
    DeliveryItem.objects.bulk_create(rows)


def _everything_left(order: Order) -> list[dict]:
    return [
        {"order_item": item_id, "quantity": line["left"]}
        for item_id, line in line_quantities(order).items()
        if line["left"] > 0
    ]


@transaction.atomic
def create_delivery(order: Order, *, items=None, user=None, **fields) -> Delivery:
    """A draft delivery of the order. Without `items` it takes everything left to deliver.

    The address is the customer's unless given; the carrier the default one unless given.
    """
    if order.status == OrderStatus.CANCELLED:
        raise ValidationError("A cancelled order is not delivered.")
    unknown = set(fields) - set(DRAFT_FIELDS) - set(OPEN_FIELDS)
    if unknown:
        raise ValidationError(f"Unknown delivery fields: {', '.join(sorted(unknown))}.")
    values = {**default_address(order), **{key: value for key, value in fields.items() if key != "carrier"}}
    carrier = _carrier(fields["carrier"]) if "carrier" in fields else default_carrier()
    delivery = Delivery.objects.create(order=order, carrier=carrier, created_by=user, **values)
    _set_items(delivery, _everything_left(order) if items is None else items)
    if not delivery.items.exists():
        raise ValidationError("Nothing to deliver: every line is delivered already or is a service.")
    return delivery


@transaction.atomic
def update_delivery(delivery: Delivery, *, items=None, **fields) -> Delivery:
    """Change a delivery. Its lines, address and printed note only while it is a draft."""
    delivery = Delivery.objects.select_for_update().get(pk=delivery.pk)
    frozen = [key for key in fields if key in DRAFT_FIELDS]
    if delivery.status != DeliveryStatus.DRAFT and (items is not None or frozen):
        raise ValidationError("The delivery was dispatched; only its carrier, parcels and internal note can change.")
    unknown = set(fields) - set(DRAFT_FIELDS) - set(OPEN_FIELDS)
    if unknown:
        raise ValidationError(f"Unknown delivery fields: {', '.join(sorted(unknown))}.")
    if delivery.status == DeliveryStatus.CANCELLED:
        raise ValidationError("The delivery is cancelled.")
    for key, value in fields.items():
        setattr(delivery, key, _carrier(value) if key == "carrier" else (value or ""))
    if fields:
        delivery.save()
    if items is not None:
        _set_items(delivery, items)
        if not delivery.items.exists():
            raise ValidationError("A delivery needs at least one line; delete the draft instead.")
    return delivery


def delete_delivery(delivery: Delivery) -> None:
    if delivery.status != DeliveryStatus.DRAFT:
        raise ValidationError("Only a draft can be deleted; cancel a dispatched delivery instead.")
    delivery.delete()


# -- dispatching ----------------------------------------------------------

def suggest_delivery_number(order: Order, day: datetime.date) -> str:
    number_format = order_series(order).delivery_format
    taken = Delivery.objects.filter(
        order__seller=order.seller, number__startswith=number_prefix(number_format, day, order.number)
    ).exclude(number="").values_list("number", flat=True)
    return next_number(number_format, day, taken, order.number)


def build_delivery_snapshot(delivery: Delivery, *, user=None) -> dict:
    """Everything the delivery note shows except the parcels, which stay live."""
    order = delivery.order
    delivered, _planned = _counts(order)
    this = {line.order_item_id: line.quantity for line in delivery.items.all()}
    counted_already = delivery.status in DELIVERY_COUNTED_STATUSES
    lines = []
    for line in delivery.items.select_related("order_item").prefetch_related("order_item__extras"):
        item = line.order_item
        done = delivered.get(item.id, Decimal(0)) + (Decimal(0) if counted_already else this[item.id])
        lines.append({
            "name": item.name,
            "description": item.description,
            "extras": [extra.name for extra in item.extras.all()],
            "quantity": str(line.quantity),
            "unit": item.unit,
            "ordered": str(item.quantity),
            "left": str(max(item.quantity - done, Decimal(0))),
            "note": line.note,
        })
    return {
        "language": order.language,
        "order": {"number": order.number, "title": order.title, "customer_reference": order.customer_reference},
        "seller": _fields(order.seller, SELLER_SNAPSHOT_FIELDS),
        "customer": _fields(order.customer, CUSTOMER_SNAPSHOT_FIELDS),
        "address": _fields(delivery, ADDRESS_FIELDS),
        "carrier": delivery.carrier.name if delivery.carrier else "",
        "items": lines,
        "partial": any(Decimal(line["left"]) > 0 for line in lines),
        "note": delivery.note,
        "issued_by": user_name(user),
    }


@transaction.atomic
def dispatch_delivery(delivery: Delivery, *, dispatch_date: datetime.date | None = None, number: str = "", user=None) -> Delivery:
    """Send a draft: it gets its number, its delivery note is frozen and its units count as delivered."""
    delivery = Delivery.objects.select_for_update().select_related("order").get(pk=delivery.pk)
    if delivery.status != DeliveryStatus.DRAFT:
        raise ValidationError(f"The delivery is {delivery.get_status_display().lower()} already.")
    order = Order.objects.select_for_update().get(pk=delivery.order_id)
    if order.status == OrderStatus.CANCELLED:
        raise ValidationError("A cancelled order is not delivered.")
    lines = list(delivery.items.select_related("order_item"))
    if not lines:
        raise ValidationError("The delivery has no lines.")
    left = line_quantities(order)
    for line in lines:
        rest = left.get(line.order_item_id, {}).get("left", Decimal(0))
        if line.quantity > rest:
            raise ValidationError(
                f"{line.order_item.name}: only {rest.normalize()} {line.order_item.unit or 'units'} are left to deliver."
            )
    day = dispatch_date or timezone.localdate()
    number = (number or "").strip() or suggest_delivery_number(order, day)
    if Delivery.objects.filter(order__seller=order.seller, number=number).exclude(pk=delivery.pk).exists():
        raise ValidationError(f"Delivery note number {number} is already used.")
    delivery.snapshot = build_delivery_snapshot(delivery, user=user)
    delivery.number = number
    delivery.dispatch_date = day
    delivery.status = DeliveryStatus.DISPATCHED
    delivery.save()
    return delivery


@transaction.atomic
def mark_delivered(delivery: Delivery, delivered_at: datetime.date | None = None) -> Delivery:
    if delivery.status != DeliveryStatus.DISPATCHED:
        raise ValidationError("Only a dispatched delivery can be marked as delivered.")
    delivery.status = DeliveryStatus.DELIVERED
    delivery.delivered_at = delivered_at or timezone.localdate()
    delivery.save(update_fields=["status", "delivered_at", "updated_at"])
    return delivery


@transaction.atomic
def cancel_delivery(delivery: Delivery) -> Delivery:
    """A dispatched delivery that did not happen: it keeps its number and its units no longer count."""
    if delivery.status == DeliveryStatus.DRAFT:
        raise ValidationError("A draft is deleted, not cancelled.")
    if delivery.status == DeliveryStatus.CANCELLED:
        return delivery
    delivery.status = DeliveryStatus.CANCELLED
    delivery.save(update_fields=["status", "updated_at"])
    return delivery


# -- parcels --------------------------------------------------------------

PARCEL_FIELDS = ("tracking_number", "tracking_url", "weight_kg", "note")


def _parcel_values(raw: dict) -> dict:
    values = {}
    for key in PARCEL_FIELDS:
        if key not in raw:
            continue
        value = raw[key]
        if key == "weight_kg":
            values[key] = None if value in (None, "") else to_decimal(value)
        else:
            values[key] = str(value or "").strip()
    return values


@transaction.atomic
def set_parcels(delivery: Delivery, parcels=(), remove_ids=()) -> Delivery:
    """Create or update parcels ({parcel_id?, tracking_number, tracking_url, weight_kg, note}) and remove some.

    Parcels can change also after dispatch: tracking numbers often come later.
    """
    if delivery.status == DeliveryStatus.CANCELLED:
        raise ValidationError("The delivery is cancelled.")
    last = delivery.parcels.order_by("-position").first()
    position = last.position if last else 0
    for raw in parcels or ():
        if not isinstance(raw, dict):
            raise ValidationError("A parcel is an object with tracking_number, tracking_url, weight_kg and note.")
        values = _parcel_values(raw)
        parcel_id = raw.get("parcel_id", raw.get("id"))
        if parcel_id not in (None, ""):
            parcel = delivery.parcels.filter(pk=parcel_id).first()
            if parcel is None:
                raise ValidationError(f"Parcel {parcel_id} does not belong to this delivery.")
            for key, value in values.items():
                setattr(parcel, key, value)
            parcel.save()
        else:
            position += 1
            DeliveryParcel.objects.create(delivery=delivery, position=position, **values)
    if remove_ids:
        delivery.parcels.filter(pk__in=list(remove_ids)).delete()
    return delivery
