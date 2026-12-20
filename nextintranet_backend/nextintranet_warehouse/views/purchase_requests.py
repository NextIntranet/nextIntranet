from django.db.models import DecimalField, OuterRef, Q, Subquery, Sum, Value
from django.db.models.functions import Coalesce
from rest_framework.exceptions import PermissionDenied
from rest_framework import generics, serializers
from rest_framework.pagination import PageNumberPagination
from rest_framework.permissions import IsAuthenticated

from nextintranet_backend.permissions import AreaAccessPermission
from nextintranet_backend.models.userSettings import UserSetting
from nextintranet_warehouse.models.component import Component, Packet, PacketState, SupplierRelation
from nextintranet_warehouse.models.lists import ItemList
from nextintranet_warehouse.models.purchase import Purchase, PurchaseRequest
from nextintranet_warehouse.services import lists as list_service
from nextintranet_warehouse.models.warehouse import Warehouse


class SupplierRelationSummarySerializer(serializers.ModelSerializer):
    supplier_id = serializers.UUIDField(source='supplier.id', read_only=True)
    supplier_name = serializers.CharField(source='supplier.name', read_only=True)

    class Meta:
        model = SupplierRelation
        fields = ['id', 'supplier_id', 'supplier_name', 'symbol']


def home_location_for(user):
    """The user's default warehouse/location (Settings → home location), or None."""
    if user is None or not getattr(user, 'is_authenticated', False):
        return None
    settings = UserSetting.objects.filter(user=user).select_related('home_location').first()
    return settings.home_location if settings else None


def _stock_subquery(location_ids=None):
    packets = Packet.objects.filter(component=OuterRef('component_id'), state=PacketState.STOCKED)
    if location_ids is not None:
        packets = packets.filter(location_id__in=location_ids)
    return Coalesce(
        Subquery(packets.values('component').annotate(s=Sum('count')).values('s')[:1]),
        Value(0),
        output_field=DecimalField(),
    )


def with_stock(queryset, home_location):
    """Annotate items with stocked quantity: in total, and in the user's home location subtree."""
    queryset = queryset.annotate(_stock_total=_stock_subquery())
    if home_location is not None:
        ids = list(home_location.get_descendants(include_self=True).values_list('id', flat=True))
        queryset = queryset.annotate(_stock_home=_stock_subquery(ids))
    return queryset


