from rest_framework.permissions import BasePermission
from nextintranet_backend.models.userAccessPermission import UserAccessPermission

PRODUCTION_AREA = 'production'

# Header fields a production admin may still change once a BOM series is locked/finished.
ADMIN_EDITABLE_WHEN_CLOSED = frozenset({'name', 'description', 'planned_date'})


def is_production_admin(user) -> bool:
    if not user or not user.is_authenticated:
        return False
    if user.is_superuser:
        return True
    return UserAccessPermission.objects.filter(
        user=user, area=PRODUCTION_AREA, level=UserAccessPermission.LEVEL_ADMIN
    ).exists()


ASSEMBLY_GUIDES_DISABLED_MESSAGE = (
    "Assembly guides are turned off. An administrator can turn them on in Settings → Production."
)


def assembly_guides_enabled() -> bool:
    """Whether Markdown assembly guides and their builds are switched on for this installation."""
    from .models import ProductionSettings

    settings = ProductionSettings.objects.first()
    return settings.assembly_guides_enabled if settings else True


class AssemblyGuidesEnabled(BasePermission):
    """Closes the assembly guide and build endpoints while the feature is turned off."""

    message = ASSEMBLY_GUIDES_DISABLED_MESSAGE

    def has_permission(self, request, view) -> bool:
        return assembly_guides_enabled()
