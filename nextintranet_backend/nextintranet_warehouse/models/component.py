from django.db import models, transaction
from django.core import validators
from django.utils.translation import gettext_lazy as _
from django.contrib.contenttypes.fields import GenericForeignKey
from django.contrib.contenttypes.models import ContentType
from mptt.models import MPTTModel, TreeForeignKey
from django.contrib.postgres.fields import JSONField
from django.db.models import UUIDField
from colorfield.fields import ColorField
import uuid
from decimal import Decimal

from nextintranet_backend.models import NIModel
from nextintranet_backend.models.plugin import PluginInstance
from nextintranet_backend.models.user import User
from django.urls import reverse
from django.utils import timezone

from ..services.parameter_values import coerce_decimal_for_storage

class Component(NIModel):
    class meta:
        verbose_name = _('Component')
        verbose_name_plural = _('Components')
        ordering = ['name']

    # Základní informace o součástce
    UNIT_TYPE_CHOICES = (
        ('int', _('Integer')),
        ('float', _('Float')),
    )
    name = models.CharField(max_length=255)

    # Detailní informace
    description = models.TextField(help_text=_('Markdown description'), blank=True, null=True)
    category = models.ForeignKey('Category', on_delete=models.SET_NULL, null=True, related_name='components', verbose_name=_('Category'))
    tags = models.ManyToManyField('Tag', blank=True, verbose_name=_('Tags'))
    unit_type = models.CharField(max_length=10, choices=UNIT_TYPE_CHOICES, default='int', help_text=_('Defines whether the component is tracked in integer or float quantities (e.g., pieces vs meters).'))
    selling_price = models.FloatField(blank=True, null=True, help_text=_('Selling price per unit for external sales.'))
    internal_price = models.FloatField(blank=True, null=True, help_text=_('Price per unit for internal use.'))
    primary_image = models.CharField(max_length=255, blank=True, null=True, help_text=_('URL of the primary image for the component.'))
    # A kit is made of other components (`KitPart`). Its stock is what was assembled in
    # advance plus what its free parts can still make; using it takes assembled kits first,
    # then the parts.
    is_kit = models.BooleanField(default=False, verbose_name=_('Kit'), help_text=_('Made of other components (its parts).'))
    # primary_image = models.ForeignKey('Document', on_delete=models.PROTECT, null=True, blank=True, related_name='primary_for', help_text=_('Primary image for the component.'))

    def __str__(self):
        return self.name

    def save(self, *args, **kwargs):
        old_internal_price = None
        if self.pk:
            old_internal_price = Component.objects.filter(pk=self.pk).values_list(
                'internal_price', flat=True
            ).first()
        super().save(*args, **kwargs)
        if old_internal_price != self.internal_price:
            # Packet.itemValue/totalValue are cached and only recomputed when a
            # StockOperation is saved on that packet — changing internal_price here
            # would otherwise leave packets that rely on the fallback price stale.
            for packet in self.packets.all():
                packet.calculate()

    def get_absolute_url(self):
        return reverse('component-detail', args=[str(self.id)])

    @property
    def suppliers_list(self):
        return Supplier.objects.filter(component_relations__component=self)

    @property
    def count(self):
        # Stocked quantity across all warehouses minus everything reserved for it; a kit
        # also counts what its parts can still make.
        from ..services.availability import component_totals

        totals = component_totals([self.pk])[self.pk]
        return Decimal(str(totals["on_hand"] + totals["buildable"] - totals["reserved"]))

    def count_warehouse(self, include_reservations=True):
        # Stocked quantity across all warehouses; include_reservations=False subtracts reservations.
        from ..services.availability import component_totals

        totals = component_totals([self.pk])[self.pk]
        if not include_reservations:
            return Decimal(str(totals["on_hand"] - totals["reserved"]))
        return Decimal(str(totals["on_hand"]))

    def min_purchase_price(self):
        return StockOperation.objects.filter(packet__component=self, operation_type='buy').aggregate(models.Min('unit_price'))['unit_price__min']

    def max_purchase_price(self):
        return StockOperation.objects.filter(packet__component=self, operation_type='buy').aggregate(models.Max('unit_price'))['unit_price__max']

    def average_purchase_price(self):
        return StockOperation.objects.filter(packet__component=self, operation_type='buy').aggregate(models.Avg('unit_price'))['unit_price__avg']

    def last_purchase_price(self):
        last_purchase = StockOperation.objects.filter(packet__component=self, operation_type='buy').order_by('-timestamp').first()
        return last_purchase.unit_price if last_purchase else None

    def track_price_history(self, price_type, new_price):
        if new_price is not None:
            PriceHistory.objects.create(component=self, price_type=price_type, price=new_price)

    def get_local_packets(self, warehouse):
        return self.packets.filter(warehouse__in=warehouse.get_descendants(include_self=True))


