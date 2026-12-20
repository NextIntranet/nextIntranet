"""Item list operations: add, move, duplicate, rename folders, history (docs/item-lists-plan.md)."""
from django.db import transaction
from django.db.models import Max
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from nextintranet_warehouse.models.lists import ItemList, ListVisibility, normalize_list_name
from nextintranet_warehouse.models.purchase import PurchaseRequest

HISTORY_LIMIT = 200


def _user_label(user):
    if user is None or not getattr(user, 'is_authenticated', False):
        return None
    return {'id': user.id, 'name': user.get_full_name() or user.username}


def log(item: PurchaseRequest, event: str, user=None, **data) -> None:
    """Append an entry to item.metadata["history"]; the caller saves the item."""
    metadata = dict(item.metadata or {})
    history = list(metadata.get('history') or [])
    entry = {'at': timezone.now().isoformat(), 'event': event, 'by': _user_label(user)}
    entry.update(data)
    history.append(entry)
    metadata['history'] = history[-HISTORY_LIMIT:]
    item.metadata = metadata


def next_position(item_list: ItemList) -> int:
    current = item_list.items.aggregate(m=Max('position'))['m']
    return (current or 0) + 1


def _list_ref(item_list: ItemList) -> dict:
    return {'id': str(item_list.id), 'name': item_list.name}


def add_item(item_list: ItemList, user=None, *, component=None, item_name=None, quantity=1,
             description='', merge=True) -> PurchaseRequest:
    """Add a component (or a free-text item) to a list.

    With merge, an open item of the same component in the list (not in a purchase) gets the quantity added.
    """
    if not item_list.can_edit_items(user):
        raise PermissionDenied('You cannot add items to this list.')
    if component is None and not (item_name or '').strip():
        raise ValidationError({'component_id': 'Give a component or an item name.'})
    quantity = int(quantity or 1)
    if quantity < 1:
        raise ValidationError({'quantity': 'Quantity must be at least 1.'})

    with transaction.atomic():
        if merge and component is not None:
            existing = (
                item_list.items.select_for_update()
                .filter(component=component, purchase__isnull=True)
                .order_by('created_at')
                .first()
            )
            if existing:
                existing.quantity += quantity
                if description:
                    existing.description = '\n'.join(p for p in [existing.description, description] if p)
                log(existing, 'quantity', user, added=quantity, quantity=existing.quantity)
                existing.save()
                return existing

        item = PurchaseRequest(
            item_list=item_list,
            component=component,
            item_name=(item_name or '').strip() or None,
            quantity=quantity,
            description=description or '',
            requested_by=user if getattr(user, 'is_authenticated', False) else None,
            state=item_list.initial_state(),
            position=next_position(item_list),
        )
        log(item, 'created', user, list=_list_ref(item_list))
        item.save()
        return item


def move_items(items, target: ItemList, user=None) -> int:
    """Move items to another list; each gets the target's initial state."""
    if not target.can_edit_items(user):
        raise PermissionDenied('You cannot add items to the target list.')
    moved = 0
    with transaction.atomic():
        position = next_position(target)
        for item in items:
            source = item.item_list
            if source is not None and not source.can_edit_items(user):
                raise PermissionDenied(f'You cannot move items out of list "{source.name}".')
            if source is not None and source.id == target.id:
                continue
            log(item, 'moved', user, **{
                'from': _list_ref(source) if source else None,
                'to': _list_ref(target),
                'from_state': item.state or None,
            })
            item.item_list = target
            item.state = target.initial_state()
            item.position = position
            position += 1
            item.save()
            moved += 1
    return moved


def set_state(item: PurchaseRequest, state: str, user=None) -> None:
    state = state or ''
    if state and state not in item.item_list.state_keys:
        raise ValidationError({'state': f'"{state}" is not a state of list "{item.item_list.name}".'})
    if state != item.state:
        log(item, 'state', user, **{'from': item.state or None, 'to': state or None})
        item.state = state


def duplicate_list(source: ItemList, user, *, name=None, visibility=None) -> ItemList:
    if not source.can_view(user):
        raise PermissionDenied('You cannot see this list.')
    with transaction.atomic():
        copy = ItemList.objects.create(
            name=normalize_list_name(name or f'{source.name} (copy)'),
            description=source.description,
            owner=user,
            visibility=visibility or ListVisibility.PRIVATE,
            states=source.states,
            default_state=source.default_state,
            counts_as_demand=source.counts_as_demand,
            metadata={'duplicated_from': _list_ref(source)},
        )
        initial = copy.initial_state()
        for item in source.items.order_by('position', 'created_at'):
            new = PurchaseRequest(
                item_list=copy,
                component_id=item.component_id,
                item_name=item.item_name,
                quantity=item.quantity,
                description=item.description,
                target_location_id=item.target_location_id,
                requested_by=user,
                state=initial,
                position=item.position,
            )
            log(new, 'duplicated', user, **{'from_list': _list_ref(source), 'from_item': str(item.id)})
            new.save()
    return copy


def rename_prefix(user, old: str, new: str) -> int:
    """Rename a virtual folder: every list the user may manage whose path is `old` or starts with `old/`."""
    old, new = normalize_list_name(old), normalize_list_name(new)
    if not old or not new:
        raise ValidationError({'detail': 'Both the old and the new path are required.'})
    renamed = 0
    with transaction.atomic():
        candidates = ItemList.objects.visible_to(user).filter(name__startswith=old)
        for item_list in candidates:
            if item_list.name != old and not item_list.name.startswith(old + '/'):
                continue
            if not item_list.can_manage(user):
                continue
            item_list.name = new + item_list.name[len(old):]
            item_list.save(update_fields=['name', 'updated_at'])
            renamed += 1
    return renamed


