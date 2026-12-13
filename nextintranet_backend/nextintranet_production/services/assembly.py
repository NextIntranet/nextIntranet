"""Assembly guides, tracked builds and booking the finished product into the warehouse.

Guide format (Markdown): every `## ` heading starts a step (not inside fenced code), text
before the first one is the intro. `{{part:<ref> qty=<n>}}` names a warehouse item and the
quantity per built unit (default 1); `<ref>` is anything the scanner lookup resolves
(component or packet id, identifier, MPN, exact name).
"""
import re
from decimal import Decimal

from django.db import transaction
from django.db.models import Sum
from django.utils import timezone

from nextintranet_backend.identifier_lookup import resolve_identifier_objects
from nextintranet_warehouse.models.component import Component, Packet, PacketState, StockOperation
from nextintranet_warehouse.models.warehouse import Warehouse

from ..models import AssemblyRun, AssemblyRunPart, AssemblyRunStep, ProductionOutput
from .bom import _fallback_packet, revert_stock_operation, safe_float


class AssemblyError(Exception):
    """A request that cannot be carried out; the message is shown to the user."""


PART_RE = re.compile(r"\{\{\s*part\s*:\s*([^}]+?)(?:\s+qty\s*=\s*([0-9]+(?:[.,][0-9]+)?))?\s*\}\}", re.I)
FILE_RE = re.compile(r"\]\(\s*file:([^)\s]+)")
NO_STEPS = 'The guide has no steps. Start each step with a "## " heading.'


def _actor(user):
    return user if getattr(user, "is_authenticated", False) else None


def _component_for(ref):
    for obj in resolve_identifier_objects(ref):
        if isinstance(obj, Component):
            return obj
        if isinstance(obj, Packet):
            return obj.component
    return None


def parse_guide(content, resolve=True):
    """Return (intro, steps, warnings); a step is {position, title, body, parts}."""
    intro, steps, in_fence = [], [], False
    for line in (content or "").replace("\r\n", "\n").split("\n"):
        if re.match(r"\s*(```|~~~)", line):
            in_fence = not in_fence
        heading = not in_fence and re.match(r"##\s+(.+?)\s*#*\s*$", line)
        if heading:
            steps.append({"position": len(steps) + 1, "title": heading.group(1)[:500], "lines": []})
        else:
            (steps[-1]["lines"] if steps else intro).append(line)

    warnings, cache = [], {}
    for step in steps:
        step["body"] = "\n".join(step.pop("lines")).strip("\n")
        step["parts"] = []
        for ref, qty in PART_RE.findall(step["body"]):
            if resolve and ref not in cache:
                cache[ref] = _component_for(ref)
            component = cache.get(ref)
            if resolve and component is None:
                warnings.append(f"Step {step['position']} ({step['title']}): unknown warehouse item '{ref}'.")
            step["parts"].append({"ref": ref, "qty": Decimal(qty.replace(",", ".") or "1") if qty else Decimal(1), "component": component})
    if not steps:
        warnings.append(NO_STEPS)
    return "\n".join(intro).strip("\n"), steps, warnings


def guide_preview(content, qty=1, file_names=None):
    """Parsed guide for the editor: steps, material totals with stock, warnings."""
    intro, steps, warnings = parse_guide(content)
    if file_names is not None:
        warnings += [f"File '{n}' is not uploaded to this guide." for n in dict.fromkeys(FILE_RE.findall(content or "")) if n not in file_names]

    totals = {}
    for step in steps:
        for part in step["parts"]:
            c = part.pop("component")
            part.update(qty_per_unit=float(part.pop("qty")), component_id=str(c.id) if c else None, component_name=c.name if c else None)
            if c:
                row = totals.setdefault(c.id, {"component_id": str(c.id), "component_name": c.name, "unit_type": c.unit_type, "qty_per_unit": 0.0})
                row["qty_per_unit"] += part["qty_per_unit"]

    stock = dict(
        Packet.objects.filter(component_id__in=totals, is_active=True).values_list("component_id").annotate(Sum("count"))
    )
    for cid, row in totals.items():
        row["in_stock"] = safe_float(stock.get(cid))
        row["qty_total"] = row["qty_per_unit"] * qty
        row["missing"] = max(0.0, row["qty_total"] - row["in_stock"])
    materials = sorted(totals.values(), key=lambda r: r["component_name"].lower())
    return {"intro": intro, "steps": steps, "materials": materials, "warnings": warnings}


