from django.urls import include, path

from nextintranet_backend.routers import NoFormatSuffixRouter as DefaultRouter

from .views import (
    CarrierViewSet,
    CatalogItemViewSet,
    CustomerViewSet,
    DocumentViewSet,
    NumberSeriesViewSet,
    OrderViewSet,
    PaymentMethodViewSet,
    SalesSettingsView,
    SellerViewSet,
)

router = DefaultRouter()
router.register(r'sellers', SellerViewSet, basename='invoicing-seller')
router.register(r'customers', CustomerViewSet, basename='invoicing-customer')
router.register(r'number-series', NumberSeriesViewSet, basename='invoicing-number-series')
router.register(r'payment-methods', PaymentMethodViewSet, basename='invoicing-payment-method')
router.register(r'carriers', CarrierViewSet, basename='invoicing-carrier')
router.register(r'catalog-items', CatalogItemViewSet, basename='invoicing-catalog-item')
router.register(r'orders', OrderViewSet, basename='invoicing-order')
router.register(r'documents', DocumentViewSet, basename='invoicing-document')

urlpatterns = [
    path('settings/', SalesSettingsView.as_view(), name='invoicing-settings'),
    path('', include(router.urls)),
]
