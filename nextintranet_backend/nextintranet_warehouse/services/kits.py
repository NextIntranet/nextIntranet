"""Kits: components made of other components.

A kit (`Component.is_kit` with `KitPart` rows) is stocked in two ways at once:

* **assembled** - ordinary packets of the kit, put together in advance (`assemble`) and
  taken apart again with `disassemble`;
* **live** - what its free parts can still make. Parts may be kits themselves; they are
  expanded down to plain components, a nested kit's own assembled stock first.

Using a kit (a reservation, a sales order, a BOM placement) takes assembled kits first and
the parts for the rest. `availability.component_availability` pushes the part of a kit
reservation its assembled stock cannot cover down onto the parts, and counts what the parts
can make into the kit's free stock; `ConsumptionPlanner` does the same when stock is booked
out.
"""
from __future__ import annotations

import math
from collections import defaultdict
from decimal import Decimal
from typing import Any, Iterable

from django.core.exceptions import ValidationError
from django.db import transaction

#: Within this much of a whole kit counts as whole (float noise).
_EPSILON = 1e-9


def _decimal(value, default="0") -> Decimal:
    if value in (None, ""):
        return Decimal(default)
    if isinstance(value, Decimal):
        return value
    return Decimal(str(value))


class KitGraph:
    """Every kit and its parts, read once."""

    def __init__(self):
        from ..models.component import Component
        from ..models.kit import KitPart

        self.parts: dict[Any, list[tuple[Any, Decimal]]] = defaultdict(list)
        self.parents: dict[Any, set] = defaultdict(set)
        rows = KitPart.objects.filter(kit__is_kit=True).order_by("position", "id").values_list(
            "kit_id", "part_id", "quantity"
        )
        for kit_id, part_id, quantity in rows:
            self.parts[kit_id].append((part_id, _decimal(quantity, "1")))
            self.parents[part_id].add(kit_id)
        self.names = dict(Component.objects.filter(id__in=list(self.parts)).values_list("id", "name"))

    @classmethod
    def load(cls) -> "KitGraph | None":
        """The graph, or None when there is no kit at all (the common case costs one query)."""
        from ..models.kit import KitPart

        if not KitPart.objects.filter(kit__is_kit=True).exists():
            return None
        return cls()

    def is_kit(self, component_id) -> bool:
        return bool(self.parts.get(component_id))

    def descendants(self, component_ids: Iterable) -> set:
        found: set = set()
        frontier = [cid for cid in component_ids if self.is_kit(cid)]
        while frontier:
            kit = frontier.pop()
            for part, _quantity in self.parts[kit]:
                if part not in found:
                    found.add(part)
                    frontier.append(part)
        return found

    def ancestors(self, component_ids: Iterable) -> set:
        found: set = set()
        frontier = list(component_ids)
        while frontier:
            component = frontier.pop()
            for kit in self.parents.get(component, ()):
                if kit not in found:
                    found.add(kit)
                    frontier.append(kit)
        return found

    def top_down(self, kit_ids: Iterable) -> list:
        """The kits ordered so that every kit comes before the kits it contains."""
        kit_ids = {kid for kid in kit_ids if self.is_kit(kid)}
        order: list = []
        done: set = set()

        def visit(kit, path):
            if kit in done or kit in path:
                return
            for parent in self.parents.get(kit, ()):
                if parent in kit_ids:
                    visit(parent, path | {kit})
            done.add(kit)
            order.append(kit)

        for kit in kit_ids:
            visit(kit, frozenset())
        return order

    def leaves(self, component_id, quantity: Decimal = Decimal(1)) -> dict:
        """{plain component: quantity} one kit is made of, nested kits expanded."""
        result: dict = defaultdict(Decimal)

        def walk(cid, qty, path):
            if not self.is_kit(cid) or cid in path:
                result[cid] += qty
                return
            for part, per_kit in self.parts[cid]:
                walk(part, qty * per_kit, path | {cid})

        walk(component_id, _decimal(quantity, "1"), frozenset())
        return dict(result)


# --------------------------------------------------------------------------- #
# Availability: reservations pushed onto parts, and what the parts can make
# --------------------------------------------------------------------------- #

