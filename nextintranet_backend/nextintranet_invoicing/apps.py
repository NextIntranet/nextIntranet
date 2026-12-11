from django.apps import AppConfig


class NextintranetInvoicingConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'nextintranet_invoicing'
    verbose_name = 'Sales orders and invoicing'

    def ready(self) -> None:
        from . import mcp  # noqa: F401 — ensure MCP toolsets load before mcp_server.init()
        from nextintranet_warehouse.services.availability import register_reservation_provider

        from .stock import SalesReservationProvider

        # A reserved order holds its stock material until it is issued.
        register_reservation_provider(SalesReservationProvider())

        from nextintranet_backend.notes_registry import register_target

        from .models import Order
        from .permissions import can_view_sales, can_write_sales

        # Notes and files (e.g. the customer's purchase order) attached to an order.
        register_target(
            'invoicing.order', Order, module='invoicing', can_view=can_view_sales, can_write=can_write_sales
        )
