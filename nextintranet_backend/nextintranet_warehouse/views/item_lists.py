"""Item lists API (docs/item-lists-plan.md). Items themselves are served by purchase_requests.py."""
from django.db.models import Count, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from nextintranet_backend.permissions import LEVEL_ORDER, AreaAccessPermission
from nextintranet_backend.routers import NoFormatSuffixRouter as DefaultRouter
from nextintranet_warehouse.models.component import Component, Supplier
from nextintranet_warehouse.models.lists import (
    ItemList,
    UserDefaultList,
    default_list_for,
    requests_list,
    normalize_list_name,
    normalize_states,
)
from nextintranet_warehouse.models.purchase import Purchase, PurchaseRequest
from nextintranet_warehouse.models.warehouse import Warehouse
from nextintranet_warehouse.services import lists as list_service


class ItemListSerializer(serializers.ModelSerializer):
    owner_name = serializers.SerializerMethodField()
    is_system = serializers.BooleanField(read_only=True)
    is_default = serializers.SerializerMethodField()
    can_manage = serializers.SerializerMethodField()
    archived = serializers.BooleanField(required=False, write_only=True)
    item_count = serializers.IntegerField(read_only=True, default=0)
    open_count = serializers.IntegerField(read_only=True, default=0)

    class Meta:
        model = ItemList
        fields = [
            'id', 'name', 'description', 'owner', 'owner_name', 'visibility', 'states', 'default_state',
            'counts_as_demand', 'system_key', 'is_system', 'is_default', 'can_manage', 'archived',
            'archived_at', 'item_count', 'open_count', 'metadata', 'created_at', 'updated_at',
        ]
        read_only_fields = ['id', 'owner', 'system_key', 'archived_at', 'created_at', 'updated_at']

    def _user(self):
        request = self.context.get('request')
        return getattr(request, 'user', None)

    def get_owner_name(self, obj):
        if not obj.owner:
            return None
        return obj.owner.get_full_name() or obj.owner.username

    def get_is_default(self, obj):
        default_id = self.context.get('default_list_id')
        if default_id is None:
            user = self._user()
            pref = UserDefaultList.objects.filter(user=user).first() if user else None
            default_id = pref.item_list_id if pref else ''
            self.context['default_list_id'] = default_id
        return str(obj.id) == str(default_id)

    def get_can_manage(self, obj):
        return obj.can_manage(self._user())

    def validate_name(self, value):
        value = normalize_list_name(value)
        if not value:
            raise serializers.ValidationError('Name is required.')
        return value

    def validate_states(self, value):
        try:
            return normalize_states(value)
        except Exception as exc:  # django ValidationError
            raise serializers.ValidationError(getattr(exc, 'messages', [str(exc)]))

    def validate(self, attrs):
        states = attrs.get('states', self.instance.states if self.instance else [])
        default_state = attrs.get('default_state', self.instance.default_state if self.instance else '')
        keys = [s['key'] for s in states or []]
        if default_state and default_state not in keys:
            raise serializers.ValidationError({'default_state': 'Default state must be one of the list states.'})
        if self.instance and self.instance.is_system and 'visibility' in attrs and attrs['visibility'] != self.instance.visibility:
            raise serializers.ValidationError({'visibility': 'The system list stays shared.'})
        return attrs

    def create(self, validated_data):
        validated_data.pop('archived', None)
        validated_data['owner'] = self._user()
        return super().create(validated_data)

    def update(self, instance, validated_data):
        archived = validated_data.pop('archived', None)
        if archived is not None:
            if archived and instance.is_system:
                raise serializers.ValidationError({'archived': 'The system list cannot be archived.'})
            instance.archived_at = (instance.archived_at or timezone.now()) if archived else None
        instance = super().update(instance, validated_data)
        # Items whose state the list no longer has fall back to its initial state.
        keys = instance.state_keys
        stale = instance.items.exclude(state__in=keys) if keys else instance.items.exclude(state='')
        stale.update(state=instance.initial_state())
        return instance


def _annotated(queryset):
    return queryset.select_related('owner').annotate(
        item_count=Count('items', distinct=True),
        open_count=Count('items', filter=Q(items__purchase__isnull=True, items__checked=False), distinct=True),
    )


