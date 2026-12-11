from django.apps import AppConfig


class NextintranetProductionConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'nextintranet_production'
    verbose_name = 'Production Management'

    def ready(self) -> None:
        from . import mcp  # noqa: F401 — ensure MCP toolsets load before mcp_server.init()
        from nextintranet_warehouse.services.availability import register_reservation_provider

        from .services.reservations import AssemblyReservationProvider, ProductionReservationProvider

        register_reservation_provider(ProductionReservationProvider())
        register_reservation_provider(AssemblyReservationProvider())

        from nextintranet_backend.notes_registry import register_target

        from .models import AssemblyRun, AssemblyRunStep, Template

        register_target('production.template', Template, module='manufacturing')
        register_target('production.assembly_run', AssemblyRun, module='manufacturing')
        register_target('production.assembly_step', AssemblyRunStep, module='manufacturing')
