from django.db import migrations
from django.utils import timezone

REQUEST_STATES = [
    {'key': 'requested', 'label': 'Requested', 'color': 'amber', 'done': False},
    {'key': 'approved', 'label': 'Approved', 'color': 'green', 'done': False},
    {'key': 'rejected', 'label': 'Rejected', 'color': 'red', 'done': True},
]


def reconcile_requests(apps, schema_editor):
    """Before the folders go: every request ends up in a list.

    0074 converted the folders; requests filed into a folder or created without a list after that
    (an older app version still running) are placed now: into the list named by the folder's path
    (created if missing), otherwise into the Requests list.
    """
    ItemList = apps.get_model('nextintranet_warehouse', 'ItemList')
    Folder = apps.get_model('nextintranet_warehouse', 'PurchaseRequestFolder')
    PurchaseRequest = apps.get_model('nextintranet_warehouse', 'PurchaseRequest')

    inbox, _ = ItemList.objects.get_or_create(
        system_key='requests',
        defaults={
            'name': 'Requests', 'visibility': 'shared', 'states': REQUEST_STATES,
            'default_state': 'requested', 'counts_as_demand': True,
        },
    )
    folders = {folder.id: folder for folder in Folder.objects.all()}

    def path(folder):
        parts, seen = [], set()
        while folder is not None and folder.id not in seen:
            seen.add(folder.id)
            parts.append(folder.name.replace('/', '-').strip() or 'Folder')
            folder = folders.get(folder.parent_id)
        return '/'.join(reversed(parts))

    lists_by_folder = {}

    def list_for_folder(folder_id):
        if folder_id not in lists_by_folder:
            name = path(folders[folder_id])
            item_list = ItemList.objects.filter(name=name, system_key__isnull=True).order_by('created_at').first()
            if item_list is None:
                item_list = ItemList.objects.create(
                    name=name, visibility='shared', states=REQUEST_STATES,
                    default_state='requested', counts_as_demand=True,
                )
            lists_by_folder[folder_id] = item_list
        return lists_by_folder[folder_id]

    for request in PurchaseRequest.objects.filter(item_list__isnull=True) | PurchaseRequest.objects.filter(
        item_list=inbox, folder__isnull=False
    ):
        if request.folder_id in folders:
            target = list_for_folder(request.folder_id)
        else:
            target = inbox
        if request.item_list_id == target.id:
            continue
        request.item_list = target
        if request.state not in [state['key'] for state in target.states or []]:
            request.state = target.default_state or ''
        metadata = dict(request.metadata or {})
        metadata['history'] = list(metadata.get('history') or []) + [{
            'at': timezone.now().isoformat(),
            'event': 'migrated',
            'by': None,
            'folder': path(folders[request.folder_id]) if request.folder_id in folders else None,
            'list': {'id': str(target.id), 'name': target.name},
        }]
        request.metadata = metadata
        request.save(update_fields=['item_list', 'state', 'metadata'])


class Migration(migrations.Migration):

    dependencies = [
        ("nextintranet_warehouse", "0074_item_lists"),
    ]

    operations = [
        migrations.RunPython(reconcile_requests, migrations.RunPython.noop),
    ]
