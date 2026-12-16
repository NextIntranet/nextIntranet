"""Which intranet objects an accounting entry can link to.

Like the notes registry: each target has a key, a model, how to label an object, where it opens in
the intranet, and how to search for one. Only registered keys (and "url" for outside links) are
accepted, so a link never points at an arbitrary model.
"""
from dataclasses import dataclass
from typing import Callable

from django.db import models
from django.db.models import Q

URL_TARGET = "url"


@dataclass(frozen=True)
class LinkTarget:
    key: str
    title: str
    model: type[models.Model]
    label: Callable[[models.Model], str]
    path: Callable[[models.Model], str]
    # Narrows the model's objects by the text the user typed.
    search: Callable[[models.QuerySet, str], models.QuerySet]
    queryset: Callable[[], models.QuerySet] | None = None

    def objects(self) -> models.QuerySet:
        return self.queryset() if self.queryset else self.model.objects.all()


_TARGETS: dict[str, LinkTarget] = {}


def register_link_target(key: str, title: str, model, *, label, path, search, queryset=None) -> None:
    _TARGETS[key] = LinkTarget(key, title, model, label, path, search, queryset)


def link_targets() -> list[LinkTarget]:
    return list(_TARGETS.values())


def get_link_target(key: str) -> LinkTarget | None:
    return _TARGETS.get(key or "")


def resolve(key: str, object_id) -> models.Model | None:
    target = get_link_target(key)
    if target is None or object_id in (None, ""):
        return None
    try:
        return target.objects().filter(pk=object_id).first()
    except (ValueError, Exception):  # a malformed id for the model's key type
        return None


def search(key: str, text: str, limit: int = 20) -> list[dict]:
    target = get_link_target(key)
    if target is None:
        return []
    queryset = target.search(target.objects(), (text or "").strip()) if text else target.objects()
    return [describe(target, obj) for obj in queryset[:limit]]


def describe(target: LinkTarget, obj) -> dict:
    return {"target": target.key, "object_id": str(obj.pk), "label": target.label(obj), "path": target.path(obj)}


def _money(value, currency) -> str:
    return f"{value} {currency}".strip() if value is not None else ""


def register_default_targets() -> None:
    """The intranet objects every installation has."""
    from nextintranet_invoicing.models import Customer, Delivery, DocumentPayment, Order, OrderDocument
    from nextintranet_production.models.assembly import AssemblyRun
    from nextintranet_warehouse.models.component import Component, Supplier
    from nextintranet_warehouse.models.purchase import Purchase

    register_link_target(
        "invoicing.order", "Sales order", Order,
        label=lambda o: f"{o.number} {o.title}".strip(),
        path=lambda o: f"/sales/order/{o.pk}",
        search=lambda qs, t: qs.filter(Q(number__icontains=t) | Q(title__icontains=t) | Q(customer__name__icontains=t)),
        queryset=lambda: Order.objects.select_related("customer").order_by("-created_at"),
    )
    register_link_target(
        "invoicing.document", "Invoice / proforma / quote", OrderDocument,
        label=lambda d: f"{d.get_doc_type_display()} {d.number} · {_money(d.total, d.currency)}",
        path=lambda d: f"/sales/order/{d.order_id}",
        search=lambda qs, t: qs.filter(Q(number__icontains=t) | Q(order__number__icontains=t) | Q(variable_symbol=t)),
        queryset=lambda: OrderDocument.objects.select_related("order").order_by("-issue_date"),
    )
    register_link_target(
        "invoicing.payment", "Sales payment", DocumentPayment,
        label=lambda p: f"{p.order.number} · {p.date:%d.%m.%Y} · {_money(p.amount, p.order.currency)}",
        path=lambda p: f"/sales/order/{p.order_id}",
        search=lambda qs, t: qs.filter(Q(order__number__icontains=t) | Q(note__icontains=t) | Q(document__number__icontains=t)),
        queryset=lambda: DocumentPayment.objects.select_related("order").order_by("-date"),
    )
    register_link_target(
        "invoicing.delivery", "Delivery note", Delivery,
        label=lambda d: f"{d.number or 'Draft'} · {d.order.number}",
        path=lambda d: f"/sales/order/{d.order_id}",
        search=lambda qs, t: qs.filter(Q(number__icontains=t) | Q(order__number__icontains=t)),
        queryset=lambda: Delivery.objects.select_related("order").order_by("-created_at"),
    )
    register_link_target(
        "invoicing.customer", "Customer", Customer,
        label=lambda c: c.name,
        path=lambda c: "/sales/customer",
        search=lambda qs, t: qs.filter(Q(name__icontains=t) | Q(company_id__icontains=t)),
    )
    register_link_target(
        "warehouse.purchase", "Purchase", Purchase,
        label=lambda p: " · ".join(filter(None, [
            p.supplier.name if p.supplier_id else "", f"{p.created_at:%d.%m.%Y}",
            _money(p.total_price_original_vat or p.total_price_original, p.currency or ""),
        ])),
        path=lambda p: f"/store/purchase/{p.pk}",
        search=lambda qs, t: qs.filter(Q(supplier__name__icontains=t) | Q(note__icontains=t)),
        queryset=lambda: Purchase.objects.select_related("supplier").order_by("-created_at"),
    )
    register_link_target(
        "warehouse.supplier", "Supplier", Supplier,
        label=lambda s: s.name,
        path=lambda s: f"/store/supplier/{s.pk}",
        search=lambda qs, t: qs.filter(name__icontains=t),
    )
    register_link_target(
        "warehouse.component", "Component", Component,
        label=lambda c: c.name,
        path=lambda c: f"/store/component/{c.pk}",
        search=lambda qs, t: qs.filter(name__icontains=t),
    )
    register_link_target(
        "production.assembly_run", "Assembly build", AssemblyRun,
        label=lambda r: str(r),
        path=lambda r: f"/production/assembly-guide/build/{r.pk}",
        search=lambda qs, t: qs.filter(guide__name__icontains=t),
        queryset=lambda: AssemblyRun.objects.select_related("guide").order_by("-created_at"),
    )
