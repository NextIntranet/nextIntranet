from django.db import models
from django.utils.translation import gettext_lazy as _


class ProductionSettings(models.Model):
    """Singleton with the module-wide switches of production."""

    assembly_guides_enabled = models.BooleanField(
        default=True,
        verbose_name=_("Assembly guides enabled"),
        help_text=_("When off, the Assembly guides page, its API and its MCP tools are unavailable to everyone."),
    )

    class Meta:
        verbose_name = _("Production settings")
        verbose_name_plural = _("Production settings")

    def __str__(self):
        return "Production settings"

    @classmethod
    def get_solo(cls) -> "ProductionSettings":
        return cls.objects.first() or cls.objects.create()
