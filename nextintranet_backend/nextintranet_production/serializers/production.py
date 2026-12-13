from rest_framework import serializers
from nextintranet_production.models import (
    ProductionFolder,
    Production,
    Template,
    TemplateComponent,
    TemplateComponentRef,
    Realization,
    RealizationComponent,
    TemplateComponentScan,
)
from nextintranet_warehouse.serializers.components import ComponentSerializer


class ProductionFolderSerializer(serializers.ModelSerializer):
    """Serializer pro ProductionFolder s podporou hierarchie"""
    children = serializers.SerializerMethodField()
    full_path = serializers.ReadOnlyField()
    
    class Meta:
        model = ProductionFolder
        fields = ['id', 'name', 'description', 'parent', 'children', 'full_path', 'created_at']
    
    def get_children(self, obj):
        if hasattr(obj, 'get_children'):
            children = obj.get_children()
            return ProductionFolderSerializer(children, many=True).data
        return []


class ProductionFolderListSerializer(serializers.ModelSerializer):
    """Jednoduchý serializer pro seznam složek bez children"""
    full_path = serializers.ReadOnlyField()
    
    class Meta:
        model = ProductionFolder
        fields = ['id', 'name', 'description', 'parent', 'full_path', 'created_at']


class TemplateComponentScanInlineSerializer(serializers.ModelSerializer):
    stock_deducted = serializers.SerializerMethodField()

    class Meta:
        model = TemplateComponentScan
        fields = [
            'id',
            'mode',
            'barcode',
            'resolved_component',
            'resolved_packet_id',
            'qty',
            'stock_operation',
            'stock_deducted',
            'created_at',
        ]

    def get_stock_deducted(self, obj):
        """Quantity currently booked out for this scan; 0 once the operation is returned."""
        operation = obj.stock_operation
        if operation is None:
            return None
        return abs(operation.quantity or 0)


class TemplateComponentRefSerializer(serializers.ModelSerializer):
    class Meta:
        model = TemplateComponentRef
        fields = ['id', 'ref', 'tstamp', 'position']


class TemplateComponentSerializer(serializers.ModelSerializer):
    """Serializer pro TemplateComponent"""
    component_detail = ComponentSerializer(source='component', read_only=True)
    component_name = serializers.CharField(source='component.name', read_only=True)
    linked_component = serializers.UUIDField(source='component.id', read_only=True)
    component_kicad_footprint = serializers.SerializerMethodField()
    scans = TemplateComponentScanInlineSerializer(many=True, read_only=True)
    ref_items = TemplateComponentRefSerializer(many=True, read_only=True)

    class Meta:
        model = TemplateComponent
        fields = [
            'id', 'template', 'component', 'component_detail', 'component_name',
            'linked_component', 'component_kicad_footprint',
            'position', 'notes', 'attributes',
            'source_type', 'ref_group', 'refs', 'ref_items',
            'qty_per_board', 'qty_override_total',
            'value', 'footprint', 'datasheet', 'bom_description',
            'dnp', 'exclude_from_bom', 'side', 'needs_review', 'import_snapshot',
            'sourced_total', 'placed_total', 'scans',
            'created_at'
        ]

    def get_component_kicad_footprint(self, obj):
        component = getattr(obj, 'component', None)
        if not component:
            return None

        parameters = component.parameters.select_related('parameter_type').all()
        fallback_value = None
        for parameter in parameters:
            parameter_name = (parameter.parameter_type.name if parameter.parameter_type else '') or ''
            name_normalized = parameter_name.strip().lower()
            value = (parameter.value or '').strip()
            if not value:
                continue
            if name_normalized == 'kicad:footprint':
                return value
            if name_normalized in {'kicad footprint', 'kicad_footprint'}:
                fallback_value = value
        return fallback_value