class ItemListViewSet(viewsets.ModelViewSet):
    serializer_class = ItemListSerializer
    permission_classes = [IsAuthenticated, AreaAccessPermission]
    required_permission_area = 'warehouse'
    required_level = 'read'

    def get_queryset(self):
        queryset = ItemList.objects.visible_to(self.request.user)
        params = self.request.query_params
        if self.action == 'list':
            archived = params.get('archived')
            if archived in (None, '', '0', 'false'):
                queryset = queryset.filter(archived_at__isnull=True)
            elif archived in ('only',):
                queryset = queryset.filter(archived_at__isnull=False)
            if params.get('search'):
                queryset = queryset.filter(name__icontains=params['search'])
            if params.get('demand') in ('1', 'true'):
                queryset = queryset.filter(counts_as_demand=True)
            if params.get('mine') in ('1', 'true'):
                queryset = queryset.filter(owner=self.request.user)
        return _annotated(queryset).order_by('name')

    def get_object(self):
        # Aliases: `default` = my default list, `requests` = the shared Requests list.
        alias = self.kwargs.get('pk')
        if alias in ('default', 'requests'):
            item_list = default_list_for(self.request.user) if alias == 'default' else requests_list()
            return _annotated(ItemList.objects.filter(pk=item_list.pk)).get()
        return super().get_object()

    def _require_manage(self, item_list):
        if not item_list.can_manage(self.request.user):
            raise PermissionDenied('Only the owner or a warehouse admin can change this list.')

    def perform_update(self, serializer):
        self._require_manage(serializer.instance)
        serializer.save()

    def perform_destroy(self, instance):
        self._require_manage(instance)
        if instance.is_system:
            raise PermissionDenied('The system list cannot be deleted.')
        if instance.items.filter(purchase__isnull=False).exists():
            raise PermissionDenied('The list has items in a purchase; archive it instead.')
        instance.delete()

    @action(detail=True, methods=['post'])
    def duplicate(self, request, pk=None):
        source = self.get_object()
        copy = list_service.duplicate_list(
            source, request.user,
            name=request.data.get('name'),
            visibility=request.data.get('visibility'),
        )
        data = self.get_serializer(_annotated(ItemList.objects.filter(pk=copy.pk)).get()).data
        return Response(data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'], url_path='set-default')
    def set_default(self, request, pk=None):
        item_list = self.get_object()
        if item_list.archived_at:
            raise PermissionDenied('An archived list cannot be the default.')
        UserDefaultList.objects.update_or_create(user=request.user, defaults={'item_list': item_list})
        return Response(self.get_serializer(item_list, context={**self.get_serializer_context(), 'default_list_id': item_list.id}).data)

    @action(detail=True, methods=['post'])
    def add(self, request, pk=None):
        item_list = self.get_object()
        component = None
        component_id = request.data.get('component_id')
        if component_id:
            component = get_object_or_404(Component, pk=component_id)
        item = list_service.add_item(
            item_list, request.user,
            component=component,
            item_name=request.data.get('item_name'),
            quantity=request.data.get('quantity') or 1,
            description=request.data.get('description') or '',
            merge=request.data.get('merge', True) not in (False, 'false', '0'),
        )
        from nextintranet_warehouse.views.purchase_requests import PurchaseRequestSerializer

        return Response(
            {
                'list': {'id': str(item_list.id), 'name': item_list.name},
                'item': PurchaseRequestSerializer(item, context={'request': request}).data,
            },
            status=status.HTTP_201_CREATED,
        )

    @action(detail=False, methods=['post'], url_path='move-items')
    def move_items(self, request):
        target = get_object_or_404(ItemList.objects.visible_to(request.user), pk=request.data.get('target_list'))
        ids = request.data.get('item_ids') or []
        items = PurchaseRequest.objects.select_related('item_list').filter(
            id__in=ids, item_list__in=ItemList.objects.visible_to(request.user)
        )
        moved = list_service.move_items(items, target, request.user)
        return Response({'moved': moved, 'target_list': str(target.id)})

    def _require_operations(self, request):
        """Purchases and transfers live in the warehouse-operations area."""
        user = request.user
        if user.is_superuser:
            return
        level = AreaAccessPermission().get_user_level(user, 'warehouse-operations')
        if LEVEL_ORDER.get(level or '', 0) < LEVEL_ORDER['write']:
            raise PermissionDenied('Creating purchases and transfers needs write access to warehouse operations.')

    def _selected_items(self, request):
        ids = request.data.get('item_ids') or []
        return list(
            PurchaseRequest.objects.select_related('item_list', 'component', 'target_location').filter(
                id__in=ids, item_list__in=ItemList.objects.visible_to(request.user)
            ).order_by('position', 'created_at')
        )

    @action(detail=False, methods=['post'], url_path='to-purchase')
    def to_purchase(self, request):
        """Selected items → a new draft purchase for `supplier_id`, or into the open `purchase_id`."""
        self._require_operations(request)
        supplier = purchase = None
        if request.data.get('purchase_id'):
            purchase = get_object_or_404(Purchase, pk=request.data['purchase_id'])
        elif request.data.get('supplier_id'):
            supplier = get_object_or_404(Supplier, pk=request.data['supplier_id'])
        purchase, linked = list_service.items_to_purchase(
            self._selected_items(request), request.user, supplier=supplier, purchase=purchase,
        )
        return Response({'purchase_id': str(purchase.id), 'linked': linked}, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=['post'], url_path='to-transfer')
    def to_transfer(self, request):
        """Selected items → open transfer requests from `source_warehouse` to `target_location`."""
        self._require_operations(request)
        source = Warehouse.objects.filter(pk=request.data.get('source_warehouse')).first()
        target = Warehouse.objects.filter(pk=request.data.get('target_location')).first()
        transfers = list_service.items_to_transfers(
            self._selected_items(request), request.user, source_warehouse=source, target_location=target,
        )
        return Response({'transfer_ids': [str(t.id) for t in transfers]}, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=['post'], url_path='rename-prefix')
    def rename_prefix(self, request):
        renamed = list_service.rename_prefix(request.user, request.data.get('old', ''), request.data.get('new', ''))
        return Response({'renamed': renamed})


ItemListRouter = DefaultRouter(trailing_slash=True)
ItemListRouter.register(r'', ItemListViewSet, basename='item-list')
