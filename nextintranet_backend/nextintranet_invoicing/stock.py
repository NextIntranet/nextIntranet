"""Stock material of sales orders: what an order takes from the warehouse.

An order lists the components it uses up (`OrderMaterial`), apart from the items it sells:
one item "camera kit" can stand for a camera and a flash disk that are two components in
the warehouse. The material goes through two steps:

1. **Reserve** — the order holds the material in its warehouse. Like a production BOM, the
   hold is computed (`SalesReservationProvider`), never stored per row, so it follows the
   material list as it changes and ends by itself when the order is cancelled or issued.
2. **Issue** — on completion every line is booked out of stock (`sell` operations, oldest
   packets first) and its cost becomes the real stock price. **Return to stock** undoes it.
"""
import math
from decimal import Decimal

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Case, DecimalField, ExpressionWrapper, F, OuterRef, Subquery, Sum, When
from django.db.models.functions import Cast
from django.utils import timezone

from nextintranet_warehouse.services.availability import ReservationEntry

from .calc import money, to_decimal
from .models import CatalogItem, Order, OrderItem, OrderMaterial, OrderStatus

SOURCE = "sales"
_DECIMAL = DecimalField(max_digits=20, decimal_places=6)
#: Operations booked by issuing carry this in their metadata.
ISSUE_META_KEY = "sales_order_id"


def _user(user):
    return user if user is not None and getattr(user, "is_authenticated", False) else None


# -- reservations ----------------------------------------------------------

def holding_materials():
    """Material lines whose order currently holds stock."""
    return OrderMaterial.objects.filter(
        order__stock_reserved_at__isnull=False,
        order__stock_issued_at__isnull=True,
    ).exclude(order__status=OrderStatus.CANCELLED)


def _total_quantity_expression():
    return Case(
        When(
            order_item__isnull=False,
            then=ExpressionWrapper(
                Cast("quantity", output_field=_DECIMAL) * Cast("order_item__quantity", output_field=_DECIMAL),
                output_field=_DECIMAL,
            ),
        ),
        default=Cast("quantity", output_field=_DECIMAL),
        output_field=_DECIMAL,
    )


def material_entry(material: OrderMaterial) -> ReservationEntry:
    order = material.order
    label = f"Sales order {order.number}" + (f" {order.title}" if order.title else "")
    return ReservationEntry(
        source=SOURCE,
        ref_id=str(material.id),
        component_id=material.component_id,
        warehouse_id=order.stock_warehouse_id,
        quantity=float(material.total_quantity),
        label=label,
        meta={"sales_order_id": str(order.id), "sales_order_number": order.number, "material_id": material.id},
    )


class SalesReservationProvider:
    """A reserved sales order holds its not yet issued material in its warehouse."""

    source = SOURCE

    def entries(self, component_ids):
        materials = holding_materials().filter(component_id__in=component_ids).select_related("order", "order_item")
        for material in materials:
            yield material_entry(material)

    def total_subquery(self):
        return Subquery(
            holding_materials()
            .filter(component=OuterRef("pk"))
            .values("component")
            .annotate(s=Sum(_total_quantity_expression()))
            .values("s")[:1]
        )


# -- warehouses ------------------------------------------------------------

def warehouse_choices() -> list[dict]:
    from nextintranet_warehouse.services.availability import warehouses

    return list(warehouses().values())


def resolve_warehouse(order: Order, user=None, warehouse_id=None):
    """The warehouse the order takes its material from.

    The one given, else the order's own, else the user's home warehouse (or the only one).
    With no warehouse set up at all, material is taken from any location (None).
    """
    from nextintranet_warehouse.models.warehouse import Warehouse
    from nextintranet_warehouse.services.availability import default_warehouse_for_user

    if warehouse_id:
        try:
            warehouse = Warehouse.objects.filter(pk=warehouse_id).first()
        except (ValueError, ValidationError):
            warehouse = None
        if warehouse is None or not warehouse.is_warehouse:
            raise ValidationError("Choose a location marked as a warehouse.")
        return warehouse
    if order.stock_warehouse_id:
        return order.stock_warehouse
    default_id = default_warehouse_for_user(_user(user))
    if default_id:
        return Warehouse.objects.get(pk=default_id)
    if Warehouse.objects.filter(is_warehouse=True).exists():
        raise ValidationError("Choose the warehouse the order takes its material from.")
    return None


