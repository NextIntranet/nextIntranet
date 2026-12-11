"""General (non-PCB) assembly: Markdown assembly guides, tracked builds and their output.

An `AssemblyGuide` is a Markdown document attached to a product (`Production`). Every
level-2 heading (`## …`) starts a step; a step names the warehouse items it uses with
`{{part:<component id> qty=<n>}}` tokens. Starting an `AssemblyRun` snapshots the guide
into `AssemblyRunStep` / `AssemblyRunPart` rows, so later edits to the guide never change
a build that is already under way.

`ProductionOutput` is the finished product booked into the warehouse. It is shared by the
assembly runs and by the PCB series (`Template`), so both kinds of production end the same
way: a packet of the product item with an `add` stock operation.
"""
import os
import uuid
from datetime import date

from django.conf import settings
from django.db import models
from django.utils.translation import gettext_lazy as _

from nextintranet_backend.models import NIModel

__all__ = ['AssemblyGuide', 'AssemblyGuideFile', 'AssemblyRun', 'AssemblyRunStep', 'AssemblyRunPart', 'ProductionOutput']


class AssemblyGuide(NIModel):
    STATUS_CHOICES = [
        ('draft', _('Draft')),
        ('active', _('Active')),
        ('archived', _('Archived')),
    ]

    production = models.ForeignKey(
        'Production',
        on_delete=models.CASCADE,
        related_name='assembly_guides',
        verbose_name=_('Production'),
    )
    name = models.CharField(max_length=255, verbose_name=_('Name'))
    version = models.CharField(max_length=50, blank=True, default='', verbose_name=_('Version'))
    description = models.TextField(blank=True, default='', verbose_name=_('Description'))
    content = models.TextField(
        blank=True,
        default='',
        verbose_name=_('Content'),
        help_text=_('Markdown. Each "## " heading is one step; parts are referenced as {{part:<id> qty=<n>}}.'),
    )
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='draft', verbose_name=_('Status'))
    output_component = models.ForeignKey(
        'nextintranet_warehouse.Component',
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='assembly_guides',
        verbose_name=_('Output item'),
        help_text=_('Warehouse item a build produces. Defaults to the product\'s warehouse item.'),
    )

    class Meta:
        verbose_name = _('Assembly guide')
        verbose_name_plural = _('Assembly guides')
        ordering = ['production', 'name']

    def __str__(self):
        return f"{self.production.name} - {self.name}"



def guide_file_upload_path(instance, filename: str) -> str:
    ext = os.path.splitext(filename or "")[1].lower() or ".bin"
    return f"uploads/manufacturing/guide/{date.today():%Y/%m}/{uuid.uuid4()}{ext}"


#: Extensions shown as an interactive 3D preview instead of an image.
MODEL_EXTENSIONS = frozenset({'.stl', '.3mf', '.obj', '.glb', '.gltf'})


class AssemblyGuideFile(NIModel):
    """A photo, drawing or 3D model used by a guide.

    The guide's Markdown refers to it by name: `![Caption](file:bracket.stl)`. Images render
    inline, 3D models (STL, 3MF, OBJ, GLB) as a rotatable preview.
    """

    guide = models.ForeignKey(AssemblyGuide, on_delete=models.CASCADE, related_name='files', verbose_name=_('Guide'))
    name = models.CharField(max_length=255, verbose_name=_('Name'), help_text=_('Name used in the Markdown, unique within the guide.'))
    file = models.FileField(upload_to=guide_file_upload_path, max_length=500, verbose_name=_('File'))
    content_type = models.CharField(max_length=120, blank=True, default='', verbose_name=_('Content type'))
    size = models.PositiveBigIntegerField(default=0, verbose_name=_('Size'))
    uploaded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='assembly_guide_files',
        verbose_name=_('Uploaded by'),
    )

    class Meta:
        verbose_name = _('Assembly guide file')
        verbose_name_plural = _('Assembly guide files')
        ordering = ['guide', 'name']
        constraints = [
            models.UniqueConstraint(fields=['guide', 'name'], name='assembly_guide_file_unique_name'),
        ]

    def __str__(self):
        return self.name

    @property
    def kind(self) -> str:
        ext = os.path.splitext(self.name)[1].lower()
        if ext in MODEL_EXTENSIONS:
            return 'model'
        if (self.content_type or '').startswith('image/') or ext in {'.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'}:
            return 'image'
        return 'file'


class AssemblyRun(NIModel):
    STATUS_CHOICES = [
        ('draft', _('Draft')),
        ('in_progress', _('In progress')),
        ('finished', _('Finished')),
        ('cancelled', _('Cancelled')),
    ]

    guide = models.ForeignKey(
        AssemblyGuide,
        # A guide with builds cannot be deleted on its own, but deleting the whole product
        # (which cascades to both) still works.
        on_delete=models.RESTRICT,
        related_name='runs',
        verbose_name=_('Assembly guide'),
    )
    production = models.ForeignKey(
        'Production',
        on_delete=models.CASCADE,
        related_name='assembly_runs',
        verbose_name=_('Production'),
    )
    name = models.CharField(max_length=255, verbose_name=_('Name'))
    qty = models.PositiveIntegerField(default=1, verbose_name=_('Quantity'), help_text=_('Units built in this run.'))
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='draft', verbose_name=_('Status'))
    planned_date = models.DateField(blank=True, null=True, verbose_name=_('Planned date'))
    guide_version = models.CharField(max_length=50, blank=True, default='', verbose_name=_('Guide version'))
    content_snapshot = models.TextField(blank=True, default='', verbose_name=_('Guide snapshot'))
    output_component = models.ForeignKey(
        'nextintranet_warehouse.Component',
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='assembly_runs',
        verbose_name=_('Output item'),
    )
    output_location = models.ForeignKey(
        'nextintranet_warehouse.Warehouse',
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='assembly_runs',
        verbose_name=_('Output location'),
    )
    started_at = models.DateTimeField(blank=True, null=True, verbose_name=_('Started at'))
    finished_at = models.DateTimeField(blank=True, null=True, verbose_name=_('Finished at'))
    finished_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='finished_assembly_runs',
        verbose_name=_('Finished by'),
    )
    stock_warehouse = models.ForeignKey(
        'nextintranet_warehouse.Warehouse',
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='reserving_assembly_runs',
        verbose_name=_('Stock warehouse'),
        help_text=_('Warehouse the run draws its parts from.'),
    )
    reserved_at = models.DateTimeField(blank=True, null=True, verbose_name=_('Reserved at'))
    reserved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='reserved_assembly_runs',
        verbose_name=_('Reserved by'),
    )

    class Meta:
        verbose_name = _('Assembly run')
        verbose_name_plural = _('Assembly runs')
        ordering = ['-created_at']

    def __str__(self):
        return f"{self.production.name} - {self.name}"

    @property
    def is_closed(self) -> bool:
        return self.status in ('finished', 'cancelled')


