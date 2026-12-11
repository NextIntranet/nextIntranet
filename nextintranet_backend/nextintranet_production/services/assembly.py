"""Assembly guides, tracked builds and booking the finished product into the warehouse.

Guide format (Markdown):

    Intro text, shown above the steps.

    ## Mount the base plate
    Take {{part:3f2a…-uuid qty=4}} and screw them into the corners.

    ## Wire the switch
    …

Every level-2 heading starts a step (headings inside fenced code blocks are ignored).
A `{{part:<ref> qty=<n>}}` token names a warehouse item and the quantity used per built
unit; `qty` defaults to 1. `<ref>` is a component id, or anything the scanner lookup
resolves (packet id, identifier, MPN, exact name).
"""
from __future__ import annotations

import re
import uuid
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from typing import Any

from django.db import transaction
from django.db.models import Sum
from django.utils import timezone

from nextintranet_warehouse.models.component import Component, Packet, PacketState, StockOperation
from nextintranet_warehouse.models.warehouse import Warehouse
from nextintranet_warehouse.services.activity import log_activity

from ..models import (
    AssemblyGuide,
    AssemblyRun,
    AssemblyRunPart,
    AssemblyRunStep,
    Production,
    ProductionOutput,
    Template,
)
from .bom import _fallback_packet, safe_float


class AssemblyError(Exception):
    """A request that cannot be carried out; the message is shown to the user."""


PART_TOKEN_RE = re.compile(
    r"\{\{\s*part\s*:\s*(?P<ref>[^}]+?)(?:\s+qty\s*=\s*(?P<qty>[0-9]+(?:[.,][0-9]+)?))?\s*\}\}",
    re.IGNORECASE,
)
_STEP_HEADING_RE = re.compile(r"^##\s+(?P<title>.+?)\s*#*\s*$")
_FENCE_RE = re.compile(r"^\s*(```|~~~)")


@dataclass
class ParsedPart:
    ref: str
    qty: Decimal
    component: Component | None = None


@dataclass
class ParsedStep:
    position: int
    title: str
    body: str
    parts: list[ParsedPart] = field(default_factory=list)


@dataclass
class ParsedGuide:
    intro: str
    steps: list[ParsedStep]
    warnings: list[str]


def _parse_qty(raw: str | None) -> Decimal:
    if not raw:
        return Decimal("1")
    try:
        value = Decimal(raw.replace(",", "."))
    except InvalidOperation:
        return Decimal("1")
    return value if value > 0 else Decimal("1")


def _resolve_refs(refs: set[str]) -> dict[str, Component | None]:
    resolved: dict[str, Component | None] = {}
    uuids: dict[str, uuid.UUID] = {}
    for ref in refs:
        try:
            uuids[ref] = uuid.UUID(ref)
        except ValueError:
            pass
    by_id = {c.id: c for c in Component.objects.filter(id__in=list(uuids.values()))}
    for ref in refs:
        component = by_id.get(uuids[ref]) if ref in uuids else None
        if component is None:
            from nextintranet_backend.identifier_lookup import resolve_identifier_objects

            for obj in resolve_identifier_objects(ref):
                if isinstance(obj, Component):
                    component = obj
                    break
                if isinstance(obj, Packet):
                    component = obj.component
                    break
        resolved[ref] = component
    return resolved


def parse_guide(content: str, *, resolve: bool = True) -> ParsedGuide:
    """Split a guide into steps and resolve the parts each step uses."""
    intro_lines: list[str] = []
    steps: list[ParsedStep] = []
    current: dict[str, Any] | None = None
    in_fence = False

    for line in (content or "").replace("\r\n", "\n").split("\n"):
        if _FENCE_RE.match(line):
            in_fence = not in_fence
        heading = None if in_fence else _STEP_HEADING_RE.match(line)
        if heading:
            current = {"title": heading.group("title").strip(), "lines": []}
            steps.append(current)  # type: ignore[arg-type]
            continue
        (current["lines"] if current is not None else intro_lines).append(line)

    parsed_steps: list[ParsedStep] = []
    refs: set[str] = set()
    for index, raw in enumerate(steps, start=1):
        body = "\n".join(raw["lines"]).strip("\n")  # type: ignore[index]
        parts = [
            ParsedPart(ref=match.group("ref"), qty=_parse_qty(match.group("qty")))
            for match in PART_TOKEN_RE.finditer(body)
        ]
        refs.update(part.ref for part in parts)
        parsed_steps.append(ParsedStep(position=index, title=raw["title"][:500], body=body, parts=parts))  # type: ignore[index]

    resolved = _resolve_refs(refs) if refs and resolve else {}
    warnings: list[str] = []
    for step in parsed_steps:
        for part in step.parts:
            part.component = resolved.get(part.ref)
            if resolve and part.component is None:
                warnings.append(f"Step {step.position} ({step.title}): unknown warehouse item '{part.ref}'.")
    if not parsed_steps:
        warnings.append('The guide has no steps. Start each step with a "## " heading.')
    return ParsedGuide(intro="\n".join(intro_lines).strip("\n"), steps=parsed_steps, warnings=warnings)