def _set_warehouse(order: Order, warehouse):
    if warehouse is not None and order.stock_warehouse_id != warehouse.pk:
        order.stock_warehouse = warehouse
        order.save(update_fields=["stock_warehouse", "updated_at"])


# -- material lines --------------------------------------------------------

def ensure_material_editable(order: Order):
    if order.stock_issued_at:
        raise ValidationError("The material is already issued from stock; return it to stock to change it.")
    if order.status == OrderStatus.CANCELLED:
        raise ValidationError("The order is cancelled.")


def component_unit_cost(component, currency: str):
    """What one unit of a component costs, in `currency`: the last purchase price, else the
    internal price (both kept in the base currency)."""
    from nextintranet_warehouse.services.kits import component_cost

    from .services import base_currency, convert_amount

    cost = component_cost(component)
    if cost is None:
        return None
    cost = to_decimal(cost)
    converted = convert_amount(cost, base_currency(), currency)
    return converted if converted is not None else cost


def next_material_position(order: Order) -> int:
    last = order.materials.order_by("-position").first()
    return (last.position + 1) if last else 1


def add_material(
    order: Order, component, quantity=1, *, order_item: OrderItem | None = None, unit_cost=None, note: str = ""
) -> OrderMaterial:
    ensure_material_editable(order)
    quantity = to_decimal(quantity, "1")
    if quantity <= 0:
        raise ValidationError("The quantity must be more than zero.")
    if order_item is not None and order_item.order_id != order.pk:
        raise ValidationError("The item does not belong to this order.")
    if unit_cost in (None, ""):
        unit_cost = component_unit_cost(component, order.currency)
    return OrderMaterial.objects.create(
        order=order,
        order_item=order_item,
        component=component,
        quantity=quantity,
        unit_cost=unit_cost,
        note=(note or "").strip(),
        position=next_material_position(order),
    )


def add_item_materials(order: Order, item: OrderItem, catalog_item: CatalogItem | None = None, option_ids=()):
    """The stock material of a new order line, per unit of the line.

    A warehouse item is its own component; a price list item brings the components it is
    made of, plus those of the options that were ticked.
    """
    if order.stock_issued_at:
        return []
    return [
        add_material(order, component, per_unit, order_item=item)
        for component, per_unit in item_parts(catalog_item, option_ids, item.component)
    ]


def item_parts(catalog_item: CatalogItem | None = None, option_ids=(), component=None):
    """[(component, quantity per unit)] a line takes from stock: what the price list item and
    its ticked options are made of, else the warehouse component itself."""
    if catalog_item is not None:
        wanted = {str(option_id) for option_id in option_ids or ()}
        return [
            (link.component, link.quantity)
            for link in catalog_item.components.select_related("component")
            if link.option_id is None or str(link.option_id) in wanted
        ]
    if component is not None:
        return [(component, Decimal(1))]
    return []


def material_costs(order: Order) -> dict:
    """{"by_item": {item id: stock cost of one unit}, "stock": all material, "free": material of no item}."""
    by_item: dict[int, Decimal] = {}
    stock = Decimal(0)
    free = Decimal(0)
    items = {item.id: item for item in order.items.all()}
    for material in order.materials.all():
        unit_cost = to_decimal(material.unit_cost)
        if material.order_item_id is not None:
            item = items.get(material.order_item_id)
            by_item[material.order_item_id] = by_item.get(material.order_item_id, Decimal(0)) + (
                material.quantity * unit_cost
            )
            if item is not None:
                stock += material.quantity * item.quantity * unit_cost
        else:
            stock += material.quantity * unit_cost
            free += material.quantity * unit_cost
    return {"by_item": by_item, "stock": money(stock), "free": money(free)}


