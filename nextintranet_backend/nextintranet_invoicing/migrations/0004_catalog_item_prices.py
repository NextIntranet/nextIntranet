from django.db import migrations, models


def unit_price_to_prices(apps, schema_editor):
    """The single price becomes the price in the base currency."""
    CatalogItem = apps.get_model('nextintranet_invoicing', 'CatalogItem')
    Currency = apps.get_model('nextintranet_warehouse', 'Currency')
    base = Currency.objects.filter(is_base=True).first()
    code = base.code if base else 'CZK'
    for item in CatalogItem.objects.all():
        item.prices = {code: str(item.unit_price)}
        item.save(update_fields=['prices'])


def prices_to_unit_price(apps, schema_editor):
    CatalogItem = apps.get_model('nextintranet_invoicing', 'CatalogItem')
    Currency = apps.get_model('nextintranet_warehouse', 'Currency')
    base = Currency.objects.filter(is_base=True).first()
    code = base.code if base else 'CZK'
    for item in CatalogItem.objects.all():
        item.unit_price = (item.prices or {}).get(code) or 0
        item.save(update_fields=['unit_price'])


class Migration(migrations.Migration):

    dependencies = [
        ('nextintranet_invoicing', '0003_sales_settings'),
        ('nextintranet_warehouse', '0072_currency'),
    ]

    operations = [
        migrations.AddField(
            model_name='catalogitem',
            name='prices',
            field=models.JSONField(blank=True, default=dict, verbose_name='Unit prices'),
        ),
        migrations.RunPython(unit_price_to_prices, prices_to_unit_price),
        migrations.RemoveField(
            model_name='catalogitem',
            name='unit_price',
        ),
    ]
