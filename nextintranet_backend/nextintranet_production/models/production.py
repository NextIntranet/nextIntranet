from django.db import models
from django.utils.translation import gettext_lazy as _
from django.urls import reverse
from django.conf import settings
import os
import uuid
from datetime import date

from nextintranet_backend.models import NIModel
from nextintranet_warehouse.models.component import Component


def _manufacturing_upload_path(prefix: str, filename: str) -> str:
    ext = os.path.splitext(filename or "")[1].lower() or ".bin"
    today = date.today()
    return f"uploads/manufacturing/{prefix}/{today:%Y/%m}/{uuid.uuid4()}{ext}"


def bom_source_upload_path(instance, filename: str) -> str:
    return _manufacturing_upload_path("source", filename)


def bom_ibom_upload_path(instance, filename: str) -> str:
    return _manufacturing_upload_path("ibom", filename)


# BOM statuses that close the template for any edit/scan/finalize operation.
CLOSED_TEMPLATE_STATUSES = frozenset(('locked', 'finished'))


class Production(NIModel):
    """
    Výrobní projekt (produkt/typ výroby).
    Každá production obsahuje několik šablon a realizací.

    `kind` keeps PCB assembly (BOM series) and products built from assembly guides apart:
    a board is booked into the warehouse and used as a part of an assembled product.
    """

    KIND_PCB = 'pcb'
    KIND_ASSEMBLY = 'assembly'
    KIND_CHOICES = [
        (KIND_PCB, _('PCB assembly')),
        (KIND_ASSEMBLY, _('Assembly guide')),
    ]

    kind = models.CharField(
        max_length=16,
        choices=KIND_CHOICES,
        default=KIND_PCB,
        db_index=True,
        verbose_name=_('Kind'),
        help_text=_('PCB assembly products have BOM series; assembly guide products have Markdown guides.'),
    )
    name = models.CharField(
        max_length=255,
        verbose_name=_('Name'),
        help_text=_('Název výrobního projektu')
    )
    
    description = models.TextField(
        blank=True,
        null=True,
        verbose_name=_('Description'),
        help_text=_('Popis výrobního projektu')
    )
    
    folder = models.ForeignKey(
        'ProductionFolder',
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='productions',
        verbose_name=_('Folder'),
        help_text=_('Složka, ve které je production uložena')
    )
    
    link = models.URLField(
        max_length=2048,
        blank=True,
        null=True,
        verbose_name=_('Link'),
        help_text=_('HTTP odkaz související s výrobním projektem (např. dokumentace, specifikace)')
    )
    
    component_reference = models.ForeignKey(
        Component,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='productions',
        verbose_name=_('Component Reference'),
        help_text=_('Odkaz na skladovou položku (pokud production odpovídá konkrétní součástce)')
    )

    labour_cost = models.FloatField(
        blank=True,
        null=True,
        verbose_name=_('Labour cost per unit'),
        help_text=_('Added to the material cost of every finished unit booked into the warehouse.'),
    )

    class Meta:
        verbose_name = _('Production')
        verbose_name_plural = _('Productions')
        ordering = ['name']

    def __str__(self):
        return self.name
    
    def get_absolute_url(self):
        return reverse('production-detail', args=[str(self.id)])