def material_availability(order: Order) -> dict[int, dict]:
    """{material id: on hand / free in the order's warehouse}, not counting the order's own hold."""
    from nextintranet_warehouse.services.availability import component_availability

    materials = list(order.materials.all())
    if not materials:
        return {}
    exclude = {(SOURCE, str(material.id)) for material in materials}
    availability = component_availability(
        {material.component_id for material in materials}, exclude=exclude, include_incoming=False
    )
    result = {}
    # Lines of the same component share its stock: a later line sees what the earlier ones left.
    taken: dict = {}
    for material in materials:
        stock = availability.get(material.component_id)
        if stock is None:
            continue
        bucket = stock.in_warehouse(order.stock_warehouse_id) if order.stock_warehouse_id else stock
        before = taken.get(material.component_id, 0.0)
        result[material.id] = {"on_hand": bucket.on_hand, "free": bucket.free - before}
        taken[material.component_id] = before + float(material.total_quantity)
    return result


def stock_state(order: Order) -> str:
    if order.stock_issued_at:
        return "issued"
    if order.stock_reserved_at and order.status != OrderStatus.CANCELLED:
        return "reserved"
    return "none"


# -- shortages and purchase requests ----------------------------------------
#
# What the order needs and the warehouse cannot give can be requested for purchase. A request
# is a PurchaseRequest tagged `source = {"type": "sales", "order_id", "component_id"}`; an order
# has at most one *open* request per component (not yet on a purchase), and asking again
# updates it. Requests on a purchase that is not completed yet count as ordered: that stock is
# on its way and is not requested again.

REQUEST_SOURCE = "sales"


def _bucket(stock, warehouse_id):
    """On hand / free / incoming of one component in the warehouse, or everywhere without one."""
    if stock is None:
        return {"on_hand": 0.0, "free": 0.0, "incoming": 0.0}
    if warehouse_id:
        bucket = stock.in_warehouse(warehouse_id)
        return {"on_hand": bucket.on_hand, "free": bucket.free, "incoming": bucket.incoming}
    return {
        "on_hand": stock.on_hand,
        "free": stock.free,
        "incoming": sum(bucket.incoming for bucket in stock.stock.values()),
    }


def material_requests(order: Order) -> dict:
    """{component id: {"requested": open request quantity, "ordered": on a running purchase,
    "request_id": the open request}} of the order's purchase requests."""
    from nextintranet_warehouse.models.purchase import PurchaseRequest, PurchaseStatus

    result: dict = {}
    requests = PurchaseRequest.objects.filter(source__type=REQUEST_SOURCE, source__order_id=str(order.pk)).select_related(
        "purchase"
    )
    for request in requests:
        entry = result.setdefault(request.component_id, {"requested": 0, "ordered": 0, "request_id": None})
        if request.purchase_id is None:
            entry["requested"] += request.quantity
            entry["request_id"] = str(request.id)
        elif request.purchase.status != PurchaseStatus.COMPLETED:
            entry["ordered"] += request.quantity
    return result