# ---------------------------------------------------------------------------- runs


@transaction.atomic
def create_run(guide, name="", qty=1, planned_date=None):
    _, steps, _ = parse_guide(guide.content)
    if not steps:
        raise AssemblyError(NO_STEPS)
    if qty < 1:
        raise AssemblyError("Quantity must be at least 1.")
    run = AssemblyRun.objects.create(
        guide=guide,
        production=guide.production,
        name=name.strip() or f"{guide.name} ({timezone.localdate():%Y-%m-%d})",
        qty=qty,
        planned_date=planned_date,
        guide_version=guide.version,
        content_snapshot=guide.content,
        output_component=guide.output_component or guide.production.component_reference,
    )
    for s in steps:
        step = AssemblyRunStep.objects.create(run=run, position=s["position"], title=s["title"], body=s["body"])
        for i, p in enumerate(s["parts"], start=1):
            AssemblyRunPart.objects.create(step=step, run=run, position=i, ref=p["ref"], component=p["component"], qty_per_unit=p["qty"])
    return run


def _open_run(step):
    run = AssemblyRun.objects.select_for_update().get(pk=step.run_id)
    if run.is_closed:
        raise AssemblyError(f"This run is {run.status}.")
    return run


def _set_step(step, run, status, user):
    step.status = status
    step.completed_at = timezone.now() if status != "pending" else None
    step.completed_by = _actor(user) if status != "pending" else None
    step.save(update_fields=["status", "completed_at", "completed_by"])
    if status != "pending" and run.status == "draft":
        run.status, run.started_at = "in_progress", timezone.now()
        run.save(update_fields=["status", "started_at"])
    return step


@transaction.atomic
def complete_step(step, user, overrides=None):
    """Mark a step done and take its parts out of stock.

    `overrides` maps a part id to {"packet": id, "qty": total}; by default the whole required
    quantity comes from the oldest packet with stock. Qty 0 takes nothing.
    """
    run = _open_run(step)
    if step.status == "done":
        raise AssemblyError("This step is already done.")
    overrides = {str(k): v or {} for k, v in (overrides or {}).items()}

    for part in step.parts.select_related("component", "stock_operation"):
        if part.component is None or part.qty_consumed:
            continue
        name = part.component.name
        override = overrides.get(str(part.id), {})
        try:
            qty = float(override["qty"]) if override.get("qty") not in (None, "") else float(part.qty_per_unit * run.qty)
        except (TypeError, ValueError):
            raise AssemblyError(f"Invalid quantity for '{name}'.")
        if qty < 0:
            raise AssemblyError(f"Quantity for '{name}' cannot be negative.")
        if qty == 0:
            continue
        if override.get("packet"):
            packet = Packet.objects.filter(pk=override["packet"], component=part.component).first()
            if packet is None:
                raise AssemblyError(f"The chosen packet does not hold '{name}'.")
        else:
            packet = _fallback_packet(part.component)
            if packet is None:
                raise AssemblyError(f"'{name}' has no packet in the warehouse to take {qty:g} from.")
        part.packet = packet
        part.stock_operation = StockOperation.objects.create(
            packet=packet,
            reference=run.id,
            operation_type="remove",
            quantity=-qty,
            unit_price=float(packet.itemValue) if packet.itemValue is not None else None,
            description=f"Assembly: {run.name} / {step.position}. {step.title}",
            metadata={"assembly_run_id": str(run.id), "step_id": str(step.id), "part_id": str(part.id)},
            author=_actor(user),
        )
        part.save(update_fields=["packet", "stock_operation"])
    return _set_step(step, run, "done", user)


