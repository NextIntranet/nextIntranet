from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from nextintranet_backend.models.userAccessPermission import UserAccessPermission
from nextintranet_warehouse.models.component import Component, Supplier
from nextintranet_warehouse.models.lists import ItemList, UserDefaultList, requests_list
from nextintranet_warehouse.models.purchase import Purchase, PurchaseRequest
from nextintranet_warehouse.services import purchase as purchase_service

STATES = [
    {'key': 'todo', 'label': 'To do'},
    {'key': 'done', 'label': 'Done', 'done': True},
]


class ItemListTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        users = get_user_model().objects
        cls.alice = users.create_user(username='alice', email='a@example.com', password='x')
        cls.bob = users.create_user(username='bob', email='b@example.com', password='x')
        for user in (cls.alice, cls.bob):
            UserAccessPermission.objects.create(user=user, area='warehouse', level='write')
        UserAccessPermission.objects.create(user=cls.alice, area='warehouse-operations', level='write')
        cls.component = Component.objects.create(name='R 10k')

    def client_for(self, user):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {RefreshToken.for_user(user).access_token}')
        return client

    def test_request_without_list_goes_to_requests_inbox(self):
        item = PurchaseRequest.objects.create(component=self.component, quantity=2)
        self.assertEqual(item.item_list, requests_list())
        self.assertEqual(item.state, 'requested')
        self.assertTrue(item.item_list.counts_as_demand)

    def test_default_list_is_created_and_add_merges(self):
        client = self.client_for(self.alice)
        default = client.get('/api/v1/store/list/default/').json()
        self.assertEqual(default['name'], 'My list')
        self.assertEqual(default['visibility'], 'private')
        self.assertTrue(default['is_default'])

        first = client.post('/api/v1/store/list/default/add/', {'component_id': str(self.component.id), 'quantity': 3}, format='json')
        self.assertEqual(first.status_code, 201, first.content)
        second = client.post('/api/v1/store/list/default/add/', {'component_id': str(self.component.id), 'quantity': 2}, format='json')
        self.assertEqual(first.json()['item']['id'], second.json()['item']['id'])
        self.assertEqual(second.json()['item']['quantity'], 5)
        events = [h['event'] for h in second.json()['item']['metadata']['history']]
        self.assertEqual(events, ['created', 'quantity'])

        # Free-text item without a component.
        free = client.post('/api/v1/store/list/default/add/', {'item_name': 'Kapton tape'}, format='json')
        self.assertEqual(free.status_code, 201, free.content)

    def test_private_list_is_hidden_from_others(self):
        private = ItemList.objects.create(name='Alice/Secret', owner=self.alice)
        PurchaseRequest.objects.create(item_list=private, component=self.component)
        bob = self.client_for(self.bob)
        names = [row['name'] for row in bob.get('/api/v1/store/list/').json()]
        self.assertNotIn('Alice/Secret', names)
        self.assertEqual(bob.get(f'/api/v1/store/list/{private.id}/').status_code, 404)
        items = bob.get(f'/api/v1/store/purchase-requests/?list={private.id}').json()['results']
        self.assertEqual(items, [])
        add = bob.post(f'/api/v1/store/list/{private.id}/add/', {'item_name': 'x'}, format='json')
        self.assertEqual(add.status_code, 404)

    def test_shared_list_items_editable_but_list_managed_by_owner(self):
        shared = ItemList.objects.create(name='SpaceDOS/Purchase', owner=self.alice, visibility='shared', states=STATES)
        bob = self.client_for(self.bob)
        add = bob.post(f'/api/v1/store/list/{shared.id}/add/', {'component_id': str(self.component.id)}, format='json')
        self.assertEqual(add.status_code, 201)
        self.assertEqual(add.json()['item']['state'], 'todo')
        rename = bob.patch(f'/api/v1/store/list/{shared.id}/', {'name': 'Hijacked'}, format='json')
        self.assertEqual(rename.status_code, 403)
        alice = self.client_for(self.alice)
        rename = alice.patch(f'/api/v1/store/list/{shared.id}/', {'name': ' SpaceDOS / Purchase B '}, format='json')
        self.assertEqual(rename.json()['name'], 'SpaceDOS/Purchase B')

    def test_state_validation_and_move_resets_state(self):
        source = ItemList.objects.create(name='A', owner=self.alice, states=STATES)
        target = ItemList.objects.create(name='B', owner=self.alice)  # no states
        client = self.client_for(self.alice)
        item = client.post(f'/api/v1/store/list/{source.id}/add/', {'component_id': str(self.component.id)}, format='json').json()['item']

        bad = client.patch(f"/api/v1/store/purchase-request/{item['id']}/", {'state': 'nope'}, format='json')
        self.assertEqual(bad.status_code, 400)
        ok = client.patch(f"/api/v1/store/purchase-request/{item['id']}/", {'state': 'done', 'checked': True}, format='json')
        self.assertEqual(ok.json()['state'], 'done')

        moved = client.post('/api/v1/store/list/move-items/', {'item_ids': [item['id']], 'target_list': str(target.id)}, format='json')
        self.assertEqual(moved.json()['moved'], 1)
        row = PurchaseRequest.objects.get(id=item['id'])
        self.assertEqual(row.item_list, target)
        self.assertEqual(row.state, '')
        events = [h['event'] for h in row.metadata['history']]
        self.assertEqual(events, ['created', 'checked', 'state', 'moved'])

    def test_history_cannot_be_overwritten(self):
        item_list = ItemList.objects.create(name='A', owner=self.alice)
        client = self.client_for(self.alice)
        item = client.post(f'/api/v1/store/list/{item_list.id}/add/', {'item_name': 'x'}, format='json').json()['item']
        resp = client.patch(
            f"/api/v1/store/purchase-request/{item['id']}/",
            {'metadata': {'history': [], 'vendor_ref': 'abc'}},
            format='json',
        )
        self.assertEqual(resp.json()['metadata']['vendor_ref'], 'abc')
        self.assertEqual(len(resp.json()['metadata']['history']), 1)

    def test_only_demand_lists_count_as_requested(self):
        PurchaseRequest.objects.create(component=self.component, quantity=4)  # Requests inbox
        scratch = ItemList.objects.create(name='Working BOM', owner=self.alice, visibility='shared')
        PurchaseRequest.objects.create(item_list=scratch, component=self.component, quantity=100)
        client = self.client_for(self.alice)
        rows = client.get('/api/v1/store/purchase-requests/').json()['results']
        self.assertEqual([r['quantity'] for r in rows], [4])
        detail = client.get(f'/api/v1/store/component/{self.component.id}/')
        self.assertEqual(detail.status_code, 200, detail.content)
        self.assertEqual(detail.json()['inventory_summary']['purchase_requested_quantity'], 4.0)

    def test_duplicate_copies_items_without_purchase(self):
        supplier = Supplier.objects.create(name='Mouser')
        purchase = Purchase.objects.create(supplier=supplier)
        source = ItemList.objects.create(name='Batch 1', owner=self.alice, visibility='shared', states=STATES)
        item = PurchaseRequest.objects.create(item_list=source, component=self.component, quantity=7, state='done')
        purchase_service.assign_requests_to_purchase(purchase, [item.id], self.alice)
        item.refresh_from_db()
        self.assertEqual(item.metadata['history'][-1]['event'], 'purchase')

        client = self.client_for(self.bob)
        copy = client.post(f'/api/v1/store/list/{source.id}/duplicate/', {'name': 'Batch 2'}, format='json')
        self.assertEqual(copy.status_code, 201, copy.content)
        data = copy.json()
        self.assertEqual(data['visibility'], 'private')
        self.assertEqual(data['item_count'], 1)
        new_item = PurchaseRequest.objects.get(item_list_id=data['id'])
        self.assertIsNone(new_item.purchase)
        self.assertEqual(new_item.state, 'todo')
        self.assertEqual(new_item.quantity, 7)

        # List view shows purchased items with the purchase status.
        rows = client.get(f'/api/v1/store/purchase-requests/?list={source.id}').json()['results']
        self.assertEqual(rows[0]['purchase_status'], 'draft')

    def test_set_default_and_rename_prefix(self):
        a = ItemList.objects.create(name='SpaceDOS/Purchase', owner=self.alice)
        b = ItemList.objects.create(name='SpaceDOS/BOM/Rev A', owner=self.alice)
        other = ItemList.objects.create(name='SpaceDOSX', owner=self.alice)
        foreign = ItemList.objects.create(name='SpaceDOS/Bob', owner=self.bob, visibility='shared')
        client = self.client_for(self.alice)
        client.post(f'/api/v1/store/list/{a.id}/set-default/')
        self.assertEqual(UserDefaultList.objects.get(user=self.alice).item_list, a)
        resp = client.post('/api/v1/store/list/rename-prefix/', {'old': 'SpaceDOS', 'new': 'Space DOS'}, format='json')
        self.assertEqual(resp.json()['renamed'], 2)
        names = set(ItemList.objects.values_list('name', flat=True))
        self.assertTrue({'Space DOS/Purchase', 'Space DOS/BOM/Rev A', 'SpaceDOSX', 'SpaceDOS/Bob'} <= names)

    def test_system_list_cannot_be_deleted_or_archived(self):
        inbox = requests_list()
        admin = get_user_model().objects.create_user(username='boss', email='c@example.com', password='x')
        UserAccessPermission.objects.create(user=admin, area='warehouse', level='admin')
        client = self.client_for(admin)
        self.assertEqual(client.delete(f'/api/v1/store/list/{inbox.id}/').status_code, 403)
        self.assertEqual(client.patch(f'/api/v1/store/list/{inbox.id}/', {'archived': True}, format='json').status_code, 400)
        self.assertEqual(self.client_for(self.bob).patch(f'/api/v1/store/list/{inbox.id}/', {'name': 'x'}, format='json').status_code, 403)

    def test_removing_a_state_resets_items(self):
        item_list = ItemList.objects.create(name='A', owner=self.alice, states=STATES, default_state='todo')
        item = PurchaseRequest.objects.create(item_list=item_list, component=self.component, state='done')
        client = self.client_for(self.alice)
        resp = client.patch(f'/api/v1/store/list/{item_list.id}/', {'states': [{'key': 'todo', 'label': 'To do'}]}, format='json')
        self.assertEqual(resp.status_code, 200, resp.content)
        item.refresh_from_db()
        self.assertEqual(item.state, 'todo')
        bad = client.patch(f'/api/v1/store/list/{item_list.id}/', {'default_state': 'gone'}, format='json')
        self.assertEqual(bad.status_code, 400)

    def test_items_to_purchase_groups_components(self):
        from nextintranet_warehouse.models.component import SupplierRelation

        supplier = Supplier.objects.create(name='TME')
        SupplierRelation.objects.create(component=self.component, supplier=supplier, symbol='RC0603-10K')
        item_list = ItemList.objects.create(name='SpaceDOS/Purchase', owner=self.alice, visibility='shared')
        a = PurchaseRequest.objects.create(item_list=item_list, component=self.component, quantity=3)
        b = PurchaseRequest.objects.create(item_list=item_list, component=self.component, quantity=2)
        c = PurchaseRequest.objects.create(item_list=item_list, item_name='Kapton tape', quantity=1)
        denied = self.client_for(self.bob).post('/api/v1/store/list/to-purchase/', {
            'item_ids': [str(a.id)], 'supplier_id': str(supplier.id),
        }, format='json')
        self.assertEqual(denied.status_code, 403)
        client = self.client_for(self.alice)
        resp = client.post('/api/v1/store/list/to-purchase/', {
            'item_ids': [str(a.id), str(b.id), str(c.id)], 'supplier_id': str(supplier.id),
        }, format='json')
        self.assertEqual(resp.status_code, 201, resp.content)
        purchase = Purchase.objects.get(id=resp.json()['purchase_id'])
        lines = {line.symbol: line for line in purchase.items.all()}
        self.assertEqual(lines['RC0603-10K'].quantity, 5)
        self.assertEqual(lines['Kapton tape'].item_type, 'non_stock')
        self.assertEqual(PurchaseRequest.objects.filter(purchase=purchase).count(), 3)

        # Already purchased items are not taken twice.
        again = client.post('/api/v1/store/list/to-purchase/', {'item_ids': [str(a.id)], 'purchase_id': str(purchase.id)}, format='json')
        self.assertEqual(again.status_code, 400)

    def test_items_to_transfers(self):
        from nextintranet_warehouse.models.transfer import TransferRequest
        from nextintranet_warehouse.models.warehouse import Warehouse

        prague = Warehouse.objects.create(name='Prague', is_warehouse=True)
        brno = Warehouse.objects.create(name='Brno', is_warehouse=True)
        shelf = Warehouse.objects.create(name='Shelf A', parent=brno, can_store_items=True)
        item_list = ItemList.objects.create(name='Move to Brno', owner=self.alice)
        item = PurchaseRequest.objects.create(item_list=item_list, component=self.component, quantity=4)
        PurchaseRequest.objects.create(item_list=item_list, item_name='free text', quantity=1)
        client = self.client_for(self.alice)
        same = client.post('/api/v1/store/list/to-transfer/', {
            'item_ids': [str(item.id)], 'source_warehouse': str(brno.id), 'target_location': str(shelf.id),
        }, format='json')
        self.assertEqual(same.status_code, 400)
        resp = client.post('/api/v1/store/list/to-transfer/', {
            'item_ids': [str(i.id) for i in item_list.items.all()],
            'source_warehouse': str(prague.id), 'target_location': str(shelf.id),
        }, format='json')
        self.assertEqual(resp.status_code, 201, resp.content)
        transfer = TransferRequest.objects.get(id=resp.json()['transfer_ids'][0])
        self.assertEqual(transfer.quantity, 4)
        self.assertEqual(transfer.source['list_id'], str(item_list.id))
        item.refresh_from_db()
        self.assertEqual(item.metadata['history'][-1]['event'], 'transfer')

    def test_requests_alias_and_any_list(self):
        inbox_item = PurchaseRequest.objects.create(component=self.component, quantity=1)
        scratch = ItemList.objects.create(name='Scratch', owner=self.alice)
        PurchaseRequest.objects.create(item_list=scratch, component=self.component, quantity=2)
        hidden = ItemList.objects.create(name='Bob only', owner=self.bob)
        PurchaseRequest.objects.create(item_list=hidden, component=self.component, quantity=3)
        client = self.client_for(self.alice)
        alias = client.get('/api/v1/store/list/requests/').json()
        self.assertEqual(alias['id'], str(inbox_item.item_list_id))
        self.assertTrue(alias['is_system'])
        rows = client.get(f'/api/v1/store/purchase-requests/?component={self.component.id}&any_list=1').json()['results']
        self.assertEqual(sorted(r['quantity'] for r in rows), [1, 2])

    def test_items_carry_stock_in_total_and_home_location(self):
        from nextintranet_backend.models.userSettings import UserSetting
        from nextintranet_warehouse.models.component import Packet
        from nextintranet_warehouse.models.warehouse import Warehouse

        prague = Warehouse.objects.create(name='Prague', is_warehouse=True)
        shelf = Warehouse.objects.create(name='Shelf', parent=prague, can_store_items=True)
        brno = Warehouse.objects.create(name='Brno', is_warehouse=True, can_store_items=True)
        Packet.objects.create(component=self.component, location=shelf, count=30)
        Packet.objects.create(component=self.component, location=shelf, count=12)
        Packet.objects.create(component=self.component, location=brno, count=5)
        item_list = ItemList.objects.create(name='A', owner=self.alice)
        item = PurchaseRequest.objects.create(item_list=item_list, component=self.component, quantity=1)
        client = self.client_for(self.alice)

        data = client.get(f'/api/v1/store/purchase-requests/?list={item_list.id}').json()
        self.assertIsNone(data['home_location'])
        self.assertEqual(data['results'][0]['stock_quantity'], 47.0)
        self.assertIsNone(data['results'][0]['home_stock_quantity'])

        UserSetting.objects.update_or_create(user=self.alice, defaults={'home_location': prague})
        data = client.get(f'/api/v1/store/purchase-requests/?list={item_list.id}').json()
        self.assertEqual(data['home_location']['name'], 'Prague')
        self.assertEqual(data['results'][0]['home_stock_quantity'], 42.0)
        patched = client.patch(f'/api/v1/store/purchase-request/{item.id}/', {'quantity': 2}, format='json').json()
        self.assertEqual(patched['home_stock_quantity'], 42.0)

    def test_mcp_sees_shared_lists_and_the_token_owners_private_lists(self):
        from types import SimpleNamespace

        from nextintranet_backend.models.serviceToken import ServiceToken
        from nextintranet_warehouse.mcp_tools import WarehouseReadToolset, WarehouseWriteToolset

        def toolsets(user):
            request = SimpleNamespace(auth=ServiceToken(scopes=['mcp:read', 'mcp:write'], created_by=user))
            return WarehouseReadToolset(request=request), WarehouseWriteToolset(request=request)

        alice_private = ItemList.objects.create(name='Alice/Secret', owner=self.alice)
        shared = ItemList.objects.create(name='Team', owner=self.bob, visibility='shared')
        secret_item = PurchaseRequest.objects.create(item_list=alice_private, component=self.component, quantity=1)

        read, write = toolsets(self.alice)
        names = {row['name'] for row in read.list_item_lists()}
        self.assertTrue({'Alice/Secret', 'Team', 'Requests'} <= names)
        self.assertEqual(read.get_purchase_request(str(secret_item.id))['list_name'], 'Alice/Secret')
        rows = read.list_purchase_requests(list_id=str(alice_private.id))
        self.assertEqual([row['id'] for row in rows], [str(secret_item.id)])

        # Adding to a private list merges like the UI and logs the history.
        added = write.create_purchase_request(quantity=2, component_id=str(self.component.id), list_id=str(alice_private.id))
        self.assertEqual(added['id'], str(secret_item.id))
        self.assertEqual(added['quantity'], 3)
        default = write.create_purchase_request(item_name='Kapton tape', list_id='default')
        self.assertEqual(default['list_name'], 'My list')
        updated = write.update_purchase_request(str(secret_item.id), quantity=5, description='for Rev B')
        self.assertEqual(updated['quantity'], 5)
        events = [h['event'] for h in PurchaseRequest.objects.get(id=secret_item.id).metadata['history']]
        self.assertEqual(events[-2:], ['quantity', 'edited'])
        # Without list_id the request still goes into the shared inbox.
        inbox = write.create_purchase_request(item_name='Solder')
        self.assertEqual(inbox['list_name'], 'Requests')

        # Bob's token sees the shared lists only, not Alice's private one.
        bob_read, bob_write = toolsets(self.bob)
        bob_names = {row['name'] for row in bob_read.list_item_lists()}
        self.assertIn('Team', bob_names)
        self.assertNotIn('Alice/Secret', bob_names)
        with self.assertRaises(PurchaseRequest.DoesNotExist):
            bob_read.get_purchase_request(str(secret_item.id))
        with self.assertRaises(PurchaseRequest.DoesNotExist):
            bob_write.delete_purchase_request(str(secret_item.id))
        with self.assertRaises(ValueError):
            bob_write.create_purchase_request(item_name='x', list_id=str(alice_private.id))
        self.assertEqual(bob_write.create_purchase_request(item_name='Flux', list_id=str(shared.id))['list_name'], 'Team')

        # A token without an owner sees the shared lists only.
        anon_read, _ = toolsets(None)
        self.assertNotIn('Alice/Secret', {row['name'] for row in anon_read.list_item_lists()})