class Template(NIModel):
    """
    Šablona (předloha) pro výrobu.
    Obsahuje správné složení - správný seznam součástek.
    Každá šablona patří k jedné production.
    """
    production = models.ForeignKey(
        Production,
        on_delete=models.CASCADE,
        related_name='templates',
        verbose_name=_('Production'),
        help_text=_('Výrobní projekt, ke kterému šablona patří')
    )
    
    name = models.CharField(
        max_length=255,
        verbose_name=_('Name'),
        help_text=_('Název šablony')
    )
    
    description = models.TextField(
        blank=True,
        null=True,
        verbose_name=_('Description'),
        help_text=_('Popis šablony')
    )
    
    version = models.CharField(
        max_length=50,
        blank=True,
        null=True,
        verbose_name=_('Version'),
        help_text=_('Verze šablony (např. v1.0, v2.1)')
    )

    SERIES_KIND_CHOICES = [
        ('template', _('Template')),
        ('working', _('Working')),
    ]

    series_kind = models.CharField(
        max_length=20,
        choices=SERIES_KIND_CHOICES,
        default='working',
        verbose_name=_('Series kind'),
        help_text=_('Template series holds imported netlist reference; working series is used for production.'),
    )
    source_template = models.ForeignKey(
        'self',
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='working_copies',
        verbose_name=_('Source template'),
        help_text=_('Template series this working copy was created from.'),
    )

    STATUS_CHOICES = [
        ('draft', _('Draft')),
        ('in_progress', _('In progress')),
        ('locked', _('Locked')),
        ('finished', _('Finished')),
    ]

    status = models.CharField(
        max_length=20,
        choices=STATUS_CHOICES,
        default='draft',
        verbose_name=_('Status'),
        help_text=_('Lifecycle status of this BOM.'),
    )
    qty_planned = models.PositiveIntegerField(
        default=1,
        verbose_name=_('Planned quantity'),
        help_text=_('How many boards are planned for this BOM.'),
    )
    planned_date = models.DateField(
        blank=True,
        null=True,
        verbose_name=_('Planned date'),
    )
    source_url = models.URLField(
        max_length=2048,
        blank=True,
        null=True,
        verbose_name=_('Source URL'),
        help_text=_('Optional URL used for BOM re-import.'),
    )
    source_hash = models.CharField(
        max_length=64,
        blank=True,
        null=True,
        verbose_name=_('Source hash'),
    )
    source_file = models.FileField(
        upload_to=bom_source_upload_path,
        blank=True,
        null=True,
        verbose_name=_('Source file'),
    )
    source_imported_at = models.DateTimeField(
        blank=True,
        null=True,
        verbose_name=_('Source imported at'),
    )
    ibom_url = models.URLField(
        max_length=2048,
        blank=True,
        null=True,
        verbose_name=_('iBOM URL'),
    )
    ibom_file = models.FileField(
        upload_to=bom_ibom_upload_path,
        blank=True,
        null=True,
        verbose_name=_('iBOM file'),
    )
    ibom_updated_at = models.DateTimeField(
        blank=True,
        null=True,
        verbose_name=_('iBOM updated at'),
    )
    production_checkpoint = models.JSONField(
        default=dict,
        blank=True,
        verbose_name=_('Production checkpoint'),
        help_text=_('Aggregated scanner checkpoint JSON used to restore UI state.'),
    )
    locked_at = models.DateTimeField(
        blank=True,
        null=True,
        verbose_name=_('Locked at'),
    )
    locked_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='locked_boms',
        verbose_name=_('Locked by'),
    )
    stock_warehouse = models.ForeignKey(
        'nextintranet_warehouse.Warehouse',
        on_delete=models.PROTECT,
        blank=True,
        null=True,
        related_name='production_boms',
        limit_choices_to={'is_warehouse': True},
        verbose_name=_('Stock warehouse'),
        help_text=_('Warehouse the BOM draws its parts from; its reservation holds stock there.'),
    )
    reserved_at = models.DateTimeField(
        blank=True,
        null=True,
        verbose_name=_('Reserved at'),
        help_text=_('Set while the BOM holds stock. The held quantity is computed from the BOM lines.'),
    )
    reserved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='reserved_boms',
        verbose_name=_('Reserved by'),
    )

    class Meta:
        verbose_name = _('Template')
        verbose_name_plural = _('Templates')
        ordering = ['production', 'name']

    @property
    def holds_stock(self) -> bool:
        """Reserved and not finished: its remaining line demand blocks stock."""
        return self.reserved_at is not None and self.status != 'finished'

    def __str__(self):
        return f"{self.production.name} - {self.name}"
    
    def get_absolute_url(self):
        return reverse('template-detail', args=[str(self.id)])


