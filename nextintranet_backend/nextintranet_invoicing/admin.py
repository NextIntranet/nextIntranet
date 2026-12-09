from django.contrib import admin

from .models import (
    CatalogItem,
    CatalogItemOption,
    Customer,
    DocumentPayment,
    NumberSeries,
    Order,
    OrderDocument,
    OrderExpense,
    OrderItem,
    PaymentMethod,
    SalesSettings,
    Seller,
    SellerBankAccount,
)

admin.site.register(SalesSettings)
admin.site.register(DocumentPayment)


@admin.register(PaymentMethod)
class PaymentMethodAdmin(admin.ModelAdmin):
    list_display = ("name", "name_en", "is_transfer", "is_default", "is_active", "position")


class SellerBankAccountInline(admin.TabularInline):
    model = SellerBankAccount
    extra = 0


@admin.register(Seller)
class SellerAdmin(admin.ModelAdmin):
    list_display = ("name", "company_id", "is_vat_payer", "is_default", "is_active")
    inlines = [SellerBankAccountInline]


@admin.register(Customer)
class CustomerAdmin(admin.ModelAdmin):
    list_display = ("name", "company_id", "city", "is_active")
    search_fields = ("name", "company_id", "vat_id")


@admin.register(NumberSeries)
class NumberSeriesAdmin(admin.ModelAdmin):
    list_display = ("name", "order_format", "quote_format", "proforma_format", "invoice_format", "is_default")


class CatalogItemOptionInline(admin.TabularInline):
    model = CatalogItemOption
    extra = 0


@admin.register(CatalogItem)
class CatalogItemAdmin(admin.ModelAdmin):
    list_display = ("name", "unit", "prices", "vat_rate", "is_active")
    search_fields = ("name", "description")
    inlines = [CatalogItemOptionInline]


class OrderItemInline(admin.TabularInline):
    model = OrderItem
    extra = 0
    raw_id_fields = ("component",)


class OrderExpenseInline(admin.TabularInline):
    model = OrderExpense
    extra = 0


@admin.register(Order)
class OrderAdmin(admin.ModelAdmin):
    list_display = ("number", "title", "customer", "seller", "status", "created_at")
    list_filter = ("status", "seller")
    search_fields = ("number", "title", "customer__name")
    inlines = [OrderItemInline, OrderExpenseInline]


@admin.register(OrderDocument)
class OrderDocumentAdmin(admin.ModelAdmin):
    list_display = ("number", "doc_type", "order", "status", "issue_date", "total", "currency")
    list_filter = ("doc_type", "status", "seller")
    search_fields = ("number", "order__number")
