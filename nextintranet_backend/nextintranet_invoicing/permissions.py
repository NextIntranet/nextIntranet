from rest_framework.permissions import BasePermission

from nextintranet_backend.permissions import LEVEL_ORDER

SALES_AREA = "sales"
SALES_DISABLED_MESSAGE = "The sales module is turned off. An administrator can turn it on in Settings → Sales."


def sales_enabled() -> bool:
    """Whether the sales module is switched on for this installation."""
    from .models import SalesSettings

    settings = SalesSettings.objects.first()
    return settings.enabled if settings else True


def has_sales_level(user, level: str) -> bool:
    """True for superusers and for users whose `sales` area level is at least `level`."""
    if not user or not user.is_authenticated:
        return False
    if user.is_superuser:
        return True
    permission = user.access_permissions.filter(area=SALES_AREA).first()
    return bool(permission) and LEVEL_ORDER.get(permission.level, 0) >= LEVEL_ORDER[level]


def sales_users(level: str = "write"):
    """Active users whose access to the sales area is at least `level`."""
    from django.contrib.auth import get_user_model
    from django.db.models import Q

    levels = [name for name, rank in LEVEL_ORDER.items() if rank >= LEVEL_ORDER[level]]
    return (
        get_user_model().objects.filter(is_active=True)
        .filter(Q(is_superuser=True) | Q(access_permissions__area=SALES_AREA, access_permissions__level__in=levels))
        .distinct()
        .order_by("first_name", "last_name", "username")
    )


def can_view_sales(user, obj=None) -> bool:
    return sales_enabled() and has_sales_level(user, "read")


def can_write_sales(user, obj=None) -> bool:
    return sales_enabled() and has_sales_level(user, "write")


class SalesModuleEnabled(BasePermission):
    """Closes every sales endpoint while the module is turned off."""

    message = SALES_DISABLED_MESSAGE

    def has_permission(self, request, view) -> bool:
        return sales_enabled()