class TemplateComponent(NIModel):
    """
    Součástka v šabloně.
    Každá instance reprezentuje jednu konkrétní součástku (ne množství).
    """
    template = models.ForeignKey(
        Template,
        on_delete=models.CASCADE,
        related_name='components',
        verbose_name=_('Template'),
        help_text=_('Šablona, ke které součástka patří')
    )
    
    component = models.ForeignKey(
        Component,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name='template_usages',
        verbose_name=_('Component'),
        help_text=_('Součástka ze skladu (pokud byla nalezena)')
    )
    
    position = models.PositiveIntegerField(
        default=0,
        verbose_name=_('Position'),
        help_text=_('Pozice v seznamu (pro řazení)')
    )
    
    notes = models.TextField(
        blank=True,
        null=True,
        verbose_name=_('Notes'),
        help_text=_('Poznámky k součástce v šabloně')
    )
    
    attributes = models.JSONField(
        blank=True,
        null=True,
        default=dict,
        verbose_name=_('Attributes'),
        help_text=_('Další atributy součástky (JSON)')
    )
    source_type = models.CharField(
        max_length=20,
        choices=[('imported', _('Imported')), ('manual', _('Manual'))],
        default='imported',
        verbose_name=_('Source type'),
    )
    ref_group = models.TextField(
        blank=True,
        null=True,
        verbose_name=_('Ref group'),
        help_text=_('Comma-separated designators from source netlist.'),
    )
    refs = models.JSONField(
        blank=True,
        default=list,
        verbose_name=_('Refs'),
        help_text=_('List of designators in this BOM row.'),
    )
    qty_per_board = models.PositiveIntegerField(
        default=1,
        verbose_name=_('Qty per board'),
    )
    qty_override_total = models.DecimalField(
        max_digits=20,
        decimal_places=6,
        blank=True,
        null=True,
        verbose_name=_('Qty override total'),
    )
    value = models.CharField(
        max_length=255,
        blank=True,
        null=True,
        verbose_name=_('Value'),
    )
    footprint = models.CharField(
        max_length=255,
        blank=True,
        null=True,
        verbose_name=_('Footprint'),
    )
    datasheet = models.TextField(
        blank=True,
        null=True,
        verbose_name=_('Datasheet'),
    )
    bom_description = models.TextField(
        blank=True,
        null=True,
        verbose_name=_('BOM description'),
    )
    dnp = models.BooleanField(
        default=False,
        verbose_name=_('Do not populate'),
    )
    exclude_from_bom = models.BooleanField(
        default=False,
        verbose_name=_('Exclude from BOM'),
        help_text=_('Component is populated on the board but omitted from the BOM printout.'),
    )
    needs_review = models.BooleanField(
        default=False,
        verbose_name=_('Needs review'),
    )
    import_snapshot = models.JSONField(
        blank=True,
        null=True,
        default=dict,
        verbose_name=_('Import snapshot'),
    )
    sourced_total = models.DecimalField(
        max_digits=20,
        decimal_places=6,
        default=0,
        verbose_name=_('Sourced total'),
    )
    placed_total = models.DecimalField(
        max_digits=20,
        decimal_places=6,
        default=0,
        verbose_name=_('Placed total'),
    )

    SIDE_CHOICES = [
        ('both', _('Both sides')),
        ('top', _('Top (front)')),
        ('bottom', _('Bottom (back)')),
    ]
    side = models.CharField(
        max_length=10,
        choices=SIDE_CHOICES,
        default='both',
        verbose_name=_('PCB side'),
        help_text=_('Which side of the board this component is populated on.'),
    )

    class Meta:
        verbose_name = _('Template Component')
        verbose_name_plural = _('Template Components')
        ordering = ['template', 'position']

    def __str__(self):
        component_name = self.component.name if self.component else 'Unknown'
        return f"{self.template.name} - {component_name}"

    def sync_ref_cache(self, *, save: bool = True):
        """Recompute the denormalized refs cache from the TemplateComponentRef children.

        refs/ref_group/qty_per_board mirror the ref_items so existing readers
        (availability, finalize, iBOM, print) keep working unchanged.
        """
        refs = list(
            self.ref_items.order_by('position', 'ref').values_list('ref', flat=True)
        )
        self.refs = refs
        self.ref_group = ",".join(refs) if refs else None
        self.qty_per_board = len(refs) if refs else 1
        if save:
            self.save(update_fields=['refs', 'ref_group', 'qty_per_board'])