class PurchaseRequestSerializer(serializers.ModelSerializer):
    component_id = serializers.PrimaryKeyRelatedField(
        source='component',
        queryset=Component.objects.all(),
        required=False,
        allow_null=True
    )
    component_name = serializers.CharField(source='component.name', read_only=True)
    requested_by_name = serializers.SerializerMethodField()
    purchase_id = serializers.PrimaryKeyRelatedField(
        source='purchase',
        queryset=Purchase.objects.all(),
        required=False,
        allow_null=True
    )
    target_location = serializers.PrimaryKeyRelatedField(
        queryset=Warehouse.objects.all(),
        required=False,
        allow_null=True,
    )
    target_location_name = serializers.SerializerMethodField()
    source = serializers.JSONField(read_only=True)
    list_id = serializers.PrimaryKeyRelatedField(
        source='item_list',
        queryset=ItemList.objects.all(),
        required=False,
    )
    list_name = serializers.CharField(source='item_list.name', read_only=True)
    metadata = serializers.JSONField(required=False)
    purchase_status = serializers.CharField(source='purchase.status', read_only=True, default=None)
    requested_by_id = serializers.IntegerField(read_only=True)
    stock_quantity = serializers.SerializerMethodField()
    home_stock_quantity = serializers.SerializerMethodField()
    suppliers = serializers.SerializerMethodField()
    mfpn = serializers.SerializerMethodField()
    matching_supplier_relation_id = serializers.SerializerMethodField()

    class Meta:
        model = PurchaseRequest
        fields = [
            'id',
            'component_id',
            'component_name',
            'item_name',
            'quantity',
            'description',
            'requested_by_name',
            'purchase_id',
            'target_location',
            'target_location_name',
            'source',
            'list_id',
            'list_name',
            'state',
            'checked',
            'position',
            'metadata',
            'purchase_status',
            'requested_by_id',
            'updated_at',
            'stock_quantity',
            'home_stock_quantity',
            'suppliers',
            'mfpn',
            'matching_supplier_relation_id',
            'created_at',
            'updated_at',
        ]
        read_only_fields = [
            'id',
            'component_name',
            'requested_by_name',
            'suppliers',
            'mfpn',
            'matching_supplier_relation_id',
            'created_at',
        ]

    def _stock(self, obj):
        """(total, home) stocked quantity; from the list annotations, or computed for a single item."""
        if not obj.component_id:
            return None, None
        if hasattr(obj, '_stock_total'):
            return obj._stock_total, getattr(obj, '_stock_home', None)
        home = self.context.get('home_location', 'unset')
        if home == 'unset':
            request = self.context.get('request')
            home = home_location_for(getattr(request, 'user', None))
            self.context['home_location'] = home
        annotated = with_stock(PurchaseRequest.objects.filter(pk=obj.pk), home).first()
        if annotated is None:
            return None, None
        return annotated._stock_total, getattr(annotated, '_stock_home', None)

    def get_stock_quantity(self, obj):
        total, _home = self._stock(obj)
        return float(total) if total is not None else None

    def get_home_stock_quantity(self, obj):
        _total, home = self._stock(obj)
        return float(home) if home is not None else None

    def get_target_location_name(self, obj):
        return obj.target_location.full_path if obj.target_location_id else None

    def validate_target_location(self, value):
        if value is not None and not (value.is_warehouse or value.can_store_items):
            raise serializers.ValidationError(
                f"Location '{value.full_path}' is neither a warehouse nor a storage position."
            )
        return value

    def get_suppliers(self, obj):
        if not obj.component:
            return []
        relations = obj.component.suppliers.all()
        return SupplierRelationSummarySerializer(relations, many=True).data

    def get_mfpn(self, obj):
        if not obj.component:
            return None
        name_candidates = {'mfpn', 'mpn', 'manufacturer part number', 'symbol/mfpn', 'symbol mfpn'}
        for param in obj.component.parameters.all():
            if not param.parameter_type or not param.value:
                continue
            name = param.parameter_type.name.strip().lower()
            if name in name_candidates:
                return param.value
        return None

    def get_matching_supplier_relation_id(self, obj):
        if not obj.component:
            return None
        supplier_id = self.context.get('supplier_id')
        if not supplier_id:
            return None
        for relation in obj.component.suppliers.all():
            if str(relation.supplier_id) == str(supplier_id):
                return relation.id
        return None

    def get_requested_by_name(self, obj):
        if not obj.requested_by:
            return None
        full_name = obj.requested_by.get_full_name()
        return full_name or obj.requested_by.username

    def _user(self):
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        return user if user is not None and user.is_authenticated else None

    def validate_list_id(self, value):
        user = self._user()
        if value is not None and user is not None and not value.can_edit_items(user):
            raise serializers.ValidationError('You cannot add items to this list.')
        return value

    def validate_metadata(self, value):
        if not isinstance(value, dict):
            raise serializers.ValidationError('Metadata must be an object.')
        return value

    def validate(self, attrs):
        item_list = attrs.get('item_list') or (self.instance.item_list if self.instance else None)
        state = attrs.get('state')
        if state and item_list is not None and state not in item_list.state_keys:
            raise serializers.ValidationError({'state': f'"{state}" is not a state of list "{item_list.name}".'})
        return attrs

    def create(self, validated_data):
        user = self._user()
        if user:
            validated_data['requested_by'] = user
        item_list = validated_data.get('item_list')
        metadata = dict(validated_data.pop('metadata', None) or {})
        metadata.pop('history', None)
        instance = PurchaseRequest(**validated_data)
        instance.metadata = metadata
        if item_list is not None:
            if not instance.state:
                instance.state = item_list.initial_state()
            instance.position = list_service.next_position(item_list)
        instance.save()  # assigns the Requests list when none was given
        list_service.log(instance, 'created', user, list={'id': str(instance.item_list_id), 'name': instance.item_list.name})
        instance.save(update_fields=['metadata', 'updated_at'])
        return instance

    def update(self, instance, validated_data):
        user = self._user()
        if instance.item_list is not None and user is not None and not instance.item_list.can_edit_items(user):
            raise PermissionDenied('You cannot change items of this list.')
        target = validated_data.pop('item_list', None)
        state = validated_data.pop('state', None)
        if 'metadata' in validated_data:
            # Machine data can be set, the history is kept by the server.
            metadata = dict(validated_data.pop('metadata') or {})
            metadata['history'] = (instance.metadata or {}).get('history', [])
            instance.metadata = metadata
        if 'checked' in validated_data and validated_data['checked'] != instance.checked:
            list_service.log(instance, 'checked', user, checked=validated_data['checked'])
        if 'quantity' in validated_data and validated_data['quantity'] != instance.quantity:
            list_service.log(instance, 'quantity', user, **{'from': instance.quantity, 'to': validated_data['quantity']})
        for field, value in validated_data.items():
            setattr(instance, field, value)
        if target is not None and target.id != instance.item_list_id:
            list_service.move_items([instance], target, user)  # saves, state = target's initial
            if state is not None:
                list_service.set_state(instance, state, user)
                instance.save()
            return instance
        if state is not None:
            list_service.set_state(instance, state, user)
        instance.save()
        return instance


