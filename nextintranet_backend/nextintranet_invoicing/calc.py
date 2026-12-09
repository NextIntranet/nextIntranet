"""Money math shared by live orders and issued documents (pure functions, no ORM)."""
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

CENT = Decimal("0.01")
HUNDRED = Decimal(100)


def to_decimal(value, default: str = "0") -> Decimal:
    if value is None or value == "":
        return Decimal(default)
    try:
        return Decimal(str(value))
    except (InvalidOperation, ValueError):
        return Decimal(default)


def money(value) -> Decimal:
    return to_decimal(value).quantize(CENT, rounding=ROUND_HALF_UP)


def line_net(quantity, unit_price, discount_percent=0) -> Decimal:
    """Line total after discount, before VAT."""
    gross = to_decimal(quantity) * to_decimal(unit_price)
    return money(gross * (HUNDRED - to_decimal(discount_percent)) / HUNDRED)


def compute_totals(lines: list[dict], vat_payer: bool) -> dict:
    """Totals for lines with quantity, unit_price, discount_percent, vat_rate and optional unit_cost.

    VAT is computed per rate from the summed base, which is how it has to appear on the
    document. A seller who is not a VAT payer charges no VAT regardless of the line rates.
    """
    line_totals: list[Decimal] = []
    bases: dict[Decimal, Decimal] = {}
    total_cost = Decimal(0)

    for line in lines:
        net = line_net(line.get("quantity"), line.get("unit_price"), line.get("discount_percent"))
        line_totals.append(net)
        rate = to_decimal(line.get("vat_rate")) if vat_payer else Decimal(0)
        bases[rate] = bases.get(rate, Decimal(0)) + net
        if line.get("unit_cost") not in (None, ""):
            total_cost += to_decimal(line.get("quantity")) * to_decimal(line.get("unit_cost"))

    breakdown = []
    for rate in sorted(bases, reverse=True):
        base = bases[rate]
        vat = money(base * rate / HUNDRED)
        breakdown.append({"rate": rate, "base": base, "vat": vat, "total": base + vat})

    total_net = sum((row["base"] for row in breakdown), Decimal(0))
    total_vat = sum((row["vat"] for row in breakdown), Decimal(0))
    return {
        "line_totals": line_totals,
        "vat_breakdown": breakdown if vat_payer else [],
        "total_net": money(total_net),
        "total_vat": money(total_vat),
        "total": money(total_net + total_vat),
        "total_cost": money(total_cost),
    }
