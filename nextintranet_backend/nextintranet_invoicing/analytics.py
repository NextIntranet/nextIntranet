"""Figures for the sales charts: revenue, costs and margin of invoiced orders over time.

Every amount is converted to the base currency with today's rates, so orders in several
currencies can be added up; the result says which currency that is. An order counts in
the month of its first invoice that is not cancelled. Orders not invoiced yet are the
pipeline: they are counted by status, not in the months.
"""
import datetime
from decimal import Decimal

from django.db.models import Prefetch
from django.utils import timezone

from .calc import money
from .models import DocumentStatus, DocumentType, Order, OrderDocument, OrderStatus
from .calc import compute_totals
from .services import _item_line, base_currency, convert_amount, currency_rates, order_totals
from .stock import material_costs

#: Upper bounds of the margin share buckets, in percent; the last one is open.
MARGIN_BUCKETS = [(None, 0), (0, 10), (10, 20), (20, 30), (30, 40), (40, 50), (50, None)]
PIPELINE_STATUSES = (OrderStatus.DRAFT, OrderStatus.QUOTED, OrderStatus.IN_PROGRESS)
TOP_CUSTOMERS = 8
TOP_PRODUCTS = 10
MAX_ORDER_POINTS = 300


def _month_start(day: datetime.date, back: int = 0) -> datetime.date:
    month = day.month - 1 - back
    return datetime.date(day.year + month // 12, month % 12 + 1, 1)


def _bucket_label(low, high) -> str:
    if low is None:
        return "Loss"
    if high is None:
        return f"{low} % +"
    return f"{low}–{high} %"


def _bucket_of(percent: float) -> int:
    for index, (low, high) in enumerate(MARGIN_BUCKETS):
        if (low is None or percent >= low) and (high is None or percent < high):
            return index
    return len(MARGIN_BUCKETS) - 1


def _product_rows(order, in_base) -> list[dict]:
    """Per order line: what it sold (net, base currency) and what it cost (its stock material
    per unit, else its typed unit cost). Order expenses and material of no item are left out."""
    by_item = material_costs(order)["by_item"]
    rows = []
    for item in order.items.all():
        net = compute_totals([_item_line(item)], order.seller.is_vat_payer)["total_net"]
        if item.id in by_item:
            cost = by_item[item.id] * item.quantity
        else:
            cost = item.quantity * Decimal(item.unit_cost or 0)
        rows.append({
            "name": (item.name or "").strip() or "Unnamed item",
            "quantity": item.quantity,
            "revenue": in_base(net, order.currency),
            "cost": in_base(cost, order.currency),
        })
    return rows


def _orders(queryset=None):
    queryset = queryset if queryset is not None else Order.objects.all()
    invoices = OrderDocument.objects.filter(doc_type=DocumentType.INVOICE).exclude(status=DocumentStatus.CANCELLED)
    return queryset.select_related("seller", "customer").prefetch_related(
        "items__materials",
        "materials",
        "expenses",
        Prefetch("documents", queryset=invoices.order_by("issue_date"), to_attr="active_invoices"),
    )


def sales_overview(queryset=None, months: int = 12, today: datetime.date | None = None) -> dict:
    today = today or timezone.localdate()
    months = max(1, min(int(months or 12), 60))
    since = _month_start(today, months - 1)
    base, rates = base_currency(), currency_rates()

    def in_base(amount, currency) -> Decimal:
        converted = convert_amount(amount, currency, base, rates)
        return converted if converted is not None else Decimal(amount)

    month_keys = [_month_start(today, back).strftime("%Y-%m") for back in range(months - 1, -1, -1)]
    monthly = {
        key: {"month": key, "orders": 0, "revenue": Decimal(0), "stock_cost": Decimal(0),
              "item_cost": Decimal(0), "expenses": Decimal(0), "margin": Decimal(0)}
        for key in month_keys
    }
    buckets = [{"label": _bucket_label(low, high), "orders": 0, "revenue": Decimal(0)} for low, high in MARGIN_BUCKETS]
    customers: dict = {}
    pipeline = {
        status: {"status": status, "orders": 0, "revenue": Decimal(0)} for status in PIPELINE_STATUSES
    }
    points = []
    products: dict = {}
    unconverted = set()

    for order in _orders(queryset).exclude(status=OrderStatus.CANCELLED):
        if order.currency != base and not (rates.get(order.currency) and rates.get(base)):
            unconverted.add(order.currency)
        invoice = order.active_invoices[0] if order.active_invoices else None
        if invoice is None:
            if order.status in pipeline:
                totals = order_totals(order)
                row = pipeline[order.status]
                row["orders"] += 1
                row["revenue"] += in_base(totals["total_net"], order.currency)
            continue
        if invoice.issue_date < since or invoice.issue_date > today:
            continue

        totals = order_totals(order)
        revenue = in_base(totals["total_net"], order.currency)
        stock_cost = in_base(totals["stock_cost"], order.currency)
        item_cost = in_base(totals["item_cost"], order.currency)
        expenses = in_base(totals["expenses"], order.currency)
        margin = revenue - stock_cost - item_cost - expenses

        row = monthly[invoice.issue_date.strftime("%Y-%m")]
        row["orders"] += 1
        row["revenue"] += revenue
        row["stock_cost"] += stock_cost
        row["item_cost"] += item_cost
        row["expenses"] += expenses
        row["margin"] += margin

        share = float(margin / revenue * 100) if revenue > 0 else None
        if share is not None:
            bucket = buckets[_bucket_of(share)]
            bucket["orders"] += 1
            bucket["revenue"] += revenue

        customer = customers.setdefault(
            order.customer_id,
            {"customer_id": str(order.customer_id), "name": order.customer.name, "orders": 0,
             "revenue": Decimal(0), "margin": Decimal(0)},
        )
        customer["orders"] += 1
        customer["revenue"] += revenue
        customer["margin"] += margin

        for line in _product_rows(order, in_base):
            product = products.setdefault(
                line["name"].casefold(),
                {"name": line["name"], "orders": set(), "quantity": Decimal(0), "revenue": Decimal(0), "cost": Decimal(0)},
            )
            product["orders"].add(order.id)
            product["quantity"] += line["quantity"]
            product["revenue"] += line["revenue"]
            product["cost"] += line["cost"]

        points.append({
            "id": str(order.id),
            "number": order.number,
            "title": order.title,
            "customer": order.customer.name,
            "month": row["month"],
            "revenue": revenue,
            "margin": margin,
            "margin_percent": round(share, 1) if share is not None else None,
        })

    rows = list(monthly.values())
    totals = {
        key: money(sum((row[key] for row in rows), Decimal(0)))
        for key in ("revenue", "stock_cost", "item_cost", "expenses", "margin")
    }
    totals["orders"] = sum(row["orders"] for row in rows)
    totals["margin_percent"] = (
        round(float(totals["margin"] / totals["revenue"] * 100), 1) if totals["revenue"] > 0 else None
    )
    top = sorted(customers.values(), key=lambda row: row["revenue"], reverse=True)[:TOP_CUSTOMERS]
    for row in rows:
        row["margin_percent"] = round(float(row["margin"] / row["revenue"] * 100), 1) if row["revenue"] > 0 else None
    product_rows = []
    for product in sorted(products.values(), key=lambda row: row["revenue"], reverse=True):
        margin = product["revenue"] - product["cost"]
        product_rows.append({
            "name": product["name"],
            "orders": len(product["orders"]),
            "quantity": float(product["quantity"]),
            "revenue": product["revenue"],
            "cost": product["cost"],
            "margin": margin,
            "margin_percent": round(float(margin / product["revenue"] * 100), 1) if product["revenue"] > 0 else None,
        })
    points.sort(key=lambda point: point["revenue"], reverse=True)

    def rounded(row: dict) -> dict:
        return {key: money(value) if isinstance(value, Decimal) else value for key, value in row.items()}

    return {
        "currency": base,
        "since": since,
        "until": today,
        "months": months,
        "totals": totals,
        "monthly": [rounded(row) for row in rows],
        "margin_buckets": [rounded(bucket) for bucket in buckets],
        "top_customers": [rounded(row) for row in top],
        # What each item (by name) sold and earned before order expenses, largest first.
        "products": [rounded(row) for row in product_rows[:TOP_PRODUCTS]],
        "products_count": len(product_rows),
        "pipeline": [rounded(row) for row in pipeline.values()],
        "orders": [rounded(point) for point in points[:MAX_ORDER_POINTS]],
        # Currencies without a rate: their amounts were added up unconverted.
        "unconverted_currencies": sorted(unconverted),
    }