@transaction.atomic
def skip_step(step, user):
    run = _open_run(step)
    if step.status == "done":
        raise AssemblyError("Reopen the step before skipping it.")
    return _set_step(step, run, "skipped", user)


@transaction.atomic
def reopen_step(step, user):
    """Back to pending; the parts the step took go back to their packets."""
    run = _open_run(step)
    for part in step.parts.select_related("stock_operation__packet"):
        revert_stock_operation(part.stock_operation, user, "Returned assembly part", keys=("assembly_run_id", "step_id", "part_id"))
    return _set_step(step, run, "pending", user)


def material_cost(operations):
    """Value of what the operations took from stock."""
    return sum(abs(op.quantity) * op.unit_price for op in operations if op.unit_price)


# -------------------------------------------------------------------------- output


@transaction.atomic
def stock_output(*, production, quantity, user, component_id=None, location_id=None, unit_price=None, template=None, run=None, note=""):
    """Book finished products into a new packet of the output item.

    `unit_price` is the material per unit; the product's labour cost, if set, is added to it.
    """
    component = Component.objects.filter(pk=component_id).first() if component_id else (
        (run and run.output_component) or production.component_reference
    )
    if component is None:
        raise AssemblyError("Choose the warehouse item of the finished product, or set it on the product.")
    location = Warehouse.objects.filter(pk=location_id).first() if location_id else None
    if location is None or not location.can_store_items:
        raise AssemblyError("Choose a storage position for the finished product.")
    quantity = float(quantity)
    if quantity <= 0:
        raise AssemblyError("Quantity must be greater than 0.")
    if component.unit_type == "int" and quantity != int(quantity):
        raise AssemblyError(f"'{component.name}' is counted in whole pieces.")

    label = f"Assembly: {run.name}" if run else f"PCB series: {template.name}"
    material, labour = unit_price or 0, production.labour_cost or 0
    unit_price = round(material + labour, 4) or None
    packet = Packet.objects.create(component=component, location=location, description=f"Produced — {label}")
    operation = StockOperation.objects.create(
        packet=packet,
        reference=(run or template).id,
        operation_type="add",
        quantity=quantity,
        unit_price=unit_price,
        description=f"Production output — {label}",
        metadata={
            "production_id": str(production.id), "source_id": str((run or template).id),
            "material_per_unit": round(material, 4), "labour_per_unit": labour,
        },
        author=_actor(user),
    )
    return ProductionOutput.objects.create(
        production=production, template=template, assembly_run=run, component=component, packet=packet,
        stock_operation=operation, quantity=Decimal(str(quantity)), unit_price=unit_price, note=note, author=_actor(user),
    )


@transaction.atomic
def revert_output(output, user):
    if output.reverted_at:
        raise AssemblyError("This output was already taken back.")
    revert_stock_operation(output.stock_operation, user, "Production output taken back", keys=("production_id", "source_id"))
    packet = output.packet
    packet.refresh_from_db()
    if not packet.count and not packet.operations.exclude(pk=output.stock_operation_id).exists():
        packet.state = PacketState.RETIRED
        packet.save()
    output.reverted_at = timezone.now()
    output.save(update_fields=["reverted_at"])
    return output


@transaction.atomic
def finish_run(run, user, stock=True, quantity=None, location_id=None, component_id=None, note=""):
    run = AssemblyRun.objects.select_for_update().get(pk=run.pk)
    if run.is_closed:
        raise AssemblyError(f"This run is {run.status}.")
    if stock:
        cost = material_cost(op for op in StockOperation.objects.filter(assembly_run_parts__run=run))
        output = stock_output(
            production=run.production,
            run=run,
            user=user,
            component_id=component_id,
            location_id=location_id or run.output_location_id,
            quantity=run.qty if quantity in (None, "") else quantity,
            unit_price=cost / run.qty,
            note=note,
        )
        run.output_component, run.output_location = output.component, output.packet.location
    run.status = "finished"
    run.started_at = run.started_at or timezone.now()
    run.finished_at = timezone.now()
    run.finished_by = _actor(user)
    run.save()
    return run