class PriceHistory(NIModel):
    PRICE_TYPE_CHOICES = (
        ('selling', _('Selling')),
        ('internal', _('Internal')),
    )
    component = models.ForeignKey(Component, on_delete=models.CASCADE, related_name='price_histories', verbose_name=_('Component'))
    price_type = models.CharField(max_length=10, choices=PRICE_TYPE_CHOICES, verbose_name=_('Price type'))
    price = models.FloatField(verbose_name=_('Price'))
    timestamp = models.DateTimeField(auto_now_add=True, verbose_name=_('Timestamp'))

    def __str__(self):
        return f"{self.component.name} - {self.price_type} - {self.price}"

class Identifier(NIModel):
    """External identifiers (EAN, SKU, supplier code, etc.) for objects (Component, Packet, etc.)."""
    SCHEME_CHOICES = (
        ('', _('Internal')),
        ('ean', 'EAN'),
        ('sku', _('SKU')),
        ('supplier', _('Supplier code')),
        ('legacy', _('Legacy barcode')),
        ('other', _('Other')),
    )
    scheme = models.CharField(
        max_length=50,
        blank=True,
        default='',
        choices=SCHEME_CHOICES,
        verbose_name=_('Scheme'),
        help_text=_('Type of identifier (EAN, SKU, etc.). Empty = internal.'),
    )
    identifier = models.CharField(max_length=255, verbose_name=_('Identifier'))
    content_type = models.ForeignKey(ContentType, on_delete=models.CASCADE)
    object_id = models.CharField(max_length=255)  # Supports both UUID and integer PKs
    content_object = GenericForeignKey('content_type', 'object_id')

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=['scheme', 'identifier'],
                name='identifier_unique_scheme_value',
            ),
        ]
        verbose_name = _('External identifier')
        verbose_name_plural = _('External identifiers')

    def __str__(self):
        if self.scheme:
            return f"{self.scheme}:{self.identifier}"
        return self.identifier


class ParameterType(NIModel):
    # Definice typu parametru
    name = models.CharField(max_length=100, unique=True, verbose_name=_('Parameter name'))
    special_meaning = models.BooleanField(default=False, verbose_name=_('Special meaning'))
    description = models.TextField(blank=True, null=True, verbose_name=_('Description'))
    unit = models.CharField(max_length=50, blank=True, null=True, verbose_name=_('Unit'))
    value_type = models.CharField(
        max_length=10,
        choices=(('text', _('Text')), ('number', _('Number')), ('bool', _('Boolean'))),
        default='text',
        verbose_name=_('Value type'),
    )
    format_with_si_prefix = models.BooleanField(default=False, verbose_name=_('Format with SI prefix'))
    validation_min = models.FloatField(blank=True, null=True, verbose_name=_('Validation min'))
    validation_max = models.FloatField(blank=True, null=True, verbose_name=_('Validation max'))
    validation_regex = models.CharField(max_length=255, blank=True, null=True, verbose_name=_('Validation regex'))
    validation_values = models.TextField(blank=True, null=True, verbose_name=_('Validation values'))

    def __str__(self):
        return self.name

    def save(self, *args, **kwargs):
        if self.value_type != 'number':
            self.format_with_si_prefix = False
        super().save(*args, **kwargs)