def availability_scope(graph: KitGraph, component_ids: Iterable) -> set:
    """Components whose stock decides the availability of `component_ids`: the parts of a
    kit (what it can make) and the kits a component is part of (their reservations may
    hold it)."""
    ids = set(component_ids)
    ids |= graph.descendants(ids)
    ids |= graph.ancestors(ids)
    ids |= graph.descendants(ids)
    return ids


def apply_kits(result: dict, graph: KitGraph) -> None:
    """Complete `component_availability` for kits, in place.

    1. A reservation of a kit is covered by the kit's assembled stock in that warehouse
       first, entry by entry; what is left holds the kit's parts (as entries with the same
       source and reference, so they show up and are excluded like the original).
    2. Every kit bucket gets `buildable`: how many kits its parts can still make there,
       besides everything else that holds them, and `limited_by`, the part that runs out first.
    """
    from .availability import ReservationEntry, WarehouseStock

    kits = [kid for kid in graph.top_down(result) if kid in result]
    for kit in kits:
        availability = result[kit]
        for warehouse_id, bucket in list(availability.stock.items()):
            if warehouse_id is None:
                continue
            assembled = max(bucket.on_hand, 0.0)
            for entry in list(bucket.reservations):
                covered = min(assembled, entry.quantity)
                assembled -= covered
                over = entry.quantity - covered
                if over <= _EPSILON:
                    continue
                via = [*entry.meta.get("via_kit_ids", []), str(kit)]
                for part, per_kit in graph.parts[kit]:
                    part_availability = result.get(part)
                    if part_availability is None:
                        continue
                    part_availability._bucket(warehouse_id).reservations.append(
                        ReservationEntry(
                            source=entry.source,
                            ref_id=entry.ref_id,
                            component_id=part,
                            warehouse_id=warehouse_id,
                            quantity=over * float(per_kit),
                            label=f"{entry.label} (kit {graph.names.get(kit, '')})".strip(),
                            meta={**entry.meta, "via_kit_ids": via, "via_kit": graph.names.get(kit, "")},
                        )
                    )

    def bucket_of(component, warehouse_id) -> WarehouseStock:
        availability = result[component]
        if warehouse_id is None:
            return availability.stock.get(None) or WarehouseStock(None)
        return availability.in_warehouse(warehouse_id)

    memo: dict = {}

    def free_besides(component, warehouse_id, ignore: frozenset) -> float:
        """Free stock, not counting what kits in `ignore` push onto it."""
        key = (component, warehouse_id, ignore)
        if key in memo:
            return memo[key]
        bucket = bucket_of(component, warehouse_id)
        reserved = sum(
            entry.quantity
            for entry in bucket.reservations
            if not ignore.intersection(entry.meta.get("via_kit_ids", ()))
        )
        free = bucket.on_hand - reserved
        if graph.is_kit(component):
            free += can_make(component, warehouse_id, ignore)[0]
        memo[key] = free
        return free

    def can_make(kit, warehouse_id, ignore: frozenset) -> tuple[float, Any]:
        inner = ignore | {str(kit)}
        best, limiting = None, None
        for part, per_kit in graph.parts[kit]:
            if part not in result:
                return 0.0, part
            count = max(free_besides(part, warehouse_id, inner), 0.0) / float(per_kit)
            if best is None or count < best:
                best, limiting = count, part
        if best is None:
            return 0.0, None
        return float(math.floor(best + _EPSILON)), limiting

    for kit in kits:
        availability = result[kit]
        leaves = graph.leaves(kit)
        warehouse_ids = set(availability.stock)
        for leaf in leaves:
            if leaf in result:
                warehouse_ids |= set(result[leaf].stock)
        for warehouse_id in warehouse_ids:
            count, limiting = can_make(kit, warehouse_id, frozenset())
            bucket = availability._bucket(warehouse_id)
            bucket.buildable = count
            bucket.limited_by = limiting


# --------------------------------------------------------------------------- #
# Cost
# --------------------------------------------------------------------------- #