def _stock_by_component(component_ids) -> dict[Any, float]:
    rows = (
        Packet.objects.filter(component_id__in=list(component_ids), is_active=True)
        .values("component_id")
        .annotate(total=Sum("count"))
    )
    return {row["component_id"]: safe_float(row["total"]) for row in rows}


FILE_REF_RE = re.compile(r"\]\(\s*file:(?P<name>[^)\s]+)")


def referenced_file_names(content: str) -> list[str]:
    return [match.group("name") for match in FILE_REF_RE.finditer(content or "")]


def guide_preview(content: str, qty: int = 1, file_names: set[str] | None = None) -> dict[str, Any]:
    """Parsed guide as JSON: steps, parts with names and stock, and a bill of material."""
    parsed = parse_guide(content)
    if file_names is not None:
        for name in dict.fromkeys(referenced_file_names(content)):
            if name not in file_names:
                parsed.warnings.append(f"File '{name}' is not uploaded to this guide.")
    component_ids = {p.component.id for s in parsed.steps for p in s.parts if p.component}
    stock = _stock_by_component(component_ids) if component_ids else {}

    totals: dict[Any, dict[str, Any]] = {}
    steps = []
    for step in parsed.steps:
        parts = []
        for part in step.parts:
            component = part.component
            parts.append(
                {
                    "ref": part.ref,
                    "qty_per_unit": float(part.qty),
                    "component_id": str(component.id) if component else None,
                    "component_name": component.name if component else None,
                }
            )
            if component:
                row = totals.setdefault(
                    component.id,
                    {
                        "component_id": str(component.id),
                        "component_name": component.name,
                        "unit_type": component.unit_type,
                        "qty_per_unit": 0.0,
                        "in_stock": stock.get(component.id, 0.0),
                    },
                )
                row["qty_per_unit"] += float(part.qty)
        steps.append({"position": step.position, "title": step.title, "body": step.body, "parts": parts})

    materials = sorted(totals.values(), key=lambda row: row["component_name"].lower())
    for row in materials:
        row["qty_total"] = row["qty_per_unit"] * qty
        row["missing"] = max(0.0, row["qty_total"] - row["in_stock"])
    return {"intro": parsed.intro, "steps": steps, "materials": materials, "warnings": parsed.warnings}


# --------------------------------------------------------------------------- runs


@transaction.atomic
def create_run(guide: AssemblyGuide, *, name: str = "", qty: int = 1, planned_date=None) -> AssemblyRun:
    parsed = parse_guide(guide.content)
    if not parsed.steps:
        raise AssemblyError('The guide has no steps. Start each step with a "## " heading.')
    if qty < 1:
        raise AssemblyError("Quantity must be at least 1.")

    run = AssemblyRun.objects.create(
        guide=guide,
        production=guide.production,
        name=name.strip() or f"{guide.name} ({timezone.localdate():%Y-%m-%d})",
        qty=qty,
        planned_date=planned_date,
        guide_version=guide.version or "",
        content_snapshot=guide.content,
        output_component=guide.effective_output_component,
    )
    for step in parsed.steps:
        run_step = AssemblyRunStep.objects.create(run=run, position=step.position, title=step.title, body=step.body)
        for index, part in enumerate(step.parts, start=1):
            AssemblyRunPart.objects.create(
                step=run_step,
                run=run,
                position=index,
                ref=part.ref,
                component=part.component,
                qty_per_unit=part.qty,
            )
    return run


def _ensure_open(run: AssemblyRun) -> None:
    if run.is_closed:
        raise AssemblyError(f"This run is {run.status}.")


def part_required_qty(part: AssemblyRunPart) -> Decimal:
    return Decimal(part.qty_per_unit) * Decimal(part.run.qty)


def part_consumed_qty(part: AssemblyRunPart) -> float:
    op = part.stock_operation
    return abs(safe_float(op.quantity)) if op is not None else 0.0


