"""Kits: components made of other components.

A kit lists its parts (`KitPart`), each with a quantity per kit; a part may be a kit itself
(nested kits are expanded down to plain components). A kit is a normal component: it is
found, linked into BOMs and sold like any other. Kits assembled in advance are ordinary
packets of the kit; beyond them, the stock of a kit is what its free parts can still make.
"""
from decimal import Decimal

from django.core.exceptions import ValidationError
from django.db import models
from django.utils.translation import gettext_lazy as _

from nextintranet_backend.models import NIModel

from .component import Component

__all__ = ["KitPart", "kit_descendants"]


class KitPart(NIModel):
    kit = models.ForeignKey(Component, on_delete=models.CASCADE, related_name="kit_parts", verbose_name=_("Kit"))
    part = models.ForeignKey(Component, on_delete=models.PROTECT, related_name="used_in_kits", verbose_name=_("Part"))
    quantity = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal(1), verbose_name=_("Quantity per kit"))
    position = models.PositiveIntegerField(default=0)
    note = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        verbose_name = _("Kit part")
        verbose_name_plural = _("Kit parts")
        ordering = ["position", "id"]
        constraints = [models.UniqueConstraint(fields=["kit", "part"], name="kit_part_unique")]

    def __str__(self):
        return f"{self.kit_id}: {self.quantity} × {self.part_id}"

    def clean(self):
        if self.quantity is None or self.quantity <= 0:
            raise ValidationError("The quantity must be more than zero.")
        if self.kit_id == self.part_id:
            raise ValidationError("A kit cannot contain itself.")
        if self.part_id and self.kit_id and self.kit_id in kit_descendants(self.part_id):
            raise ValidationError("The part already contains this kit; a kit cannot contain itself.")


def kit_descendants(component_id) -> set:
    """Every component a kit is made of, at any depth (not the kit itself)."""
    found: set = set()
    frontier = {component_id}
    while frontier:
        parts = set(KitPart.objects.filter(kit_id__in=frontier).values_list("part_id", flat=True))
        frontier = parts - found
        found |= parts
    return found