def component_cost(component, graph: KitGraph | None = None, _path=frozenset()) -> Decimal | None:
    """What one unit costs in the base currency: the last purchase price, else the internal
    price; a kit without its own price costs what its parts cost."""
    if component.is_kit and component.internal_price is None:
        graph = graph or KitGraph.load()
        if graph is not None and graph.is_kit(component.pk) and component.pk not in _path:
            from ..models.component import Component

            parts = {c.pk: c for c in Component.objects.filter(pk__in=[p for p, _ in graph.parts[component.pk]])}
            total = Decimal(0)
            for part_id, per_kit in graph.parts[component.pk]:
                cost = component_cost(parts[part_id], graph, _path | {component.pk})
                total += (cost or Decimal(0)) * per_kit
            return total
    cost = component.last_purchase_price()
    if cost is None:
        cost = component.internal_price
    return None if cost is None else _decimal(cost)


# --------------------------------------------------------------------------- #
# Booking stock out
# --------------------------------------------------------------------------- #

def warehouse_packets(component_id, warehouse=None, lock=False):
    """Stocked packets of a component that still hold something, oldest first; within the
    warehouse's subtree when one is given."""
    from ..models.component import Packet, PacketState

    from ..models.warehouse import Warehouse

    packets = Packet.objects.filter(component_id=component_id, state=PacketState.STOCKED, count__gt=0)
    if warehouse is not None:
        # Read the tree position afresh: inserting locations moves it.
        tree = Warehouse.objects.filter(pk=warehouse.pk).values("tree_id", "lft", "rght").first()
        if tree is None:
            return []
        packets = packets.filter(
            location__tree_id=tree["tree_id"],
            location__lft__gte=tree["lft"],
            location__rght__lte=tree["rght"],
        )
    if lock:
        packets = packets.select_for_update(of=("self",))
    return list(packets.select_related("component").order_by("date_added", "id"))


class ConsumptionPlanner:
    """Which packets to take a quantity of a component from: its own packets, oldest first;
    for a kit, what its assembled packets do not cover comes from its parts.

    One planner serves several components, so lines sharing packets do not take the same
    stock twice. Nothing is booked until `book` is called.
    """

    def __init__(self, warehouse=None, lock=False, graph: KitGraph | None = None):
        self.warehouse = warehouse
        self.lock = lock
        self.graph = graph if graph is not None else KitGraph.load()
        self._packets: dict = {}
        self._taken: dict = defaultdict(Decimal)

    def _packets_of(self, component_id):
        if component_id not in self._packets:
            self._packets[component_id] = warehouse_packets(component_id, self.warehouse, self.lock)
        return self._packets[component_id]

    def is_kit(self, component_id) -> bool:
        return self.graph is not None and self.graph.is_kit(component_id)

    def plan(self, component_id, quantity, use_own=True, _path=frozenset()) -> tuple[list, dict]:
        """([(packet, quantity)], {component id: quantity missing})."""
        left = _decimal(quantity)
        takes: list = []
        missing: dict = defaultdict(Decimal)
        if use_own:
            for packet in self._packets_of(component_id):
                if left <= 0:
                    break
                free = _decimal(packet.count) - self._taken[packet.pk]
                take = min(free, left)
                if take > 0:
                    takes.append((packet, take))
                    self._taken[packet.pk] += take
                    left -= take
        if left > 0:
            if self.is_kit(component_id) and component_id not in _path:
                for part, per_kit in self.graph.parts[component_id]:
                    part_takes, part_missing = self.plan(part, left * per_kit, True, _path | {component_id})
                    takes.extend(part_takes)
                    for key, value in part_missing.items():
                        missing[key] += value
            else:
                missing[component_id] += left
        return takes, dict(missing)


def missing_text(missing: dict) -> str:
    """"Nut M1: 4, Screw M1: 2" for a planner's shortage."""
    from ..models.component import Component

    names = dict(Component.objects.filter(pk__in=list(missing)).values_list("id", "name"))
    return ", ".join(f"{names.get(cid, cid)}: {_decimal(qty).normalize():f}" for cid, qty in missing.items())