def _consume_part(part: AssemblyRunPart, *, qty: float, packet: Packet | None, user) -> StockOperation:
    target = packet or part.packet or _fallback_packet(part.component)
    if target is None:
        raise AssemblyError(f"'{part.component.name}' has no packet in the warehouse to take {qty:g} from.")
    run, step = part.run, part.step
    operation = StockOperation.objects.create(
        packet=target,
        reference=run.id,
        operation_type="remove",
        quantity=-qty,
        relative_quantity=True,
        unit_price=float(target.itemValue) if target.itemValue is not None else None,
        description=f"Assembly: {run.name} / {step.position}. {step.title}",
        metadata={"assembly_run_id": str(run.id), "step_id": str(step.id), "part_id": str(part.id)},
        author=user if getattr(user, "is_authenticated", False) else None,
    )
    part.packet = target
    part.stock_operation = operation
    part.save(update_fields=["packet", "stock_operation"])
    return operation


def _revert_operation(operation: StockOperation | None, user, label: str) -> None:
    """Zero a booked operation, keeping the ledger row (same as returning a PCB placement)."""
    if operation is None or not safe_float(operation.quantity):
        return
    returned = abs(safe_float(operation.quantity))
    operation.quantity = 0
    if "(returned)" not in (operation.description or ""):
        operation.description = f"{operation.description or ''} (returned)".strip()
    actor = user if getattr(user, "is_authenticated", False) else None
    operation.metadata = {
        **(operation.metadata or {}),
        "reverted": True,
        "reverted_at": timezone.now().isoformat(),
        "reverted_by": str(actor.id) if actor else None,
    }
    operation.save()
    log_activity(
        activity_type="stock_operation",
        source="production",
        packet=operation.packet,
        stock_operation=operation,
        user=actor,
        description=label,
        metadata={"returned_qty": returned, **(operation.metadata or {})},
    )


def _mark_started(run: AssemblyRun) -> None:
    if run.status == "draft":
        run.status = "in_progress"
        run.started_at = run.started_at or timezone.now()
        run.save(update_fields=["status", "started_at"])


@transaction.atomic
def complete_step(step: AssemblyRunStep, user, overrides: dict[str, dict] | None = None) -> AssemblyRunStep:
    """Mark a step done and take its parts out of the warehouse.

    `overrides` maps a part id to `{"packet": <packet id>, "qty": <total quantity>}`; by
    default the full required quantity comes from the part's packet or the oldest packet
    with stock. A quantity of 0 books nothing for that part.
    """
    run = AssemblyRun.objects.select_for_update().get(pk=step.run_id)
    _ensure_open(run)
    step = AssemblyRunStep.objects.select_for_update().get(pk=step.pk)
    if step.status == "done":
        raise AssemblyError("This step is already done.")
    overrides = {str(k): v or {} for k, v in (overrides or {}).items()}

    for part in step.parts.select_related("component", "packet", "stock_operation", "run", "step"):
        if part.component is None or (part.stock_operation and safe_float(part.stock_operation.quantity)):
            continue
        override = overrides.get(str(part.id), {})
        qty = float(part_required_qty(part))
        if override.get("qty") not in (None, ""):
            try:
                qty = float(override["qty"])
            except (TypeError, ValueError):
                raise AssemblyError(f"Invalid quantity for '{part.component.name}'.")
            if qty < 0:
                raise AssemblyError(f"Quantity for '{part.component.name}' cannot be negative.")
        if qty == 0:
            continue
        packet = None
        if override.get("packet"):
            packet = Packet.objects.filter(pk=override["packet"], component=part.component).first()
            if packet is None:
                raise AssemblyError(f"The chosen packet does not hold '{part.component.name}'.")
        _consume_part(part, qty=qty, packet=packet, user=user)

    step.status = "done"
    step.completed_at = timezone.now()
    step.completed_by = user if getattr(user, "is_authenticated", False) else None
    step.save(update_fields=["status", "completed_at", "completed_by"])
    _mark_started(run)
    return step


@transaction.atomic
def skip_step(step: AssemblyRunStep, user) -> AssemblyRunStep:
    run = AssemblyRun.objects.select_for_update().get(pk=step.run_id)
    _ensure_open(run)
    if step.status == "done":
        raise AssemblyError("Reopen the step before skipping it.")
    step.status = "skipped"
    step.completed_at = timezone.now()
    step.completed_by = user if getattr(user, "is_authenticated", False) else None
    step.save(update_fields=["status", "completed_at", "completed_by"])
    _mark_started(run)
    return step


@transaction.atomic
def reopen_step(step: AssemblyRunStep, user) -> AssemblyRunStep:
    """Back to pending; the parts the step took are returned to their packets."""
    run = AssemblyRun.objects.select_for_update().get(pk=step.run_id)
    _ensure_open(run)
    for part in step.parts.select_related("stock_operation"):
        _revert_operation(part.stock_operation, user, "Returned assembly part")
    step.status = "pending"
    step.completed_at = None
    step.completed_by = None
    step.save(update_fields=["status", "completed_at", "completed_by"])
    return step


