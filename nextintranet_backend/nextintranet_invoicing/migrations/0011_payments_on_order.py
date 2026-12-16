import django.db.models.deletion
from django.db import migrations, models


def fill_order(apps, schema_editor):
    DocumentPayment = apps.get_model("nextintranet_invoicing", "DocumentPayment")
    for payment in DocumentPayment.objects.select_related("document"):
        payment.order_id = payment.document.order_id
        payment.save(update_fields=["order"])


class Migration(migrations.Migration):

    dependencies = [
        ("nextintranet_invoicing", "0010_payment_metadata"),
    ]

    operations = [
        migrations.AddField(
            model_name="documentpayment",
            name="order",
            field=models.ForeignKey(
                null=True,
                on_delete=django.db.models.deletion.PROTECT,
                related_name="payments",
                to="nextintranet_invoicing.order",
            ),
        ),
        migrations.RunPython(fill_order, migrations.RunPython.noop),
        migrations.AlterField(
            model_name="documentpayment",
            name="order",
            field=models.ForeignKey(
                on_delete=django.db.models.deletion.PROTECT,
                related_name="payments",
                to="nextintranet_invoicing.order",
            ),
        ),
        migrations.AlterField(
            model_name="documentpayment",
            name="document",
            field=models.ForeignKey(
                blank=True,
                null=True,
                on_delete=django.db.models.deletion.CASCADE,
                related_name="payments",
                to="nextintranet_invoicing.orderdocument",
            ),
        ),
    ]