class ComponentParameter(NIModel):
    # Parametr komponenty
    component = models.ForeignKey(Component, on_delete=models.CASCADE, related_name='parameters', verbose_name=_('Component'))
    parameter_type = models.ForeignKey(ParameterType, on_delete=models.CASCADE, verbose_name=_('Parameter type'), blank=True, null=True)
    value = models.CharField(max_length=255, verbose_name=_('Value'), null=True, blank=True)
    value_number = models.DecimalField(
        max_digits=100,
        decimal_places=40,
        null=True,
        blank=True,
        verbose_name=_('Numeric value'),
    )
    is_inherited = models.BooleanField(default=False, verbose_name=_('Is inherited'))
    source_rule = models.ForeignKey(
        'nextintranet_warehouse.CategoryParameterRule',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        verbose_name=_('Source rule'),
    )

    def __str__(self):
        return f"{self.parameter_type.name}: {self.value}, {self.id}"

    def save(self, *args, **kwargs):
        if self.parameter_type and self.parameter_type.value_type == 'number':
            self.value_number = coerce_decimal_for_storage(self.value, strict=False)
        else:
            self.value_number = None

        update_fields = kwargs.get('update_fields')
        if update_fields is not None:
            update_fields = set(update_fields)
            update_fields.add('value_number')
            kwargs['update_fields'] = list(update_fields)

        super().save(*args, **kwargs)

    class Meta:
        indexes = [
            models.Index(fields=['parameter_type', 'value_number'], name='ni_wh_param_type_num_idx'),
        ]


class Document(NIModel):
    DOCUMENT_TYPE_CHOICES = (
        ('datasheet', _('Datasheet')),
        ('manual', _('Manual')),
        ('specification', _('Specification')),
        ('application_note', _('Application Note')),
        ('drawing', _('Drawing')),
        ('certificate', _('Certificate')),
        ('image', _('Image')),
        ('product_page', _('Product page')),
        ('other', _('Other')),
        ('undefined', _('Undefined')),
    )
    ACCESS_LEVEL_CHOICES = (
        ('public', _('Public')),
        ('signed', _('Signed (temporary)')),
    )
    component = models.ForeignKey(Component, on_delete=models.CASCADE, related_name='documents', verbose_name=_('Component'))
    name = models.CharField(max_length=255, verbose_name=_('Name'), blank=True, null=True)
    doc_type = models.CharField(max_length=50, choices=DOCUMENT_TYPE_CHOICES, verbose_name=_('Document type'), default='undefined')
    access_level = models.CharField(
        max_length=20,
        choices=ACCESS_LEVEL_CHOICES,
        default='public',
        verbose_name=_('Access level'),
    )
    is_primary = models.BooleanField(default=False, verbose_name=_('Primary image'))
    file = models.FileField(upload_to='documents/', blank=True, null=True, verbose_name=_('File'))
    url = models.URLField(blank=True, null=True, help_text=_('URL of the document if hosted externally.'))

    def __str__(self):
        return self.name

    def save(self, *args, **kwargs):
        if self.is_primary and self.doc_type != 'image':
            self.is_primary = False
        if self.is_primary and self.component_id:
            Document.objects.filter(
                component_id=self.component_id,
                is_primary=True,
            ).exclude(pk=self.pk).update(is_primary=False)
        super().save(*args, **kwargs)

    @property
    def get_url(self) -> str:
        return str(self.file.url if self.file else self.url)


class Supplier(NIModel):
    # Informace o dodavateli
    name = models.CharField(max_length=255, verbose_name=_('Name'))
    contact_info = models.TextField(blank=True, null=True, verbose_name=_('Contact information'))  # Kontakt na dodavatele
    website = models.URLField(blank=True, null=True, verbose_name=_('Website'))
    link_template = models.CharField(
        max_length=255,
        blank=True,
        null=True,
        help_text=_('Template for generating the product link in the supplier\'s e-shop. Use {symbol} as a placeholder for the component symbol.'),
        verbose_name=_('Link template')
    )  # Šablona pro generování odkazu na e-shop
    min_order_quantity = models.PositiveIntegerField(default=1, help_text=_('Minimum order quantity for the supplier, e.g., items sold in packs of 10.'), verbose_name=_('Minimum order quantity'))
    api_plugin_instance = models.OneToOneField(
        PluginInstance,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="supplier_api",
        verbose_name=_('API plugin instance'),
        help_text=_('Plugin instance used for supplier component API calls.'),
    )
    api_config = models.JSONField(blank=True, null=True, default=dict, verbose_name=_('API config'))
    api_mapping = models.JSONField(blank=True, null=True, default=dict, verbose_name=_('API mapping'))
    purchase_export_config = models.JSONField(
        blank=True,
        null=True,
        default=dict,
        verbose_name=_('Purchase export config'),
        help_text=_('Per-supplier configuration for purchase export mapping/CSV format.'),
    )
    api_last_sync_at = models.DateTimeField(blank=True, null=True, verbose_name=_('API last sync at'))

    def __str__(self):
        return self.name

    class Meta:
        ordering = ['name']