class TemplateComponentRef(NIModel):
    """One physical designator (reference) of a BOM line.

    The BOM line (TemplateComponent) stays the unit of progress/scans; these
    children carry per-reference identity and netlist metadata (KiCad tstamp)
    used for split/merge and future netlist reconciliation.
    """
    line = models.ForeignKey(
        'TemplateComponent',
        on_delete=models.CASCADE,
        related_name='ref_items',
        verbose_name=_('BOM line'),
    )
    template = models.ForeignKey(
        'Template',
        on_delete=models.CASCADE,
        related_name='ref_items',
        verbose_name=_('Template'),
        help_text=_('Denormalized for fast per-template ref lookups.'),
    )
    ref = models.CharField(
        max_length=255,
        verbose_name=_('Reference'),
        help_text=_('Designator, e.g. R1.'),
    )
    tstamp = models.CharField(
        max_length=255,
        blank=True,
        null=True,
        verbose_name=_('Netlist tstamp'),
        help_text=_('KiCad instance UUID/tstamp, stable across netlist updates.'),
    )
    metadata = models.JSONField(
        default=dict,
        blank=True,
        verbose_name=_('Metadata'),
        help_text=_('Per-reference netlist snapshot (fields, properties, raw).'),
    )
    position = models.PositiveIntegerField(
        default=0,
        verbose_name=_('Position'),
    )

    class Meta:
        verbose_name = _('Template Component Reference')
        verbose_name_plural = _('Template Component References')
        ordering = ['position', 'ref']
        indexes = [
            models.Index(fields=['template', 'ref']),
            models.Index(fields=['line']),
        ]

    def __str__(self):
        return f"{self.ref} ({self.line_id})"


class Realization(NIModel):
    """
    Realizace výroby.
    Vychází z konkrétní šablony, ale může být upravena.
    Při vytvoření se zkopíruje ze šablony a pak lze editovat.
    """
    
    STATUS_CHOICES = [
        ('draft', _('Draft')),
        ('in_progress', _('In Progress')),
        ('completed', _('Completed')),
        ('cancelled', _('Cancelled')),
    ]
    
    production = models.ForeignKey(
        Production,
        on_delete=models.CASCADE,
        related_name='realizations',
        verbose_name=_('Production'),
        help_text=_('Výrobní projekt, ke kterému realizace patří')
    )
    
    template = models.ForeignKey(
        Template,
        on_delete=models.PROTECT,
        related_name='realizations',
        verbose_name=_('Template'),
        help_text=_('Šablona, ze které realizace vychází')
    )
    
    name = models.CharField(
        max_length=255,
        verbose_name=_('Name'),
        help_text=_('Název realizace')
    )
    
    description = models.TextField(
        blank=True,
        null=True,
        verbose_name=_('Description'),
        help_text=_('Popis realizace')
    )
    
    status = models.CharField(
        max_length=20,
        choices=STATUS_CHOICES,
        default='draft',
        verbose_name=_('Status'),
        help_text=_('Stav realizace')
    )
    
    started_at = models.DateTimeField(
        blank=True,
        null=True,
        verbose_name=_('Started at'),
        help_text=_('Čas zahájení výroby')
    )
    
    completed_at = models.DateTimeField(
        blank=True,
        null=True,
        verbose_name=_('Completed at'),
        help_text=_('Čas dokončení výroby')
    )

    class Meta:
        verbose_name = _('Realization')
        verbose_name_plural = _('Realizations')
        ordering = ['-created_at']

    def __str__(self):
        return f"{self.production.name} - {self.name}"
    
    def get_absolute_url(self):
        return reverse('realization-detail', args=[str(self.id)])