def log_purchase_assignment(purchase, request_ids, user=None) -> None:
    for item in PurchaseRequest.objects.filter(id__in=list(request_ids)):
        log(item, 'purchase', user, purchase={'id': str(purchase.id), 'supplier': str(purchase.supplier)})
        item.save(update_fields=['metadata', 'updated_at'])


# --------------------------------------------------------------------------- #
# Bulk actions: list → purchase, list → transfer requests
# --------------------------------------------------------------------------- #

EDITABLE_PURCHASE_STATUSES = ('draft', 'items_defined', 'priced')


def items_to_purchase(items, user=None, *, supplier=None, purchase=None):
    """Put list items into a purchase: a new draft for `supplier`, or an existing editable `purchase`.

    Items of the same component become one purchase line (quantities added up); free-text items
    become non-stock lines. Each item is linked to the purchase and the link logged in its history.
    Items already in a purchase are skipped. Returns (purchase, linked_count).
    """
    from nextintranet_warehouse.models.purchase import Purchase, PurchaseItem, PurchaseItemType
    from nextintranet_warehouse.services.purchase import assign_requests_to_purchase

    items = [item for item in items if item.purchase_id is None]
    if not items:
        raise ValidationError({'item_ids': 'No selected item is free to purchase.'})
    for item in items:
        if item.item_list is not None and not item.item_list.can_edit_items(user):
            raise PermissionDenied(f'You cannot change items of list "{item.item_list.name}".')

    with transaction.atomic():
        if purchase is None:
            if supplier is None:
                raise ValidationError({'supplier_id': 'Choose a supplier or an existing purchase.'})
            purchase = Purchase.objects.create(
                supplier=supplier,
                created_by=user if getattr(user, 'is_authenticated', False) else None,
            )
        elif purchase.status not in EDITABLE_PURCHASE_STATUSES:
            raise ValidationError({'purchase_id': 'Items can only be added to a purchase that is not closed yet.'})

        lines = {}
        for item in items:
            if item.component_id:
                key = ('component', item.component_id)
            else:
                key = ('text', (item.item_name or '').strip().lower())
            lines.setdefault(key, []).append(item)

        existing = {line.component_id: line for line in purchase.items.filter(item_type=PurchaseItemType.COMPONENT)}
        for (kind, _key), group in lines.items():
            quantity = sum(item.quantity for item in group)
            first = group[0]
            if kind == 'component':
                line = existing.get(first.component_id)
                if line is not None:
                    line.quantity += quantity
                    line.requested_quantity += quantity
                    line.save(update_fields=['quantity', 'requested_quantity'])
                    continue
                relation = first.component.suppliers.filter(supplier=purchase.supplier).first()
                target = next((i.target_location for i in group if i.target_location_id), None)
                line = PurchaseItem(
                    purchase=purchase,
                    item_type=PurchaseItemType.COMPONENT,
                    component=first.component,
                    supplier_relation=relation,
                    symbol=(relation.symbol if relation and relation.symbol else first.component.name)[:100],
                    quantity=quantity,
                    requested_quantity=quantity,
                    stock_location=target if target is not None and target.can_store_items else None,
                )
            else:
                name = (first.item_name or 'Item').strip()
                line = PurchaseItem(
                    purchase=purchase,
                    item_type=PurchaseItemType.NON_STOCK,
                    name=name[:255],
                    symbol=name[:100],
                    description=first.description or '',
                    quantity=quantity,
                    requested_quantity=quantity,
                )
            line.full_clean()
            line.save()

        linked = assign_requests_to_purchase(purchase, [item.id for item in items], user)
    return purchase, linked


def items_to_transfers(items, user=None, *, source_warehouse, target_location):
    """Create one open transfer request per component of the items (free-text items are skipped)."""
    from nextintranet_warehouse.models.transfer import TransferRequest

    if source_warehouse is None or not source_warehouse.is_warehouse:
        raise ValidationError({'source_warehouse': 'Choose the warehouse the parts come from.'})
    if target_location is None or not (target_location.is_warehouse or target_location.can_store_items):
        raise ValidationError({'target_location': 'Choose a warehouse or a storage position to move the parts to.'})
    if target_location.warehouse and target_location.warehouse.id == source_warehouse.id:
        raise ValidationError({'target_location': 'Source and target warehouse are the same.'})

    per_component = {}
    for item in items:
        if item.component_id:
            per_component.setdefault(item.component_id, []).append(item)
    if not per_component:
        raise ValidationError({'item_ids': 'No selected item has a component.'})

    transfers = []
    with transaction.atomic():
        for component_id, group in per_component.items():
            item_list = group[0].item_list
            transfer = TransferRequest.objects.create(
                component_id=component_id,
                quantity=float(sum(item.quantity for item in group)),
                source_warehouse=source_warehouse,
                target_location=target_location,
                note=f'List {item_list.name}' if item_list else '',
                requested_by=user if getattr(user, 'is_authenticated', False) else None,
                source={
                    'type': 'item_list',
                    'list_id': str(item_list.id) if item_list else None,
                    'item_ids': [str(item.id) for item in group],
                },
            )
            transfers.append(transfer)
            for item in group:
                log(item, 'transfer', user, transfer={
                    'id': str(transfer.id),
                    'from': source_warehouse.full_path,
                    'to': target_location.full_path,
                })
                item.save(update_fields=['metadata', 'updated_at'])
    return transfers