class SupplierRelation(NIModel):
    component = models.ForeignKey(Component, on_delete=models.CASCADE, related_name='suppliers', verbose_name=_('Item'))
    supplier = models.ForeignKey(Supplier, on_delete=models.CASCADE, related_name='component_relations', verbose_name=_('Supplier'), help_text=_('Supplier of the item.'), null=True, blank=True)
    symbol = models.CharField(max_length=100, verbose_name=_('Supplier symbol'), help_text=_('Supplier\'s symbol (order code) for the item.'), null=True, blank=True)
    description = models.TextField(blank=True, null=True, verbose_name=_('Description'), help_text=_('Description of the component in the supplier\'s e-shop.'))
    custom_url = models.URLField(blank=True, null=True, verbose_name=_('Custom URL'), help_text=_('Custom URL for the component in the supplier\'s e-shop. Use this field to override the link template in suppliers profile.'))

    api_data = models.JSONField(blank=True, null=True, verbose_name=_('api_data'))
    api_data_hash = models.CharField(max_length=64, blank=True, null=True, verbose_name=_('API data hash'))
    api_fetched_at = models.DateTimeField(blank=True, null=True, verbose_name=_('API fetched at'))
    api_applied_at = models.DateTimeField(blank=True, null=True, verbose_name=_('API applied at'))
    api_price = models.DecimalField(
        max_digits=14,
        decimal_places=4,
        blank=True,
        null=True,
        verbose_name=_('API price'),
        help_text=_('Price from supplier API (e.g. unit price at min quantity).'),
    )
    api_availability = models.CharField(
        max_length=255,
        blank=True,
        null=True,
        verbose_name=_('API availability'),
        help_text=_('Availability or stock info from supplier API (e.g. "In Stock", lead time).'),
    )

    @property
    def url(self):
        if self.custom_url or not self.supplier:
            return self.custom_url
        if self.supplier.link_template:
            if self.symbol:
                return self.supplier.link_template.replace("{symbol}", str(self.symbol))
        return None

    def __str__(self):
        return f"{self.supplier.name} - {self.component.name}"

    def get_edit_url(self):
        return reverse('supplier-relation-edit', kwargs={'uuid': self.id})
    def get_delete_url(self):
        return reverse('supplier-relation-delete', kwargs={'uuid': self.id})



class Tag(NIModel):
    # Tag pro kategorizaci součástek
    name = models.CharField(max_length=50, unique=True, verbose_name=_('Name'))

    def __str__(self):
        return self.name



class PacketState(models.TextChoices):
    """Physical lifecycle of a packet.

    Prefer extending this over adding new boolean flags to Packet.
    """

    EXPECTED = 'expected', _('Expected')
    STOCKED = 'stocked', _('Stocked')
    IN_TRANSIT = 'in_transit', _('In transit')
    RETIRED = 'retired', _('Retired')


#: States in which the packet counts as usable stock (drives the derived is_active flag).
PACKET_ACTIVE_STATES = {PacketState.STOCKED, PacketState.IN_TRANSIT}