class StockWarehouseMixin(serializers.Serializer):
    stock_warehouse_name = serializers.SerializerMethodField()
    reserved = serializers.BooleanField(source='holds_stock', read_only=True)

    def get_stock_warehouse_name(self, obj):
        return obj.stock_warehouse.full_path if obj.stock_warehouse_id else None

    def validate_production(self, value):
        if value is not None and value.kind != Production.KIND_PCB:
            raise serializers.ValidationError('BOM series belong to PCB assembly products only.')
        return value

    def validate_stock_warehouse(self, value):
        if value is not None and not value.is_warehouse:
            raise serializers.ValidationError(f"Location '{value.full_path}' is not a warehouse.")
        if value is None and self.instance is not None and self.instance.reserved_at is not None:
            raise serializers.ValidationError("A reserved BOM needs a warehouse. Unreserve it first.")
        return value


class TemplateSerializer(StockWarehouseMixin, serializers.ModelSerializer):
    """Serializer pro Template"""
    components = TemplateComponentSerializer(many=True, read_only=True)
    production_name = serializers.CharField(source='production.name', read_only=True)
    components_count = serializers.SerializerMethodField()
    source_file_url = serializers.SerializerMethodField()
    ibom_file_url = serializers.SerializerMethodField()
    
    class Meta:
        model = Template
        fields = [
            'id', 'production', 'production_name', 'name', 'description', 
            'version',
            'series_kind', 'source_template',
            'status', 'qty_planned', 'planned_date',
            'source_url', 'source_hash', 'source_file', 'source_file_url', 'source_imported_at',
            'ibom_url', 'ibom_file', 'ibom_file_url', 'ibom_updated_at',
            'production_checkpoint', 'locked_at', 'locked_by',
            'stock_warehouse', 'stock_warehouse_name', 'reserved', 'reserved_at', 'reserved_by',
            'components', 'components_count', 'outputs', 'created_at'
        ]
        read_only_fields = ['reserved_at', 'reserved_by']

    outputs = serializers.SerializerMethodField()

    def get_outputs(self, obj):
        from nextintranet_production.serializers.assembly import ProductionOutputSerializer

        outputs = obj.outputs.select_related('component', 'packet__location', 'author')
        return ProductionOutputSerializer(outputs, many=True).data
    
    def get_components_count(self, obj):
        return obj.components.count()

    def get_source_file_url(self, obj):
        if obj.source_file:
            return obj.source_file.url
        return None

    def get_ibom_file_url(self, obj):
        if obj.ibom_file:
            return obj.ibom_file.url
        return None


class TemplateListSerializer(serializers.ModelSerializer):
    """Jednoduchý serializer pro seznam šablon"""
    production_name = serializers.CharField(source='production.name', read_only=True)
    reserved = serializers.BooleanField(source='holds_stock', read_only=True)
    components_count = serializers.SerializerMethodField()
    source_file_url = serializers.SerializerMethodField()
    ibom_file_url = serializers.SerializerMethodField()
    
    class Meta:
        model = Template
        fields = [
            'id', 'production', 'production_name', 'name', 
            'version',
            'series_kind', 'source_template',
            'status', 'qty_planned', 'planned_date',
            'source_url', 'source_hash', 'source_file_url', 'source_imported_at',
            'ibom_url', 'ibom_file_url', 'ibom_updated_at',
            'locked_at', 'stock_warehouse', 'reserved', 'reserved_at',
            'components_count', 'created_at'
        ]
        read_only_fields = ['stock_warehouse', 'reserved_at']
    
    def get_components_count(self, obj):
        return obj.components.count()

    def get_source_file_url(self, obj):
        if obj.source_file:
            return obj.source_file.url
        return None

    def get_ibom_file_url(self, obj):
        if obj.ibom_file:
            return obj.ibom_file.url
        return None


class RealizationComponentSerializer(serializers.ModelSerializer):
    """Serializer pro RealizationComponent"""
    component_detail = ComponentSerializer(source='component', read_only=True)
    component_name = serializers.CharField(source='component.name', read_only=True)
    template_component_id = serializers.UUIDField(source='template_component.id', read_only=True)
    
    class Meta:
        model = RealizationComponent
        fields = [
            'id', 'realization', 'template_component', 'template_component_id',
            'component', 'component_detail', 'component_name',
            'position', 'notes', 'attributes', 'is_modified', 'created_at'
        ]


