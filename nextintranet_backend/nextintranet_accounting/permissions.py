from rest_framework.permissions import BasePermission

from nextintranet_backend.permissions import LEVEL_ORDER

ACCOUNTING_AREA = "accounting"
ACCOUNTING_DISABLED_MESSAGE = (
    "The accounting module is turned off. An administrator can turn it on in Settings → Accounting."
)


def accounting_enabled() -> bool:
    """Whether the accounting module is switched on for this installation (off until turned on)."""
    from .models import AccountingSettings

    settings = AccountingSettings.objects.first()
    return settings.enabled if settings else False


def has_accounting_level(user, level: str) -> bool:
    """True for superusers and for users whose `accounting` area level is at least `level`."""
    if not user or not user.is_authenticated:
        return False
    if user.is_superuser:
        return True
    permission = user.access_permissions.filter(area=ACCOUNTING_AREA).first()
    return bool(permission) and LEVEL_ORDER.get(permission.level, 0) >= LEVEL_ORDER[level]


def can_view_accounting(user, obj=None) -> bool:
    return accounting_enabled() and has_accounting_level(user, "read")


def can_write_accounting(user, obj=None) -> bool:
    return accounting_enabled() and has_accounting_level(user, "write")


class AccountingModuleEnabled(BasePermission):
    """Closes every accounting endpoint while the module is turned off."""

    message = ACCOUNTING_DISABLED_MESSAGE

    def has_permission(self, request, view) -> bool:
        return accounting_enabled()