class Packet(NIModel):
    component = models.ForeignKey(Component, on_delete=models.CASCADE, related_name='packets', verbose_name=_('Component'))
    location = models.ForeignKey(
        'Warehouse',
        on_delete=models.CASCADE,
        related_name='packets',
        verbose_name=_('Packet location'),
        help_text=_('Location of the batch in the warehouse.'),
        limit_choices_to={'can_store_items': True},
        blank=True, null=True
    )
    description = models.TextField(blank=True, null=True, verbose_name=_('Description'))
    serial_number = models.PositiveIntegerField(
        null=True,
        blank=True,
        editable=False,
        verbose_name=_('Serial number'),
        help_text=_('Sequential number of the packet within the component (displayed as S001, S002, ...).'),
    )
    is_trackable = models.BooleanField(default=False, help_text=_('Indicates if the component is trackable by individual pieces.'), verbose_name=_('Is trackable'))
    state = models.CharField(
        max_length=16,
        choices=PacketState.choices,
        default=PacketState.STOCKED,
        db_index=True,
        verbose_name=_('State'),
        help_text=_('Physical lifecycle of the packet. Drives is_active.'),
    )
    is_active = models.BooleanField(
        default=True,
        verbose_name=_('Is active'),
        help_text=_('Derived from state; kept for backwards compatibility.'),
    )
    date_added = models.DateTimeField(auto_now_add=True, verbose_name=_('Date added'))

    last_operation = models.OneToOneField('StockOperation', on_delete=models.SET_NULL, blank=True, null=True, related_name='last_operation', verbose_name=_('Last operation'))

    count = models.DecimalField(max_digits=10, decimal_places=2, default=0, verbose_name=_('Count'))
    totalValue = models.DecimalField(max_digits=15, decimal_places=2, default=0, verbose_name=_('Total Value'))
    itemValue = models.DecimalField(max_digits=15, decimal_places=4, default=0, verbose_name=_('Item Value'))

    def is_stocktaked(self, stocktaking):
        return self.operations.filter(reference=stocktaking).exists()

    @property
    def serial_code(self):
        """Human-readable per-component packet code, e.g. 'S001'."""
        if self.serial_number is None:
            return ""
        return f"S{self.serial_number:03d}"

    def _next_serial_number(self):
        """Return the next per-component serial number.

        Must be called inside a transaction while holding a lock on the
        component row (see save()).
        """
        Component.objects.select_for_update().get(pk=self.component_id)
        last = Packet.objects.filter(
            component_id=self.component_id,
        ).aggregate(models.Max('serial_number'))['serial_number__max']
        return (last or 0) + 1

    def __str__(self):
        location_name = self.location.name if self.location else "-"
        return f"{self.component.name} - {location_name}"

    def apply_is_active(self, is_active: bool):
        """Map a legacy is_active write onto state.

        Deactivating retires the packet; activating only lifts a retired packet back
        to stocked, so it never overrides expected/in_transit.
        """
        if is_active:
            if self.state == PacketState.RETIRED:
                self.state = PacketState.STOCKED
        else:
            self.state = PacketState.RETIRED
        self.is_active = self.state in PACKET_ACTIVE_STATES

    def save(self, *args, **kwargs):
        if self.location and not self.location.can_store_items:
            raise ValueError(_('The selected warehouse cannot store items.'))

        # is_active is derived from state; keep it in sync on every write.
        self.is_active = self.state in PACKET_ACTIVE_STATES
        update_fields = kwargs.get('update_fields')
        if update_fields is not None:
            update_fields = set(update_fields)
            if 'state' in update_fields or 'is_active' in update_fields:
                update_fields |= {'state', 'is_active'}
                kwargs['update_fields'] = list(update_fields)

        if self._state.adding and self.serial_number is None:
            # Assign the serial number and insert in the same transaction,
            # holding a lock on the component row until commit so concurrent
            # packet creation cannot pick the same number.
            with transaction.atomic():
                self.serial_number = self._next_serial_number()
                super().save(*args, **kwargs)
            return
        super().save(*args, **kwargs)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=['component', 'serial_number'],
                name='packet_unique_component_serial',
            ),
        ]

    def calculate(self):
        """
        Recompute packet.count (and totalValue/itemValue) from StockOperations and save.
        Called automatically from StockOperation.save(); any code that creates or updates
        stock operations must use .save() (not bulk_create) so counts stay in sync.
        """
        count = 0
        for operation in StockOperation.objects.filter(packet=self).order_by('timestamp', 'id'):
            if operation.relative_quantity:
                count += operation.quantity or 0
            else:
                count = operation.quantity or 0
        self.count = count

        if self.count <= 0:
            self.totalValue = 0
            self.itemValue = 0
            self.save()
            return

        # Získání všech nákupů/příjmů s kladnou cenou, seřazených chronologicky
        inflow_operations = StockOperation.objects.filter(
            packet=self,
            operation_type__in=['add', 'trans_in', 'buy'],
            unit_price__gt=0
        ).order_by('timestamp')

        # Získání všech výdejů/prodejů, seřazených chronologicky
        outflow_operations = StockOperation.objects.filter(
            packet=self,
            operation_type__in=['remove', 'trans_out', 'service', 'sell'],
        ).order_by('timestamp')

        # Vytvoříme seznam zásob (množství, cena) z nákupů - nyní jako seznamy
        inventory_layers = [[op.quantity, op.unit_price] for op in inflow_operations]

        # Projdeme výdeje a odebereme je z nejstarších zásob (FIFO)
        for outflow in outflow_operations:
            quantity_to_consume = abs(outflow.quantity)  # Předpokládáme zápornou quantity pro výdej

            for layer in inventory_layers:
                remaining, price = layer
                if quantity_to_consume <= 0:
                    break

                if remaining > 0:
                    consumed_from_this_layer = min(quantity_to_consume, remaining)
                    layer[0] -= consumed_from_this_layer
                    quantity_to_consume -= consumed_from_this_layer

        # Spočítáme celkovou hodnotu zbývajících zásob a jejich počet (dle FIFO)
        total_value_fifo = 0
        remaining_count_fifo = 0
        for remaining, price in inventory_layers:
            if remaining > 0:
                total_value_fifo += remaining * price
                remaining_count_fifo += remaining

        # Pokud se počet položek v packetu liší od počtu oceněných FIFO, dopočítáme průměrnou cenou
        if self.count > remaining_count_fifo:
            unaccounted_count = self.count - remaining_count_fifo

            # Spočítáme průměrnou nákupní cenu (pouze z oceněných nákupů)
            total_inflow_value = sum(op.quantity * op.unit_price for op in inflow_operations)
            total_inflow_quantity = sum(op.quantity for op in inflow_operations)

            if total_inflow_quantity > 0:
                average_purchase_price = total_inflow_value / total_inflow_quantity
                total_value = total_value_fifo + (unaccounted_count * average_purchase_price)
                remaining_count = self.count
            else:
                # Fallback: no priced inflow operations — use component internal_price
                internal_price = self.component.internal_price
                if internal_price:
                    total_value = total_value_fifo + (unaccounted_count * float(internal_price))
                    remaining_count = self.count
                else:
                    total_value = total_value_fifo
                    remaining_count = remaining_count_fifo
        else:
            total_value = total_value_fifo
            remaining_count = remaining_count_fifo

        # Aktualizujeme hodnoty packetu
        if remaining_count > 0:
            self.totalValue = round(total_value, 2)
            self.itemValue = round(total_value / remaining_count, 4)
        else:
            self.totalValue = 0
            self.itemValue = 0

        # Uložení packetu
        self.save()

    @property
    def price_source(self):
        """
        Classifies how itemValue/totalValue were derived: 'fifo' (priced purchase
        operations), 'internal' (fell back to component.internal_price), 'internal_missing'
        (would need internal_price but it isn't set), or 'unknown'.
        """
        if not self.count or self.count <= 0:
            return None
        has_priced_buy = self.operations.filter(
            operation_type__in=['buy', 'add', 'trans_in'],
            unit_price__gt=0
        ).exists()
        if has_priced_buy and self.itemValue and self.itemValue > 0:
            return "fifo"
        if self.component.internal_price and self.itemValue and self.itemValue > 0:
            return "internal"
        if self.component.internal_price and (not self.itemValue or self.itemValue == 0):
            return "internal_missing"
        return "unknown"

    def get_absolute_url(self):
        return self.component.get_absolute_url()+"?packet="+str(self.pk)



