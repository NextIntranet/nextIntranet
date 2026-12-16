"""Keeps proposed entries in step with sales: payments and order expenses (see proposals.py).

Accounting must never stop a payment or an expense from being recorded, so failures here are
logged and swallowed.
"""
import logging

from django.db.models.signals import post_delete, post_save
from django.dispatch import receiver

from nextintranet_invoicing.models import DocumentPayment, OrderExpense

from . import proposals

log = logging.getLogger(__name__)


def _safely(call, *args):
    try:
        call(*args)
    except Exception:  # noqa: BLE001 — see the module docstring
        log.exception("Accounting proposal failed")


@receiver(post_save, sender=DocumentPayment, dispatch_uid="accounting-payment-saved")
def payment_saved(sender, instance, **kwargs):
    _safely(proposals.sync_sales_payment, instance)


@receiver(post_delete, sender=DocumentPayment, dispatch_uid="accounting-payment-deleted")
def payment_deleted(sender, instance, **kwargs):
    _safely(proposals.drop_sales_payment, instance.pk)


@receiver(post_save, sender=OrderExpense, dispatch_uid="accounting-expense-saved")
def expense_saved(sender, instance, **kwargs):
    _safely(proposals.sync_order_expense, instance)


@receiver(post_delete, sender=OrderExpense, dispatch_uid="accounting-expense-deleted")
def expense_deleted(sender, instance, **kwargs):
    _safely(proposals.drop_order_expense, instance.pk)