def book(takes, operation_type: str, *, description: str, metadata: dict, reference=None, author=None):
    """Book planned takes out of their packets; returns (operations, value in base currency)."""
    from ..models.component import StockOperation

    operations, value = [], Decimal(0)
    for packet, take in takes:
        unit_price = float(packet.itemValue) if packet.itemValue else None
        value += take * _decimal(packet.itemValue)
        operations.append(
            StockOperation.objects.create(
                packet=packet,
                reference=reference,
                operation_type=operation_type,
                quantity=-float(take),
                relative_quantity=True,
                unit_price=unit_price,
                description=description,
                metadata={**metadata, "component_id": str(packet.component_id)},
                author=author,
            )
        )
    return operations, value


# --------------------------------------------------------------------------- #
# Assembling and taking apart
# --------------------------------------------------------------------------- #

def _user(user):
    return user if user is not None and getattr(user, "is_authenticated", False) else None


def _storage(location):
    from ..models.warehouse import Warehouse

    location = Warehouse.objects.filter(pk=location.pk).first() if location is not None else None
    if location is None or not (location.can_store_items or location.is_warehouse):
        raise ValidationError("Choose a location that can store items.")
    return location


def _packet_at(component, location):
    """A stocked packet of the component right at the location, or a new one."""
    from ..models.component import Packet, PacketState

    packet = (
        Packet.objects.filter(component=component, location=location, state=PacketState.STOCKED)
        .order_by("-date_added", "-id")
        .first()
    )
    if packet is None:
        packet = Packet.objects.create(component=component, location=location, state=PacketState.STOCKED)
    return packet


@transaction.atomic
def assemble(kit, count, location, user=None):
    """Put `count` kits together from parts in the location's warehouse.

    The parts are booked out (a nested kit's assembled stock first, then its parts), and the
    kits go into a packet at the location, priced at what the parts were worth.
    """
    from ..models.component import StockOperation

    graph = KitGraph.load()
    if graph is None or not graph.is_kit(kit.pk):
        raise ValidationError("This component is not a kit with parts.")
    count = _decimal(count)
    if count <= 0:
        raise ValidationError("The count must be more than zero.")
    location = _storage(location)
    warehouse = location.warehouse or location

    planner = ConsumptionPlanner(warehouse, lock=True, graph=graph)
    takes, missing = [], {}
    for part, per_kit in graph.parts[kit.pk]:
        part_takes, part_missing = planner.plan(part, count * per_kit)
        takes.extend(part_takes)
        for key, value in part_missing.items():
            missing[key] = missing.get(key, Decimal(0)) + value
    if missing:
        raise ValidationError(f"Not enough parts in {warehouse.full_path}: {missing_text(missing)}.")

    packet = _packet_at(kit, location)
    description = f"Assembled {count.normalize():f} × {kit.name}"
    _operations, value = book(
        takes, "remove", description=description, metadata={"kit_assembly": str(packet.pk), "kit_id": str(kit.pk)},
        reference=packet.pk, author=_user(user),
    )
    StockOperation.objects.create(
        packet=packet,
        reference=packet.pk,
        operation_type="add",
        quantity=float(count),
        relative_quantity=True,
        unit_price=float(value / count) if value > 0 else None,
        description=description,
        metadata={"kit_assembly": str(packet.pk), "kit_id": str(kit.pk)},
        author=_user(user),
    )
    packet.refresh_from_db()
    return packet