class StockOperation(NIModel):
    # Operace se skladovými zásobami
    OPERATION_TYPE = (
        ('add', _('Add')),
        ('remove', _('Remove')),
        ('adjust', _('Adjust')),
        ('trans_in', _('Transfer in')),
        ('trans_out', _('Transfer out')),
        ('inventory', _('Inventory')),
        ('service', _('Service withdrawal')),
        ('buy', _('Buy')),
        ('sell', _('Sell')),
    )

    class Meta:
        verbose_name = _('Stock operation')
        verbose_name_plural = _('Stock operations')
        ordering = ['-timestamp']
        indexes = [
            models.Index(fields=['-timestamp'], name='stockop_time_idx'),
        ]

    packet = models.ForeignKey(Packet, on_delete=models.PROTECT, related_name='operations', verbose_name=_('Packet'))
    reference = UUIDField(default=uuid.uuid4, unique=False, editable=True, verbose_name=_('Reference'), help_text=_('Reference to the stocktaking or other operation.'), blank=True, null=True)
    previous_operation = models.ForeignKey('self', on_delete=models.SET_NULL, blank=True, null=True, related_name='next_operation', verbose_name=_('Previous operation. Null for the first operation in the batch.'))
    operation_type = models.CharField(max_length=10, choices=OPERATION_TYPE, verbose_name=_('Operation type'))
    quantity = models.FloatField(verbose_name=_('Quantity'))
    timestamp = models.DateTimeField(auto_now_add=True, verbose_name=_('Timestamp'))
    relative_quantity = models.BooleanField(default=True, help_text=_('Indicates if the quantity is relative (e.g., added or removed) or an absolute value after the operation.'), verbose_name=_('Relative quantity'))
    unit_price = models.FloatField(blank=True, null=True, help_text=_('Unit price for the operation, used for FIFO tracking.'), verbose_name=_('Unit price'))
    description = models.TextField(blank=True, null=True, verbose_name=_('Description'))
    metadata = models.JSONField(blank=True, null=True, default=dict, verbose_name=_('Metadata'))
    author = models.ForeignKey(User, on_delete=models.SET_NULL, blank=True, null=True, related_name='stock_operations', verbose_name=_('Author'))

    @property
    def operation_price(self):
        return self.quantity * self.unit_price

    def __str__(self):
        return f"{self.operation_type} - {self.packet.component.name} - {self.quantity} units"

    @classmethod
    def min_purchase_price(cls):
        return cls.objects.filter(operation_type='buy').aggregate(models.Min('unit_price'))['unit_price__min']

    @classmethod
    def max_purchase_price(cls):
        return cls.objects.filter(operation_type='buy').aggregate(models.Max('unit_price'))['unit_price__max']

    @classmethod
    def average_purchase_price(cls):
        return cls.objects.filter(operation_type='buy').aggregate(models.Avg('unit_price'))['unit_price__avg']

    # @classmethod
    # def last_purchase_price(cls):
    #     last_purchase = cls.objects.filter(operation_type='buy').order_by('-timestamp').first()
    #     return last_purchase.unit_price if last_purchase else None
    def save(self, *args, **kwargs):
        is_create = self._state.adding
        super().save(*args, **kwargs)
        if is_create:
            from nextintranet_warehouse.services.activity import log_stock_operation_activity

            log_stock_operation_activity(self)
        # Keep packet.count in sync: availability and UI use precomputed count.
        if self.packet:
            self.packet.calculate()