class RealizationSerializer(serializers.ModelSerializer):
    """Serializer pro Realization"""
    components = RealizationComponentSerializer(many=True, read_only=True)
    production_name = serializers.CharField(source='production.name', read_only=True)
    template_name = serializers.CharField(source='template.name', read_only=True)
    components_count = serializers.SerializerMethodField()
    
    class Meta:
        model = Realization
        fields = [
            'id', 'production', 'production_name', 'template', 'template_name',
            'name', 'description', 'status', 'started_at', 'completed_at',
            'components', 'components_count', 'created_at'
        ]
    
    def get_components_count(self, obj):
        return obj.components.count()


class RealizationListSerializer(serializers.ModelSerializer):
    """Jednoduchý serializer pro seznam realizací"""
    production_name = serializers.CharField(source='production.name', read_only=True)
    template_name = serializers.CharField(source='template.name', read_only=True)
    components_count = serializers.SerializerMethodField()
    
    class Meta:
        model = Realization
        fields = [
            'id', 'production', 'production_name', 'template', 'template_name',
            'name', 'status', 'started_at', 'completed_at',
            'components_count', 'created_at'
        ]
    
    def get_components_count(self, obj):
        return obj.components.count()


class ProductionSerializer(serializers.ModelSerializer):
    """Serializer pro Production s detaily"""
    templates = TemplateListSerializer(many=True, read_only=True)
    realizations = RealizationListSerializer(many=True, read_only=True)
    folder_name = serializers.CharField(source='folder.name', read_only=True, default=None)
    component_reference_detail = ComponentSerializer(source='component_reference', read_only=True)
    templates_count = serializers.SerializerMethodField()
    realizations_count = serializers.SerializerMethodField()
    component_reference_name = serializers.CharField(source='component_reference.name', read_only=True, default=None)
    
    class Meta:
        model = Production
        fields = [
            'id', 'kind', 'name', 'description', 'folder', 'folder_name',
            'link', 'component_reference', 'component_reference_detail', 'component_reference_name', 'labour_cost',
            'templates', 'templates_count', 'realizations', 'realizations_count',
            'created_at'
        ]
    
    def get_templates_count(self, obj):
        return obj.templates.count()
    
    def get_realizations_count(self, obj):
        return obj.realizations.count()

    def validate(self, attrs):
        attrs = super().validate(attrs)
        kind = attrs.get('kind', getattr(self.instance, 'kind', Production.KIND_PCB))
        folder = attrs.get('folder', getattr(self.instance, 'folder', None))
        if kind == Production.KIND_PCB and folder is None:
            raise serializers.ValidationError({'folder': 'A PCB assembly product needs a folder.'})
        if self.instance and 'kind' in attrs and attrs['kind'] != self.instance.kind:
            if attrs['kind'] == Production.KIND_ASSEMBLY and self.instance.templates.exists():
                raise serializers.ValidationError({'kind': 'This product has BOM series, so it stays a PCB assembly product.'})
            if attrs['kind'] == Production.KIND_PCB and self.instance.assembly_guides.exists():
                raise serializers.ValidationError({'kind': 'This product has assembly guides, so it stays an assembly guide product.'})
        return attrs


class ProductionListSerializer(serializers.ModelSerializer):
    """Jednoduchý serializer pro seznam productions"""
    folder_name = serializers.CharField(source='folder.name', read_only=True, default=None)
    folder_path = serializers.CharField(source='folder.full_path', read_only=True, default=None)
    templates_count = serializers.SerializerMethodField()
    realizations_count = serializers.SerializerMethodField()
    
    class Meta:
        model = Production
        fields = [
            'id', 'kind', 'name', 'description', 'folder', 'folder_name', 'folder_path',
            'link', 'component_reference', 'templates_count', 'realizations_count',
            'created_at'
        ]
    
    def get_templates_count(self, obj):
        return obj.templates.count()
    
    def get_realizations_count(self, obj):
        return obj.realizations.count()


class TemplateComponentScanSerializer(serializers.ModelSerializer):
    resolved_component_detail = ComponentSerializer(source='resolved_component', read_only=True)

    class Meta:
        model = TemplateComponentScan
        fields = [
            'id',
            'template',
            'template_component',
            'mode',
            'barcode',
            'resolved_component',
            'resolved_component_detail',
            'resolved_packet_id',
            'qty',
            'created_at',
        ]
