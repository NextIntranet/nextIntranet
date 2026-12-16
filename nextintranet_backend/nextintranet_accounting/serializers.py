from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework import serializers

from nextintranet_invoicing.models import Seller
from nextintranet_invoicing.services import validate_currency, validate_number_format

from . import links as link_registry
from .models import Book, Category, Entry, EntryLink


class BookSerializer(serializers.ModelSerializer):
    seller_id = serializers.PrimaryKeyRelatedField(source="seller", queryset=Seller.objects.all())
    seller_name = serializers.CharField(source="seller.name", read_only=True)

    class Meta:
        model = Book
        fields = [
            "id", "seller_id", "seller_name", "name", "mode", "currency", "fiscal_year_start", "is_vat_payer",
            "income_number_format", "expense_number_format", "is_default", "sales_payments", "order_expenses",
            "is_active", "created_at",
        ]
        read_only_fields = ["created_at"]
        # Empty: the book is named after its seller.
        extra_kwargs = {"name": {"required": False, "allow_blank": True}}

    def validate_currency(self, value):
        try:
            return validate_currency(value)
        except DjangoValidationError as exc:
            raise serializers.ValidationError(exc.messages)

    def validate_fiscal_year_start(self, value):
        if not 1 <= value <= 12:
            raise serializers.ValidationError("A month from 1 to 12.")
        return value

    def validate_income_number_format(self, value):
        return validate_number_format(value)

    def validate_expense_number_format(self, value):
        return validate_number_format(value)


class CategorySerializer(serializers.ModelSerializer):
    book_id = serializers.PrimaryKeyRelatedField(source="book", queryset=Book.objects.all())

    class Meta:
        model = Category
        fields = ["id", "book_id", "direction", "name", "code", "tax_relevant", "position", "is_active"]
        read_only_fields = ["position"]


class EntryLinkSerializer(serializers.ModelSerializer):
    # Where the object opens in the intranet; empty for an outside URL or a deleted object.
    path = serializers.SerializerMethodField()
    target_title = serializers.SerializerMethodField()

    class Meta:
        model = EntryLink
        fields = ["id", "target", "target_title", "object_id", "url", "label", "path"]

    def get_path(self, obj) -> str:
        if obj.target == link_registry.URL_TARGET:
            return ""
        target = link_registry.get_link_target(obj.target)
        found = link_registry.resolve(obj.target, obj.object_id) if target else None
        return target.path(found) if found else ""

    def get_target_title(self, obj) -> str:
        if obj.target == link_registry.URL_TARGET:
            return "Link"
        target = link_registry.get_link_target(obj.target)
        return target.title if target else obj.target


class EntrySerializer(serializers.ModelSerializer):
    book_id = serializers.UUIDField(read_only=True)
    category_id = serializers.IntegerField(read_only=True, allow_null=True)
    category_name = serializers.CharField(source="category.name", read_only=True, default=None)
    links = EntryLinkSerializer(many=True, read_only=True)
    # Annotated by the list (services.with_counts); absent elsewhere.
    attachments_count = serializers.IntegerField(read_only=True, default=None)
    comments_count = serializers.IntegerField(read_only=True, default=None)
    created_by_name = serializers.SerializerMethodField()

    class Meta:
        model = Entry
        fields = [
            "id", "book_id", "number", "date", "direction", "category_id", "category_name", "amount", "currency",
            "rate", "amount_base", "vat_rate", "vat_base", "vat_amount", "tax_relevant", "payment_method",
            "counterparty", "description", "document_number", "status", "source", "metadata", "links",
            "attachments_count", "comments_count", "created_by_name", "created_at", "updated_at",
        ]

    def get_created_by_name(self, obj) -> str:
        user = obj.created_by
        if not user:
            return ""
        return user.get_full_name().strip() or user.get_username()