class RealizationComponent(NIModel):
    """
    Součástka v realizaci.
    Každá instance reprezentuje jednu konkrétní součástku.
    Zkopírována ze šablony, ale může být upravena.
    """
    realization = models.ForeignKey(
        Realization,
        on_delete=models.CASCADE,
        related_name='components',
        verbose_name=_('Realization'),
        help_text=_('Realizace, ke které součástka patří')
    )
    
    template_component = models.ForeignKey(
        TemplateComponent,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='realization_components',
        verbose_name=_('Template Component'),
        help_text=_('Původní součástka ze šablony (pokud existuje)')
    )
    
    component = models.ForeignKey(
        Component,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name='realization_usages',
        verbose_name=_('Component'),
        help_text=_('Součástka ze skladu (pokud byla nalezena)')
    )
    
    position = models.PositiveIntegerField(
        default=0,
        verbose_name=_('Position'),
        help_text=_('Pozice v seznamu (pro řazení)')
    )
    
    notes = models.TextField(
        blank=True,
        null=True,
        verbose_name=_('Notes'),
        help_text=_('Poznámky k součástce v realizaci')
    )
    
    attributes = models.JSONField(
        blank=True,
        null=True,
        default=dict,
        verbose_name=_('Attributes'),
        help_text=_('Další atributy součástky (JSON)')
    )
    
    is_modified = models.BooleanField(
        default=False,
        verbose_name=_('Is modified'),
        help_text=_('Označuje, zda byla součástka upravena oproti šabloně')
    )

    class Meta:
        verbose_name = _('Realization Component')
        verbose_name_plural =_('Realization Components')
        ordering = ['realization', 'position']

    def __str__(self):
        component_name = self.component.name if self.component else 'Unknown'
        return f"{self.realization.name} - {component_name}"


class TemplateComponentScan(NIModel):
    MODE_CHOICES = [
        ('sourced', _('Sourced')),
        ('placed', _('Placed')),
    ]

    template = models.ForeignKey(
        Template,
        on_delete=models.CASCADE,
        related_name='scans',
        verbose_name=_('Template'),
    )
    template_component = models.ForeignKey(
        TemplateComponent,
        on_delete=models.CASCADE,
        related_name='scans',
        verbose_name=_('Template component'),
    )
    mode = models.CharField(
        max_length=20,
        choices=MODE_CHOICES,
        verbose_name=_('Mode'),
    )
    barcode = models.TextField(
        verbose_name=_('Barcode'),
    )
    resolved_component = models.ForeignKey(
        Component,
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='manufacturing_scans',
        verbose_name=_('Resolved component'),
    )
    resolved_packet_id = models.UUIDField(
        blank=True,
        null=True,
        verbose_name=_('Resolved packet id'),
    )
    qty = models.DecimalField(
        max_digits=20,
        decimal_places=6,
        default=1,
        verbose_name=_('Quantity'),
    )
    stock_operation = models.ForeignKey(
        'nextintranet_warehouse.StockOperation',
        on_delete=models.SET_NULL,
        blank=True,
        null=True,
        related_name='production_placed_scans',
        verbose_name=_('Stock operation'),
        help_text=_('Warehouse deduction booked when this component was placed.'),
    )

    class Meta:
        verbose_name = _('Template component scan')
        verbose_name_plural = _('Template component scans')
        ordering = ['-created_at']