class AssemblyRunStep(NIModel):
    STATUS_CHOICES = [
        ('pending', _('Pending')),
        ('done', _('Done')),
        ('skipped', _('Skipped')),
    ]

    run = models.ForeignKey(AssemblyRun, on_delete=models.CASCADE, related_name='steps', verbose_name=_('Run'))
    position = models.PositiveIntegerField(default=0, verbose_name=_('Position'))
    title = models.CharField(max_length=500, verbose_name=_('Title'))
    body = models.TextField(blank=True, default='', verbose_name=_('Body'))
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='pending', verbose_name=_('Status'))
    completed_at = models.DateTimeField(blank=True, null=True, verbose_name=_('Completed at'))
    completed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='completed_assembly_steps',
        verbose_name=_('Completed by'),
    )

    class Meta:
        verbose_name = _('Assembly run step')
        verbose_name_plural = _('Assembly run steps')
        ordering = ['run', 'position']

    def __str__(self):
        return f"{self.run.name} #{self.position} {self.title}"


class AssemblyRunPart(NIModel):
    step = models.ForeignKey(AssemblyRunStep, on_delete=models.CASCADE, related_name='parts', verbose_name=_('Step'))
    run = models.ForeignKey(AssemblyRun, on_delete=models.CASCADE, related_name='parts', verbose_name=_('Run'))
    position = models.PositiveIntegerField(default=0, verbose_name=_('Position'))
    ref = models.CharField(max_length=255, verbose_name=_('Reference'), help_text=_('Reference as written in the guide.'))
    component = models.ForeignKey(
        'nextintranet_warehouse.Component',
        on_delete=models.PROTECT,
        blank=True,
        null=True,
        related_name='assembly_run_parts',
        verbose_name=_('Component'),
    )
    qty_per_unit = models.DecimalField(max_digits=20, decimal_places=6, default=1, verbose_name=_('Qty per unit'))
    packet = models.ForeignKey(
        'nextintranet_warehouse.Packet',
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='assembly_run_parts',
        verbose_name=_('Packet'),
        help_text=_('Packet the part is taken from; empty means the oldest packet with stock.'),
    )
    stock_operation = models.ForeignKey(
        'nextintranet_warehouse.StockOperation',
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='assembly_run_parts',
        verbose_name=_('Stock operation'),
        help_text=_('Warehouse deduction booked when the step was completed.'),
    )

    class Meta:
        verbose_name = _('Assembly run part')
        verbose_name_plural = _('Assembly run parts')
        ordering = ['step', 'position']

    def __str__(self):
        return f"{self.ref} × {self.qty_per_unit}"

    @property
    def qty_required(self):
        return float(self.qty_per_unit * self.run.qty)

    @property
    def qty_consumed(self):
        return abs(self.stock_operation.quantity) if self.stock_operation_id else 0.0


class ProductionOutput(NIModel):
    """Finished products booked into the warehouse by a PCB series or an assembly run."""

    production = models.ForeignKey(
        'Production',
        on_delete=models.CASCADE,
        related_name='outputs',
        verbose_name=_('Production'),
    )
    template = models.ForeignKey(
        'Template',
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='outputs',
        verbose_name=_('PCB series'),
    )
    assembly_run = models.ForeignKey(
        AssemblyRun,
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='outputs',
        verbose_name=_('Assembly run'),
    )
    component = models.ForeignKey(
        'nextintranet_warehouse.Component',
        on_delete=models.PROTECT,
        related_name='production_outputs',
        verbose_name=_('Output item'),
    )
    packet = models.ForeignKey(
        'nextintranet_warehouse.Packet',
        on_delete=models.PROTECT,
        related_name='production_outputs',
        verbose_name=_('Packet'),
    )
    stock_operation = models.ForeignKey(
        'nextintranet_warehouse.StockOperation',
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='production_outputs',
        verbose_name=_('Stock operation'),
    )
    quantity = models.DecimalField(max_digits=20, decimal_places=6, verbose_name=_('Quantity'))
    unit_price = models.FloatField(blank=True, null=True, verbose_name=_('Unit price'), help_text=_('Material cost per unit.'))
    note = models.TextField(blank=True, default='', verbose_name=_('Note'))
    author = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='production_outputs',
        verbose_name=_('Author'),
    )
    reverted_at = models.DateTimeField(blank=True, null=True, verbose_name=_('Reverted at'))

    class Meta:
        verbose_name = _('Production output')
        verbose_name_plural = _('Production outputs')
        ordering = ['-created_at']

    def __str__(self):
        return f"{self.component} × {self.quantity}"