def run_material_cost(run: AssemblyRun) -> float:
    total = 0.0
    for part in run.parts.select_related("stock_operation"):
        op = part.stock_operation
        if op is not None and op.unit_price:
            total += abs(safe_float(op.quantity)) * float(op.unit_price)
    return total


def template_material_cost(template: Template) -> float:
    total = 0.0
    for line in template.components.prefetch_related("scans__stock_operation"):
        for scan in line.scans.all():
            op = scan.stock_operation
            if scan.mode == "placed" and op is not None and op.unit_price:
                total += abs(safe_float(op.quantity)) * float(op.unit_price)
    return total


# ------------------------------------------------------------------------ output


def resolve_location(location_id) -> Warehouse:
    if not location_id:
        raise AssemblyError("Choose the location the finished product goes to.")
    location = Warehouse.objects.filter(pk=location_id).first()
    if location is None:
        raise AssemblyError("Location not found.")
    if not location.can_store_items:
        raise AssemblyError(f"'{location.full_path}' cannot store items. Choose a storage position.")
    return location


def resolve_output_component(component_id, default: Component | None) -> Component:
    if component_id:
        component = Component.objects.filter(pk=component_id).first()
        if component is None:
            raise AssemblyError("Output item not found.")
        return component
    if default is None:
        raise AssemblyError(
            "No warehouse item for the finished product. Choose one, or set it on the product."
        )
    return default


@transaction.atomic
def stock_output(
    *,
    production: Production,
    component: Component,
    location: Warehouse,
    quantity: float,
    user,
    unit_price: float | None = None,
    template: Template | None = None,
    run: AssemblyRun | None = None,
    note: str = "",
) -> ProductionOutput:
    """Book finished products into a new packet of the output item."""
    if quantity <= 0:
        raise AssemblyError("Quantity must be greater than 0.")
    if component.unit_type == "int" and quantity != int(quantity):
        raise AssemblyError(f"'{component.name}' is counted in whole pieces.")
    source = run or template
    source_label = f"{'Assembly' if run else 'PCB series'}: {source.name}" if source else production.name
    actor = user if getattr(user, "is_authenticated", False) else None

    packet = Packet.objects.create(
        component=component,
        location=location,
        description=f"Produced — {source_label}",
        state=PacketState.STOCKED,
    )
    operation = StockOperation.objects.create(
        packet=packet,
        reference=source.id if source else production.id,
        operation_type="add",
        quantity=float(quantity),
        relative_quantity=True,
        unit_price=round(unit_price, 4) if unit_price else None,
        description=f"Production output — {source_label}",
        metadata={
            "production_id": str(production.id),
            **({"template_id": str(template.id)} if template else {}),
            **({"assembly_run_id": str(run.id)} if run else {}),
        },
        author=actor,
    )
    return ProductionOutput.objects.create(
        production=production,
        template=template,
        assembly_run=run,
        component=component,
        packet=packet,
        stock_operation=operation,
        quantity=Decimal(str(quantity)),
        unit_price=round(unit_price, 4) if unit_price else None,
        note=note or "",
        author=actor,
    )


@transaction.atomic
def revert_output(output: ProductionOutput, user) -> ProductionOutput:
    if output.reverted_at is not None:
        raise AssemblyError("This output was already taken back.")
    _revert_operation(output.stock_operation, user, "Production output taken back")
    packet = output.packet
    packet.refresh_from_db()
    if safe_float(packet.count) == 0 and not packet.operations.exclude(pk=output.stock_operation_id).exists():
        packet.state = PacketState.RETIRED
        packet.save(update_fields=["state", "is_active"])
    output.reverted_at = timezone.now()
    output.save(update_fields=["reverted_at"])
    return output


@transaction.atomic
def finish_run(
    run: AssemblyRun,
    user,
    *,
    stock: bool = True,
    quantity: float | None = None,
    location_id=None,
    component_id=None,
    note: str = "",
) -> tuple[AssemblyRun, ProductionOutput | None]:
    run = AssemblyRun.objects.select_for_update().get(pk=run.pk)
    _ensure_open(run)
    output = None
    if stock:
        component = resolve_output_component(component_id, run.output_component)
        location = resolve_location(location_id or run.output_location_id)
        qty = float(quantity) if quantity not in (None, "") else float(run.qty)
        cost = run_material_cost(run)
        output = stock_output(
            production=run.production,
            component=component,
            location=location,
            quantity=qty,
            unit_price=(cost / run.qty) if cost and run.qty else None,
            run=run,
            user=user,
            note=note,
        )
        run.output_component = component
        run.output_location = location
    run.status = "finished"
    run.started_at = run.started_at or timezone.now()
    run.finished_at = timezone.now()
    run.finished_by = user if getattr(user, "is_authenticated", False) else None
    run.save()
    return run, output
