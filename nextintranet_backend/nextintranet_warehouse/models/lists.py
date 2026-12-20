"""Item lists: shopping lists, working parts lists and the shared request inbox.

An item is a `PurchaseRequest` row (see `purchase.py`); plan in `docs/item-lists-plan.md`.
"""
import uuid

from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models
from django.db.models import Q
from django.utils.translation import gettext_lazy as _


REQUESTS_SYSTEM_KEY = 'requests'

REQUEST_STATES = [
    {'key': 'requested', 'label': 'Requested', 'color': 'amber', 'done': False},
    {'key': 'approved', 'label': 'Approved', 'color': 'green', 'done': False},
    {'key': 'rejected', 'label': 'Rejected', 'color': 'red', 'done': True},
]


class ListVisibility(models.TextChoices):
    PRIVATE = 'private', _('Private')
    SHARED = 'shared', _('Shared with everyone')


class ItemListQuerySet(models.QuerySet):
    def visible_to(self, user):
        if user is None or not user.is_authenticated:
            return self.none()
        return self.filter(Q(visibility=ListVisibility.SHARED) | Q(owner=user))

    def active(self):
        return self.filter(archived_at__isnull=True)


class ItemList(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(
        max_length=255,
        verbose_name=_('Name'),
        help_text=_('A path: "SpaceDOS/Purchase" shows as list "Purchase" in folder "SpaceDOS".'),
    )
    description = models.TextField(blank=True, verbose_name=_('Description'))
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='item_lists',
        verbose_name=_('Owner'),
    )
    visibility = models.CharField(
        max_length=20,
        choices=ListVisibility.choices,
        default=ListVisibility.PRIVATE,
        verbose_name=_('Visibility'),
    )
    states = models.JSONField(
        default=list,
        blank=True,
        verbose_name=_('States'),
        help_text=_('Ordered [{"key", "label", "color", "done"}]; empty = the list has no states.'),
    )
    default_state = models.CharField(max_length=50, blank=True, verbose_name=_('Default state'))
    counts_as_demand = models.BooleanField(
        default=False,
        verbose_name=_('Counts as purchase demand'),
        help_text=_('Open items add to the component\'s requested quantity.'),
    )
    system_key = models.CharField(max_length=50, blank=True, null=True, unique=True, verbose_name=_('System key'))
    archived_at = models.DateTimeField(null=True, blank=True, verbose_name=_('Archived at'))
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    metadata = models.JSONField(default=dict, blank=True, verbose_name=_('Metadata'))

    objects = ItemListQuerySet.as_manager()

    class Meta:
        verbose_name = _('Item list')
        verbose_name_plural = _('Item lists')
        ordering = ['name']

    def __str__(self):
        return self.name

    @property
    def is_system(self) -> bool:
        return bool(self.system_key)

    @property
    def state_keys(self) -> list[str]:
        return [s.get('key') for s in self.states or [] if s.get('key')]

    def initial_state(self) -> str:
        keys = self.state_keys
        if not keys:
            return ''
        return self.default_state if self.default_state in keys else keys[0]

    def clean(self):
        errors = {}
        self.name = normalize_list_name(self.name)
        if not self.name:
            errors['name'] = _('Name is required.')
        try:
            self.states = normalize_states(self.states)
        except ValidationError as exc:
            errors['states'] = exc.messages
        else:
            if self.default_state and self.default_state not in self.state_keys:
                errors['default_state'] = _('Default state must be one of the list states.')
        if errors:
            raise ValidationError(errors)

    def can_view(self, user) -> bool:
        return self.visibility == ListVisibility.SHARED or (user is not None and self.owner_id == user.id)

    def can_manage(self, user) -> bool:
        """Change the list itself: name, sharing, states, archive, delete."""
        if user is None or not user.is_authenticated:
            return False
        if user.is_superuser:
            return True
        if self.is_system:
            return user_is_warehouse_admin(user)
        return self.owner_id == user.id or (
            self.visibility == ListVisibility.SHARED and user_is_warehouse_admin(user)
        )

    def can_edit_items(self, user) -> bool:
        return self.archived_at is None and self.can_view(user)


class UserDefaultList(models.Model):
    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        primary_key=True,
        related_name='default_item_list',
    )
    item_list = models.ForeignKey(ItemList, on_delete=models.CASCADE, related_name='default_for')

    class Meta:
        verbose_name = _('Default item list')
        verbose_name_plural = _('Default item lists')


def normalize_list_name(name: str) -> str:
    parts = [part.strip() for part in (name or '').split('/')]
    return '/'.join(part for part in parts if part)


def normalize_states(states) -> list[dict]:
    if states in (None, ''):
        return []
    if not isinstance(states, list):
        raise ValidationError(_('States must be a list.'))
    result, seen = [], set()
    for raw in states:
        if not isinstance(raw, dict):
            raise ValidationError(_('Each state must be an object.'))
        key = str(raw.get('key') or '').strip()
        label = str(raw.get('label') or key).strip()
        if not key:
            raise ValidationError(_('Each state needs a key.'))
        if key in seen:
            raise ValidationError(_('State keys must be unique.'))
        seen.add(key)
        result.append({
            'key': key,
            'label': label,
            'color': str(raw.get('color') or ''),
            'done': bool(raw.get('done', False)),
        })
    return result


def user_is_warehouse_admin(user) -> bool:
    if user.is_superuser:
        return True
    perms = getattr(user, 'access_permissions', None)
    if perms is None:
        return False
    return perms.filter(area='warehouse', level='admin').exists()


def requests_list() -> ItemList:
    """The shared request inbox; created on first use."""
    item_list, _created = ItemList.objects.get_or_create(
        system_key=REQUESTS_SYSTEM_KEY,
        defaults={
            'name': 'Requests',
            'visibility': ListVisibility.SHARED,
            'states': REQUEST_STATES,
            'default_state': 'requested',
            'counts_as_demand': True,
        },
    )
    return item_list


def default_list_for(user) -> ItemList:
    """The user's default list; a private "My list" is created on first use."""
    pref = UserDefaultList.objects.select_related('item_list').filter(user=user).first()
    if pref and pref.item_list.can_view(user) and pref.item_list.archived_at is None:
        return pref.item_list
    item_list = ItemList.objects.create(name='My list', owner=user, visibility=ListVisibility.PRIVATE)
    UserDefaultList.objects.update_or_create(user=user, defaults={'item_list': item_list})
    return item_list