def material_shortages(order: Order) -> list[dict]:
    """Per component of the not yet issued material: what is needed, what the warehouse has
    free besides this order, what is on its way and what is still missing."""
    from nextintranet_warehouse.services.availability import component_availability

    if order.stock_issued_at:
        return []
    materials = list(order.materials.select_related("component", "order_item"))
    if not materials:
        return []
    needed: dict = {}
    names: dict = {}
    kits: dict = {}
    for material in materials:
        needed[material.component_id] = needed.get(material.component_id, 0.0) + float(material.total_quantity)
        names[material.component_id] = material.component.name
        kits[material.component_id] = material.component.is_kit
    availability = component_availability(
        set(needed), exclude={(SOURCE, str(material.id)) for material in materials}, include_incoming=True
    )
    requests = material_requests(order)
    rows = []
    for component_id, quantity in needed.items():
        bucket = _bucket(availability.get(component_id), order.stock_warehouse_id)
        request = requests.get(component_id, {})
        missing = max(0.0, quantity - max(bucket["free"], 0.0))
        rows.append(
            {
                "component_id": str(component_id),
                "component_name": names[component_id],
                # A kit's free stock counts what its parts can make; it is requested as parts.
                "is_kit": kits[component_id],
                "needed": quantity,
                "on_hand": bucket["on_hand"],
                "free": bucket["free"],
                "incoming": bucket["incoming"],
                "missing": missing,
                "requested": request.get("requested", 0),
                "ordered": request.get("ordered", 0),
                "request_id": request.get("request_id"),
                # What a purchase request would still have to cover.
                "to_request": max(0, math.ceil(missing - request.get("ordered", 0) - 1e-9)),
            }
        )
    return rows


def _purchase_needs(order: Order) -> list[dict]:
    """[{component_id, quantity}] to request for purchase: what the order lacks, with a kit
    broken down into the plain parts it is made of (kits themselves are never bought).

    A kit's demand beyond its free assembled stock needs all of its parts, so those are
    weighed against the parts' free stock together with the order's own need of them.
    """
    from nextintranet_warehouse.services.availability import component_availability
    from nextintranet_warehouse.services.kits import KitGraph

    graph = KitGraph.load()
    materials = list(order.materials.select_related("order_item"))
    needed: dict = {}
    for material in materials:
        needed[material.component_id] = needed.get(material.component_id, 0.0) + float(material.total_quantity)
    exclude = {(SOURCE, str(material.id)) for material in materials}
    kit_ids = [cid for cid in needed if graph is not None and graph.is_kit(cid)]
    leaf_ids = set(needed) - set(kit_ids)
    for kit_id in kit_ids:
        leaf_ids |= set(graph.leaves(kit_id))
    availability = component_availability(set(needed) | leaf_ids, exclude=exclude, include_incoming=False)

    def bucket(component_id):
        stock = availability[component_id]
        return stock.in_warehouse(order.stock_warehouse_id) if order.stock_warehouse_id else stock

    demand: dict = {cid: qty for cid, qty in needed.items() if cid not in kit_ids}
    for kit_id in kit_ids:
        kit = bucket(kit_id)
        assembled_free = max(kit.on_hand - kit.reserved, 0.0)
        kits_to_make = max(needed[kit_id] - assembled_free, 0.0)
        if kits_to_make <= 0:
            continue
        for leaf, per_kit in graph.leaves(kit_id, Decimal(str(kits_to_make))).items():
            demand[leaf] = demand.get(leaf, 0.0) + float(per_kit)
    requests = material_requests(order)
    result = []
    for component_id, quantity in demand.items():
        missing = quantity - max(bucket(component_id).free, 0.0)
        to_request = math.ceil(missing - requests.get(component_id, {}).get("ordered", 0) - 1e-9)
        if to_request > 0:
            result.append({"component_id": str(component_id), "quantity": to_request})
    return result


@transaction.atomic
def request_missing_material(order: Order, user=None) -> list:
    """Create or update the open purchase request of every component the order is short of;
    a kit is requested as its parts."""
    from nextintranet_warehouse.models.purchase import PurchaseRequest

    order = Order.objects.select_for_update().get(pk=order.pk)
    ensure_material_editable(order)
    needs = _purchase_needs(order)
    if not needs:
        raise ValidationError("Nothing is missing: the warehouse has the material or it is already ordered.")
    description = f"Sales order {order.number}" + (f" {order.title}" if order.title else "")
    if order.customer_id:
        description += f" ({order.customer.name})"
    result = []
    for row in needs:
        request = PurchaseRequest.objects.filter(
            purchase__isnull=True,
            source__type=REQUEST_SOURCE,
            source__order_id=str(order.pk),
            source__component_id=row["component_id"],
        ).first() or PurchaseRequest(
            component_id=row["component_id"],
            requested_by=_user(user),
            source={
                "type": REQUEST_SOURCE,
                "order_id": str(order.pk),
                "order_number": order.number,
                "component_id": row["component_id"],
            },
        )
        request.quantity = row["quantity"]
        request.target_location = order.stock_warehouse
        request.description = description
        request.save()
        result.append(request)
    return result


