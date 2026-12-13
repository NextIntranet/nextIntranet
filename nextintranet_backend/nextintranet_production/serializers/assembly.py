from rest_framework import serializers

from nextintranet_production.models import (
    AssemblyGuide,
    AssemblyGuideFile,
    AssemblyRun,
    AssemblyRunPart,
    AssemblyRunStep,
    ProductionOutput,
)
from nextintranet_production.services.assembly import parse_guide
from nextintranet_production.services.reservations import run_material


def _user_name(user):
    if user is None:
        return None
    return user.get_full_name() or user.username


class ProductionOutputSerializer(serializers.ModelSerializer):
    component_name = serializers.CharField(source='component.name', read_only=True)
    packet_serial = serializers.CharField(source='packet.serial_code', read_only=True)
    location = serializers.UUIDField(source='packet.location_id', read_only=True)
    location_name = serializers.SerializerMethodField()
    author_name = serializers.SerializerMethodField()
    template_name = serializers.CharField(source='template.name', read_only=True, default=None)
    assembly_run_name = serializers.CharField(source='assembly_run.name', read_only=True, default=None)

    class Meta:
        model = ProductionOutput
        fields = [
            'id', 'production', 'template', 'template_name', 'assembly_run', 'assembly_run_name',
            'component', 'component_name', 'packet', 'packet_serial', 'location', 'location_name',
            'stock_operation', 'quantity', 'unit_price', 'note', 'author', 'author_name',
            'reverted_at', 'created_at',
        ]
        read_only_fields = fields

    def get_location_name(self, obj):
        location = obj.packet.location if obj.packet_id else None
        return location.full_path if location else None

    def get_author_name(self, obj):
        return _user_name(obj.author)


class AssemblyGuideFileSerializer(serializers.ModelSerializer):
    url = serializers.SerializerMethodField()
    kind = serializers.CharField(read_only=True)

    class Meta:
        model = AssemblyGuideFile
        fields = ['id', 'guide', 'name', 'url', 'kind', 'content_type', 'size', 'created_at']
        read_only_fields = fields

    def get_url(self, obj):
        return obj.file.url if obj.file else None


class AssemblyGuideListSerializer(serializers.ModelSerializer):
    runs_count = serializers.IntegerField(read_only=True, default=0)
    production_name = serializers.CharField(source='production.name', read_only=True)
    output_component_name = serializers.CharField(source='output_component.name', read_only=True, default=None)

    class Meta:
        model = AssemblyGuide
        fields = [
            'id', 'production', 'production_name', 'name', 'version', 'description', 'status',
            'output_component', 'output_component_name', 'runs_count', 'created_at',
        ]


class AssemblyGuideSerializer(serializers.ModelSerializer):
    production_name = serializers.CharField(source='production.name', read_only=True)
    output_component_name = serializers.CharField(source='output_component.name', read_only=True, default=None)
    product_component = serializers.UUIDField(source='production.component_reference_id', read_only=True)
    product_component_name = serializers.CharField(
        source='production.component_reference.name', read_only=True, default=None
    )
    files = AssemblyGuideFileSerializer(many=True, read_only=True)

    class Meta:
        model = AssemblyGuide
        fields = [
            'id', 'production', 'production_name', 'name', 'version', 'description', 'content', 'status',
            'output_component', 'output_component_name', 'product_component', 'product_component_name',
            'files', 'created_at',
        ]

    def validate_production(self, value):
        if value.kind != value.KIND_ASSEMBLY:
            raise serializers.ValidationError('Assembly guides belong to assembly guide products only.')
        return value


class AssemblyRunPartSerializer(serializers.ModelSerializer):
    component_name = serializers.CharField(source='component.name', read_only=True, default=None)
    unit_type = serializers.CharField(source='component.unit_type', read_only=True, default=None)
    packet_serial = serializers.CharField(source='packet.serial_code', read_only=True, default=None)
    qty_required = serializers.FloatField(read_only=True)
    qty_consumed = serializers.FloatField(read_only=True)

    class Meta:
        model = AssemblyRunPart
        fields = [
            'id', 'step', 'position', 'ref', 'component', 'component_name', 'unit_type', 'qty_per_unit',
            'qty_required', 'qty_consumed', 'packet', 'packet_serial', 'stock_operation',
        ]
        read_only_fields = fields



class AssemblyRunStepSerializer(serializers.ModelSerializer):
    parts = AssemblyRunPartSerializer(many=True, read_only=True)
    completed_by_name = serializers.SerializerMethodField()

    class Meta:
        model = AssemblyRunStep
        fields = [
            'id', 'run', 'position', 'title', 'body', 'status', 'completed_at', 'completed_by',
            'completed_by_name', 'parts',
        ]
        read_only_fields = fields

    def get_completed_by_name(self, obj):
        return _user_name(obj.completed_by)


class AssemblyRunListSerializer(serializers.ModelSerializer):
    guide_name = serializers.CharField(source='guide.name', read_only=True)
    production_name = serializers.CharField(source='production.name', read_only=True)
    steps_total = serializers.IntegerField(read_only=True, default=0)
    steps_completed = serializers.IntegerField(read_only=True, default=0)

    class Meta:
        model = AssemblyRun
        fields = [
            'id', 'guide', 'guide_name', 'production', 'production_name', 'name', 'qty', 'status', 'planned_date',
            'started_at', 'finished_at', 'steps_total', 'steps_completed', 'created_at',
        ]


class AssemblyRunSerializer(serializers.ModelSerializer):
    guide_name = serializers.CharField(source='guide.name', read_only=True)
    production_name = serializers.CharField(source='production.name', read_only=True)
    output_component_name = serializers.CharField(source='output_component.name', read_only=True, default=None)
    output_location_name = serializers.SerializerMethodField()
    finished_by_name = serializers.SerializerMethodField()
    intro = serializers.SerializerMethodField()
    files = serializers.SerializerMethodField()
    steps = AssemblyRunStepSerializer(many=True, read_only=True)
    outputs = ProductionOutputSerializer(many=True, read_only=True)
    materials = serializers.SerializerMethodField()

    class Meta:
        model = AssemblyRun
        fields = [
            'stock_warehouse', 'reserved_at', 'materials',
            'id', 'guide', 'guide_name', 'production', 'production_name', 'name', 'qty', 'status',
            'planned_date', 'guide_version', 'intro', 'output_component', 'output_component_name',
            'output_location', 'output_location_name', 'started_at', 'finished_at', 'finished_by',
            'finished_by_name', 'files', 'steps', 'outputs', 'created_at',
        ]
        read_only_fields = [
            'guide', 'production', 'status', 'guide_version', 'started_at', 'finished_at', 'finished_by',
            'stock_warehouse', 'reserved_at',
        ]

    def get_materials(self, obj):
        return run_material(obj)

    def get_output_location_name(self, obj):
        return obj.output_location.full_path if obj.output_location_id else None

    def get_finished_by_name(self, obj):
        return _user_name(obj.finished_by)

    def get_intro(self, obj):
        return parse_guide(obj.content_snapshot, resolve=False)[0]

    def get_files(self, obj):
        return AssemblyGuideFileSerializer(obj.guide.files.all(), many=True).data

    def validate_qty(self, value):
        if value < 1:
            raise serializers.ValidationError('Quantity must be at least 1.')
        instance = self.instance
        if instance is not None and value != instance.qty and instance.parts.filter(stock_operation__isnull=False).exclude(
            stock_operation__quantity=0
        ).exists():
            raise serializers.ValidationError('Parts were already taken from stock; reopen those steps first.')
        return value
