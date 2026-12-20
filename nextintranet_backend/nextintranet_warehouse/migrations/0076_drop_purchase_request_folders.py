from django.db import migrations


class Migration(migrations.Migration):
    """The folders were turned into item lists by 0074 and 0075."""

    dependencies = [
        ("nextintranet_warehouse", "0075_reconcile_purchase_requests"),
    ]

    operations = [
        migrations.RemoveField(
            model_name="purchaserequest",
            name="folder",
        ),
        migrations.DeleteModel(
            name="PurchaseRequestFolder",
        ),
    ]