class WarehouseActivity(NIModel):
    ACTIVITY_TYPES = (
        ("scan", _("Scan")),
        ("stock_operation", _("Stock operation")),
        ("packet_created", _("Packet created")),
        ("packet_updated", _("Packet updated")),
        ("packet_moved", _("Packet moved")),
        ("packet_status_changed", _("Packet status changed")),
        ("component_created", _("Component created")),
        ("component_updated", _("Component updated")),
        ("identifier_added", _("Identifier added")),
        ("identifier_removed", _("Identifier removed")),
        ("reservation_created", _("Reservation created")),
        ("reservation_updated", _("Reservation updated")),
        ("reservation_deleted", _("Reservation deleted")),
        ("bom_reserved", _("BOM reserved")),
        ("bom_unreserved", _("BOM unreserved")),
    )

    SOURCE_CHOICES = (
        ("api", _("API")),
        ("scanner", _("Scanner")),
        ("inventory", _("Inventory")),
        ("production", _("Production")),
        ("stock_operation", _("Stock operation")),
        ("system", _("System")),
    )

    packet = models.ForeignKey(
        Packet,
        on_delete=models.CASCADE,
        related_name="activities",
        blank=True,
        null=True,
        verbose_name=_("Packet"),
    )
    component = models.ForeignKey(
        Component,
        on_delete=models.CASCADE,
        related_name="activities",
        blank=True,
        null=True,
        verbose_name=_("Component"),
    )
    user = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        related_name="warehouse_activities",
        blank=True,
        null=True,
        verbose_name=_("User"),
    )
    occurred_at = models.DateTimeField(default=timezone.now, verbose_name=_("Occurred at"))
    activity_type = models.CharField(max_length=50, choices=ACTIVITY_TYPES, verbose_name=_("Activity type"))
    source = models.CharField(max_length=50, choices=SOURCE_CHOICES, default="api", verbose_name=_("Source"))
    stock_operation = models.ForeignKey(
        StockOperation,
        on_delete=models.SET_NULL,
        related_name="activities",
        blank=True,
        null=True,
        verbose_name=_("Stock operation"),
    )
    description = models.TextField(blank=True, null=True, verbose_name=_("Description"))
    metadata = models.JSONField(blank=True, null=True, default=dict, verbose_name=_("Metadata"))
    before = models.JSONField(blank=True, null=True, default=dict, verbose_name=_("Before"))
    after = models.JSONField(blank=True, null=True, default=dict, verbose_name=_("After"))

    class Meta:
        ordering = ["-occurred_at", "-created_at"]
        indexes = [
            models.Index(fields=["packet", "-occurred_at"], name="wh_act_packet_time_idx"),
            models.Index(fields=["component", "-occurred_at"], name="wh_act_component_time_idx"),
            models.Index(fields=["user", "-occurred_at"], name="wh_act_user_time_idx"),
            models.Index(fields=["activity_type", "-occurred_at"], name="wh_act_type_time_idx"),
            models.Index(fields=["source", "-occurred_at"], name="wh_act_source_time_idx"),
            models.Index(fields=["stock_operation"], name="wh_act_stock_op_idx"),
        ]
        verbose_name = _("Warehouse activity")
        verbose_name_plural = _("Warehouse activities")

    def __str__(self):
        target = self.packet_id or self.component_id or "-"
        return f"{self.activity_type} {target} at {self.occurred_at}"