def check_parts(order: Order, parts, quantity=1, user=None) -> dict:
    """Whether the warehouse can give what a new line would take, before it is added.

    `parts` is [(component, per unit)] (see `item_parts`). Free stock is counted in the order's
    warehouse (else the user's home one, else everywhere), besides other holds and besides
    what this order already needs of the same component.
    """
    from nextintranet_warehouse.models.warehouse import Warehouse
    from nextintranet_warehouse.services.availability import component_availability, default_warehouse_for_user

    warehouse_id = order.stock_warehouse_id or default_warehouse_for_user(_user(user))
    quantity = float(to_decimal(quantity, "1"))
    taken: dict = {}
    if not order.stock_issued_at:
        for material in order.materials.select_related("order_item"):
            taken[material.component_id] = taken.get(material.component_id, 0.0) + float(material.total_quantity)
    exclude = {(SOURCE, str(material_id)) for material_id in order.materials.values_list("id", flat=True)}
    availability = component_availability({component.pk for component, _ in parts}, exclude=exclude)
    lines = []
    for component, per_unit in parts:
        bucket = _bucket(availability.get(component.pk), warehouse_id)
        free = bucket["free"] - taken.get(component.pk, 0.0)
        needed = float(per_unit) * quantity
        taken[component.pk] = taken.get(component.pk, 0.0) + needed
        lines.append(
            {
                "component_id": str(component.pk),
                "component_name": component.name,
                "per_unit": float(per_unit),
                "needed": needed,
                "on_hand": bucket["on_hand"],
                "free": free,
                "incoming": bucket["incoming"],
                "enough": free >= needed - 1e-9,
            }
        )
    warehouse = Warehouse.objects.filter(pk=warehouse_id).first() if warehouse_id else None
    return {
        "warehouse_id": str(warehouse_id) if warehouse_id else None,
        "warehouse_name": warehouse.full_path if warehouse else None,
        "lines": lines,
        "enough": all(line["enough"] for line in lines),
    }


# -- reserve / release -----------------------------------------------------

@transaction.atomic
def reserve_stock(order: Order, user=None, warehouse_id=None) -> Order:
    order = Order.objects.select_for_update().get(pk=order.pk)
    ensure_material_editable(order)
    if not order.materials.exists():
        raise ValidationError("The order has no stock material to reserve.")
    _set_warehouse(order, resolve_warehouse(order, user, warehouse_id))
    if order.stock_reserved_at is None:
        order.stock_reserved_at = timezone.now()
        order.stock_reserved_by = _user(user)
        order.save(update_fields=["stock_reserved_at", "stock_reserved_by", "updated_at"])
        _log_hold(order, "reservation_created", user, "holds its material")
    return order


@transaction.atomic
def release_stock(order: Order, user=None) -> Order:
    order = Order.objects.select_for_update().get(pk=order.pk)
    if order.stock_reserved_at is not None:
        order.stock_reserved_at = None
        order.stock_reserved_by = None
        order.save(update_fields=["stock_reserved_at", "stock_reserved_by", "updated_at"])
        if not order.stock_issued_at:
            _log_hold(order, "reservation_deleted", user, "released its material")
    return order


def _log_hold(order: Order, activity_type: str, user, verb: str):
    """One activity entry per component, so the hold shows in each component's log."""
    from nextintranet_warehouse.services.activity import log_activity

    where = order.stock_warehouse.full_path if order.stock_warehouse_id else "any warehouse"
    seen = set()
    for material in order.materials.select_related("component"):
        if material.component_id in seen:
            continue
        seen.add(material.component_id)
        log_activity(
            activity_type=activity_type,
            source="system",
            component=material.component,
            user=_user(user),
            description=f"Sales order {order.number} {verb} in {where}",
            metadata={ISSUE_META_KEY: str(order.id)},
        )