@transaction.atomic
def disassemble(packet, count, user=None):
    """Take `count` assembled kits of a packet apart: their parts go into packets at the
    same location."""
    from ..models.component import Component, Packet, StockOperation

    packet = Packet.objects.select_for_update(of=("self",)).select_related("component", "location").get(pk=packet.pk)
    kit = packet.component
    graph = KitGraph.load()
    if graph is None or not graph.is_kit(kit.pk):
        raise ValidationError("This packet does not hold a kit with parts.")
    count = _decimal(count)
    if count <= 0:
        raise ValidationError("The count must be more than zero.")
    if count > _decimal(packet.count):
        raise ValidationError(f"The packet holds only {_decimal(packet.count).normalize():f}.")
    location = _storage(packet.location)

    description = f"Took apart {count.normalize():f} × {kit.name}"
    metadata = {"kit_disassembly": str(packet.pk), "kit_id": str(kit.pk)}
    StockOperation.objects.create(
        packet=packet,
        reference=packet.pk,
        operation_type="remove",
        quantity=-float(count),
        relative_quantity=True,
        unit_price=float(packet.itemValue) if packet.itemValue else None,
        description=description,
        metadata=metadata,
        author=_user(user),
    )
    parts = {c.pk: c for c in Component.objects.filter(pk__in=[p for p, _ in graph.parts[kit.pk]])}
    for part_id, per_kit in graph.parts[kit.pk]:
        part = parts[part_id]
        cost = component_cost(part, graph)
        StockOperation.objects.create(
            packet=_packet_at(part, location),
            reference=packet.pk,
            operation_type="add",
            quantity=float(count * per_kit),
            relative_quantity=True,
            unit_price=float(cost) if cost else None,
            description=description,
            metadata=metadata,
            author=_user(user),
        )
    packet.refresh_from_db()
    return packet


# --------------------------------------------------------------------------- #
# Parts
# --------------------------------------------------------------------------- #

@transaction.atomic
def set_part(kit, part, quantity=None, note=None, kit_part=None):
    """Add a part to a kit or change one; refuses a part that would make the kit contain
    itself. Makes the component a kit."""
    from ..models.kit import KitPart

    if kit_part is None:
        kit_part = KitPart.objects.filter(kit=kit, part=part).first() or KitPart(
            kit=kit, part=part, position=(KitPart.objects.filter(kit=kit).count() + 1)
        )
    elif part is not None:
        kit_part.part = part
    if quantity not in (None, ""):
        kit_part.quantity = _decimal(quantity)
    if note is not None:
        kit_part.note = note
    kit_part.full_clean(exclude=["kit", "part"])
    kit_part.clean()
    kit_part.save()
    if not kit.is_kit:
        kit.is_kit = True
        kit.save(update_fields=["is_kit"])
    return kit_part


def kit_detail(component, warehouse_names: dict | None = None) -> dict | None:
    """The kit block of a component's detail: parts, cost and what can be made where."""
    from .availability import component_availability, warehouses

    if not component.is_kit:
        return None
    graph = KitGraph.load()
    parts = list(component.kit_parts.select_related("part").order_by("position", "id"))
    part_ids = [kit_part.part_id for kit_part in parts]
    availability = component_availability([component.pk, *part_ids], include_incoming=False)
    names = warehouse_names if warehouse_names is not None else warehouses()
    own = availability[component.pk]
    per_warehouse = []
    for warehouse_id, bucket in own.stock.items():
        if warehouse_id is None and not bucket.on_hand and not bucket.buildable:
            continue
        stock = own.in_warehouse(warehouse_id)
        limiting = next((kp for kp in parts if kp.part_id == bucket.limited_by), None)
        per_warehouse.append(
            {
                "warehouse_id": str(warehouse_id) if warehouse_id else None,
                "warehouse_name": names.get(warehouse_id, {}).get("full_path") if warehouse_id else None,
                "assembled": stock.on_hand,
                "can_make": bucket.buildable,
                "reserved": stock.reserved,
                "free": stock.free,
                "limited_by_id": str(bucket.limited_by) if bucket.limited_by else None,
                "limited_by_name": limiting.part.name if limiting else None,
            }
        )
    per_warehouse.sort(key=lambda row: row["warehouse_name"] or "~")
    cost = component_cost(component, graph)
    return {
        "parts": [
            {
                "id": str(kit_part.id),
                "part_id": str(kit_part.part_id),
                "part_name": kit_part.part.name,
                "part_is_kit": kit_part.part.is_kit,
                "quantity": str(kit_part.quantity.normalize()),
                "note": kit_part.note,
                "free": availability[kit_part.part_id].free,
            }
            for kit_part in parts
        ],
        "leaves": [
            {"component_id": str(cid), "quantity": float(qty)}
            for cid, qty in (graph.leaves(component.pk).items() if graph else [])
        ],
        "cost": float(cost) if cost is not None else None,
        "cost_is_computed": component.internal_price is None,
        "warehouses": per_warehouse,
    }
