from django.apps import AppConfig


class NextintranetAccountingConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "nextintranet_accounting"
    verbose_name = "Accounting and tax records"

    def ready(self) -> None:
        from . import mcp  # noqa: F401 — ensure MCP toolsets load before mcp_server.init()
        from . import signals  # noqa: F401 — proposals from sales payments and order expenses

        from nextintranet_backend.notes_registry import register_target

        from .links import register_default_targets
        from .models import Entry
        from .permissions import can_view_accounting, can_write_accounting

        # Receipts and scanned invoices attached to an entry.
        register_target(
            "accounting.entry", Entry, module="accounting", can_view=can_view_accounting, can_write=can_write_accounting
        )
        register_default_targets()