# -- issue / return --------------------------------------------------------

@transaction.atomic
def issue_stock(order: Order, user=None, warehouse_id=None) -> Order:
    """Book every material line out of stock, oldest packets first.

    A kit takes its assembled packets first and its parts for the rest (see
    `nextintranet_warehouse.services.kits`). Nothing is booked when any line lacks stock:
    the error names what is missing. The lines' unit costs become what the stock was
    actually worth.
    """
    from nextintranet_warehouse.services.kits import ConsumptionPlanner, book, missing_text

    from .services import base_currency, convert_amount, currency_rates

    order = Order.objects.select_for_update().get(pk=order.pk)
    if order.stock_issued_at:
        raise ValidationError("The material is already issued from stock.")
    if order.status == OrderStatus.CANCELLED:
        raise ValidationError("A cancelled order issues nothing.")
    materials = list(order.materials.select_related("component", "order_item"))
    if not materials:
        raise ValidationError("The order has no stock material to issue.")
    warehouse = resolve_warehouse(order, user, warehouse_id)
    _set_warehouse(order, warehouse)

    # Several lines of one component (or kits sharing parts) draw on the same packets.
    planner = ConsumptionPlanner(warehouse, lock=True)
    plans, shortages = [], []
    for material in materials:
        needed = to_decimal(material.total_quantity)
        takes, missing = planner.plan(material.component_id, needed)
        if missing:
            if list(missing) == [material.component_id]:
                have = needed - missing[material.component_id]
                shortages.append(f"{material.component.name}: {have.normalize():f} of {needed.normalize():f}")
            else:
                shortages.append(f"{material.component.name} (missing {missing_text(missing)})")
        plans.append((material, needed, takes))
    if shortages:
        where = f" in {warehouse.full_path}" if warehouse is not None else ""
        raise ValidationError(f"Not enough stock{where}. " + "; ".join(shortages) + ".")

    base, rates = base_currency(), currency_rates()
    actor = _user(user)
    for material, needed, takes in plans:
        _operations, value = book(
            takes,
            "sell",
            description=f"Sales order {order.number}: {material.component.name}",
            metadata={ISSUE_META_KEY: str(order.id), "material_id": material.id},
            reference=order.id,
            author=actor,
        )
        material.issued_quantity = needed
        fields = ["issued_quantity"]
        if value > 0 and needed > 0:
            unit_cost = convert_amount(value / needed, base, order.currency, rates)
            material.unit_cost = unit_cost if unit_cost is not None else value / needed
            fields.append("unit_cost")
        material.save(update_fields=fields)

    order.stock_issued_at = timezone.now()
    order.stock_issued_by = actor
    order.save(update_fields=["stock_issued_at", "stock_issued_by", "updated_at"])
    return order


@transaction.atomic
def return_stock(order: Order, user=None) -> Order:
    """Put the issued material back: the issue operations are zeroed, so the history stays."""
    from nextintranet_warehouse.models.component import StockOperation

    order = Order.objects.select_for_update().get(pk=order.pk)
    if not order.stock_issued_at:
        raise ValidationError("Nothing was issued from stock for this order.")
    operations = StockOperation.objects.filter(
        reference=order.id, operation_type="sell", **{f"metadata__{ISSUE_META_KEY}": str(order.id)}
    ).exclude(quantity=0)
    for operation in operations:
        original = operation.quantity
        operation.quantity = 0
        operation.description = f"{operation.description or ''} (returned to stock, was {original:g})".strip()
        operation.save(update_fields=["quantity", "description"])
    order.materials.update(issued_quantity=None)
    order.stock_issued_at = None
    order.stock_issued_by = None
    order.save(update_fields=["stock_issued_at", "stock_issued_by", "updated_at"])
    return order