class PurchaseRequestPagination(PageNumberPagination):
    page_size = 25
    page_size_query_param = 'page_size'
    max_page_size = 1000


class PurchaseRequestListAPIView(generics.ListCreateAPIView):
    serializer_class = PurchaseRequestSerializer
    pagination_class = PurchaseRequestPagination
    permission_classes = [IsAuthenticated, AreaAccessPermission]
    required_permission_area = 'warehouse'
    required_level = 'read'

    def get_queryset(self):
        queryset = PurchaseRequest.objects.select_related('component', 'requested_by', 'purchase', 'target_location', 'item_list')\
            .prefetch_related('component__suppliers__supplier', 'component__parameters__parameter_type')
        search = self.request.query_params.get('search')
        supplier = self.request.query_params.get('supplier')
        component = self.request.query_params.get('component')
        assigned = self.request.query_params.get('assigned')
        target_location = self.request.query_params.get('target_location')
        bom_id = self.request.query_params.get('bom_id')
        item_list = self.request.query_params.get('list')
        state = self.request.query_params.get('state')
        checked = self.request.query_params.get('checked')

        queryset = queryset.filter(item_list__in=ItemList.objects.visible_to(self.request.user))
        any_list = self.request.query_params.get('any_list') in ('1', 'true')
        if item_list:
            # A list view shows all its items, the purchased ones too, unless `assigned` says otherwise.
            queryset = queryset.filter(item_list_id=item_list)
            if assigned is None:
                assigned = 'all'
        elif any_list:
            # Every visible list, purchased items included (e.g. "on lists" on the component page).
            if assigned is None:
                assigned = 'all'
        else:
            queryset = queryset.filter(item_list__counts_as_demand=True)

        if state:
            queryset = queryset.filter(state=state)
        if checked is not None and checked != '':
            queryset = queryset.filter(checked=checked.lower() in ('1', 'true'))

        if assigned is None or assigned.lower() in ('0', 'false', ''):
            queryset = queryset.filter(purchase__isnull=True)
        elif assigned.lower() in ('1', 'true'):
            queryset = queryset.filter(purchase__isnull=False)

        if search:
            queryset = queryset.filter(
                Q(component__name__icontains=search) |
                Q(item_name__icontains=search) |
                Q(description__icontains=search) |
                Q(requested_by__username__icontains=search)
            )

        if supplier:
            queryset = queryset.filter(component__suppliers__supplier_id=supplier)

        if component:
            queryset = queryset.filter(component_id=component)

        if target_location:
            locations = Warehouse.objects.filter(id=target_location).get_descendants(include_self=True)
            queryset = queryset.filter(target_location__in=locations)

        if bom_id:
            queryset = queryset.filter(source__bom_id=str(bom_id))

        queryset = with_stock(queryset.distinct(), self._home_location())
        if item_list:
            return queryset.order_by('position', 'created_at')
        return queryset.order_by('-created_at')

    def _home_location(self):
        if not hasattr(self, '_home_location_cache'):
            self._home_location_cache = home_location_for(self.request.user)
        return self._home_location_cache

    def list(self, request, *args, **kwargs):
        response = super().list(request, *args, **kwargs)
        home = self._home_location()
        # Name of the warehouse the home_stock_quantity of each item counts in.
        if isinstance(response.data, dict):
            response.data['home_location'] = (
                {'id': str(home.id), 'name': home.full_path} if home is not None else None
            )
        return response

    def get_serializer_context(self):
        context = super().get_serializer_context()
        supplier_id = self.request.query_params.get('supplier')
        if supplier_id:
            context['supplier_id'] = supplier_id
        return context


class PurchaseRequestDetailAPIView(generics.RetrieveUpdateDestroyAPIView):
    serializer_class = PurchaseRequestSerializer
    permission_classes = [IsAuthenticated, AreaAccessPermission]
    required_permission_area = 'warehouse'
    required_level = 'read'

    def get_queryset(self):
        return PurchaseRequest.objects.select_related(
            'component', 'requested_by', 'purchase', 'target_location', 'item_list'
        ).prefetch_related(
            'component__suppliers__supplier', 'component__parameters__parameter_type'
        ).filter(item_list__in=ItemList.objects.visible_to(self.request.user))

    def perform_destroy(self, instance):
        if instance.item_list is not None and not instance.item_list.can_edit_items(self.request.user):
            raise PermissionDenied('You cannot change items of this list.')
        instance.delete()