class ReservationQuerySet(models.QuerySet):
    def active(self, now=None):
        """Reservations that still hold stock: not expired."""
        now = now or timezone.now()
        return self.filter(models.Q(expiration_date__isnull=True) | models.Q(expiration_date__gte=now))


class Reservation(NIModel):
    # Rezervace součástek
    uuid = models.UUIDField(default=uuid.uuid4, unique=True, editable=False)
    component = models.ForeignKey(Component, on_delete=models.CASCADE, related_name='reservations', verbose_name=_('Component'))
    warehouse = models.ForeignKey(
        'Warehouse',
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name='reservations',
        limit_choices_to={'is_warehouse': True},
        verbose_name=_('Warehouse'),
        help_text=_('Warehouse the stock is held in. Empty only for legacy rows; those hold stock in every warehouse.'),
    )
    quantity = models.FloatField(verbose_name=_('Quantity'))  # Počet kusů nebo délka rezervace
    reserved_by = models.CharField(max_length=255, verbose_name=_('Reserved by'))  # Kdo rezervaci provedl
    priority = models.PositiveSmallIntegerField(
        default=3,
        validators=[
            validators.MinValueValidator(1),
            validators.MaxValueValidator(5),
        ],
        verbose_name=_('Priority'),
    )
    description = models.TextField(blank=True, verbose_name=_('Description'))
    sources = models.JSONField(
        default=list,
        blank=True,
        verbose_name=_('Sources'),
        help_text=_('Structured list of reservation origins, e.g. [{"type": "production", "bom_id": "...", "line_id": "..."}].'),
    )
    reservation_date = models.DateTimeField(auto_now_add=True, verbose_name=_('Reservation date'))
    expiration_date = models.DateTimeField(blank=True, null=True, verbose_name=_('Expiration date'))  # Datum vypršení rezervace

    objects = ReservationQuerySet.as_manager()

    def __str__(self):
        return f"Reservation of {self.quantity} units of {self.component.name}"


class ResourceAccessLog(models.Model):
    """Logs when a user views a component or packet (helps with finding recently accessed items)."""
    content_type = models.ForeignKey(
        ContentType,
        on_delete=models.CASCADE,
        limit_choices_to=models.Q(app_label="nextintranet_warehouse", model="component")
        | models.Q(app_label="nextintranet_warehouse", model="packet"),
    )
    object_id = models.UUIDField(db_index=True)
    user = models.ForeignKey(User, on_delete=models.CASCADE)
    accessed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-accessed_at"]
        indexes = [
            models.Index(fields=["content_type", "object_id", "-accessed_at"]),
        ]
        verbose_name = _("Resource access log")
        verbose_name_plural = _("Resource access logs")

    def __str__(self):
        return f"{self.user} viewed {self.content_type.model}:{self.object_id} at {self.accessed_at}"
