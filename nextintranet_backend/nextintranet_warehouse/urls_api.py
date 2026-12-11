
from .views.kits import KitAssembleAPIView, KitPartDetailAPIView, KitPartListAPIView, PacketDisassembleAPIView
from django.contrib import admin
from django.urls import path, include
from django.contrib.auth.views import LogoutView
from rest_framework_simplejwt.views import TokenObtainPairView, TokenRefreshView


from .views import warehouse

# from .serializers.components import ComponentSerializer
from .views.components import (
    ComponentListAPIView,
    ComponentDetailAPIView,
    ComponentDuplicateAPIView,
    ComponentActivitiesAPIView,
    ComponentHistoryAPIView,
    PacketHistoryAPIView,
    ComponentIdentifierListCreateAPIView,
    ComponentIdentifierDetailAPIView,
    ComponentParameterListAPIView,
    ComponentParameterCreateAPIView,
)
from .views.warehouse import WarehousePositionsListAPIView, WarehousePositionsTreeAPIView
from .views.category import CategoryRouter, CategoryRuleRouter
from .views.packets import (
    PacketRouter,
    PacketListCreateAPIView,
    PDFGeneratorView,
    PacketOperationsAPIView,
    PacketActivitiesAPIView,
    PacketIdentifierListCreateAPIView,
    PacketIdentifierDetailAPIView,
)
from .views.activity import WarehouseActivityListAPIView
from .views.tags import TagListAPIView
from .views.supplier import SupplierRouter, SupplierRelationRouter, ComponentSuppliersRelationCreateAPIView, ComponentSuppliersRelationListAPIView, SupplierListCreateAPIView, SupplierDetailAPIView, SupplierRelationViewSet
# from .views.parameters import ParameterTypeListAPIView, ParameterTypeDetailAPIView, ComponentParameterDetailAPIView
from .views.locations import LocationRouter
from .views.parameters import ParameterRouter, ParameterTypeRouter
from .views.stocktaking_api import StocktakingRouter
from .views.stocktaking_report import StocktakingReportView
from .views.stockOperation import StockOperationRouter
from .views.transfers import TransferRequestDetailAPIView, TransferRequestListAPIView
from .views.purchase_requests import PurchaseRequestListAPIView, PurchaseRequestDetailAPIView, PurchaseRequestFolderRouter
from .views.purchases import (
    PurchaseDetailAPIView,
    PurchaseExportCSVAPIView,
    PurchaseMouserCartAPIView,
    PurchaseListAPIView,
    PurchaseReceiveAPIView,
    PurchaseStockAPIView,
)
from .views.document_api import ComponentDocumentListCreateAPIView, ComponentDocumentDetailAPIView, DocumentDetailAPIView
from .views.reservations import ReservationListAPIView, ReservationDetailAPIView
from .views.currency import CurrencyViewSet
from .views.supplier_api import SupplierRelationApplyAPIView, SupplierRelationSyncAPIView
from .views.api_create import ComponentCreateFromSupplierAPIView

from rest_framework.routers import DefaultRouter as _DR
CurrencyRouter = _DR(trailing_slash=True)
CurrencyRouter.register(r'', CurrencyViewSet)

# /api/v1/warehouse/
urlpatterns = [
    path('components/from-supplier/', ComponentCreateFromSupplierAPIView.as_view(), name='api_component_create_from_supplier'),
    path('components/', ComponentListAPIView.as_view(), name='api_warehouse_components'),
    path('component/<uuid:pk>/', ComponentDetailAPIView.as_view(), name='api_warehouse_component_detail'),
    path('component/<uuid:pk>/kit-parts/', KitPartListAPIView.as_view(), name='api_warehouse_kit_parts'),
    path('component/<uuid:pk>/kit-parts/<uuid:part_pk>/', KitPartDetailAPIView.as_view(), name='api_warehouse_kit_part_detail'),
    path('component/<uuid:pk>/assemble/', KitAssembleAPIView.as_view(), name='api_warehouse_kit_assemble'),
    path('packet/<uuid:pk>/disassemble/', PacketDisassembleAPIView.as_view(), name='api_warehouse_packet_disassemble'),
    path('component/<uuid:pk>/duplicate/', ComponentDuplicateAPIView.as_view(), name='api_warehouse_component_duplicate'),
    path('activity/', WarehouseActivityListAPIView.as_view(), name='api_warehouse_activity'),
    path('component/<uuid:pk>/activities/', ComponentActivitiesAPIView.as_view(), name='api_warehouse_component_activities'),
    path('component/<uuid:pk>/history/', ComponentHistoryAPIView.as_view(), name='api_warehouse_component_history'),
    path('component/<uuid:pk>/identifiers/', ComponentIdentifierListCreateAPIView.as_view(), name='api_warehouse_component_identifiers'),
    path('component/<uuid:component_pk>/identifiers/<uuid:identifier_pk>/', ComponentIdentifierDetailAPIView.as_view(), name='api_warehouse_component_identifier_detail'),
    #path('component/<uuid:pk>/parameter/new/', ComponentParameterCreateAPIView.as_view(), name='api_warehouse_component_parameter_create'),
    #path('component/<uuid:pk>/parameter/', ComponentParameterListAPIView.as_view(), name='api_warehouse_component_parameters'),
    #path('parameter/<uuid:pk>/', ComponentParameterDetailAPIView.as_view(), name='api_warehouse_component_parameter_detail'),
    #  path('component/<uuid:pk>/supplier/new', ComponentSuppliersRelationCreateAPIView.as_view(), name='api_warehouse_component_suppliers'),
    path('component/<uuid:pk>/supplier/', ComponentSuppliersRelationListAPIView.as_view(), name='api_warehouse_component_suppliers'),
    path('component/<uuid:pk>/parameters/', ComponentParameterListAPIView.as_view(), name='api_warehouse_component_parameters'),
    path('component/<uuid:pk>/documents/', ComponentDocumentListCreateAPIView.as_view(), name='api_warehouse_component_documents'),
    path('component/<uuid:component_id>/documents/<uuid:pk>/', ComponentDocumentDetailAPIView.as_view(), name='api_warehouse_component_document_detail'),
    path('documents/<uuid:pk>/', DocumentDetailAPIView.as_view(), name='api_warehouse_document_detail'),

# Packets
    path('packet/operation/', include(StockOperationRouter.urls), name='api_warehouse_operations'),
    path('packet/<uuid:pk>/identifiers/', PacketIdentifierListCreateAPIView.as_view(), name='api_warehouse_packet_identifiers'),
    path('packet/<uuid:pk>/activities/', PacketActivitiesAPIView.as_view(), name='api_warehouse_packet_activities'),
    path('packet/<uuid:pk>/history/', PacketHistoryAPIView.as_view(), name='api_warehouse_packet_history'),
    path('packet/<uuid:packet_pk>/identifiers/<uuid:identifier_pk>/', PacketIdentifierDetailAPIView.as_view(), name='api_warehouse_packet_identifier_detail'),
    path('packet/', include(PacketRouter.urls), name='api_warehouse_packet_detail'),
    # path('packet/<uuid:pk>/operations/', PacketOperationsAPIView.as_view(), name='api_warehouse_packet_operations'),
    path('component/<uuid:pk>/packet/', PacketListCreateAPIView.as_view(), name='api_warehouse_component_packets'),

# Operations

# Parameter
   path('parameter/', include(ParameterRouter.urls), name='api_warehouse_parameters'),

# ParameterType
    path('parameterTypes/', include(ParameterTypeRouter.urls), name='api_warehouse_parameter_types'),
    path('stocktaking/', include(StocktakingRouter.urls), name='api_warehouse_stocktaking'),
    path('stocktaking/<uuid:pk>/report/', StocktakingReportView.as_view(), name='api_warehouse_stocktaking_report'),

    path('positions/', WarehousePositionsListAPIView.as_view(), name='api_warehouse_positions'), # deprecated
    path('locations/tree/', WarehousePositionsTreeAPIView.as_view(), name='api_warehouse_locations_tree'),
    path('location/', include(LocationRouter.urls), name='api_warehouse_locations'),
    path('locations/', WarehousePositionsListAPIView.as_view(), name='api_warehouse_locations'),
    path('supplier/relation/', include(SupplierRelationRouter.urls), name='api_warehouse_supplier_relations'),
    path('supplier/relation/<uuid:pk>/sync/', SupplierRelationSyncAPIView.as_view(), name='api_warehouse_supplier_relation_sync'),
    path('supplier/relation/<uuid:pk>/apply/', SupplierRelationApplyAPIView.as_view(), name='api_warehouse_supplier_relation_apply'),
    path('currency/', include(CurrencyRouter.urls), name='api_warehouse_currencies'),
    path('supplier/', include(SupplierRouter.urls), name='api_warehouse_suppliers'),
    path('category/<uuid:category_pk>/rules/', include(CategoryRuleRouter.urls)),
    path('category/', include(CategoryRouter.urls), name='api_warehouse_categories'),
    path('tags/', TagListAPIView.as_view(), name='api_warehouse_tags'),
    path('transfers/', TransferRequestListAPIView.as_view(), name='api_warehouse_transfers'),
    path('transfer/<uuid:pk>/', TransferRequestDetailAPIView.as_view(), name='api_warehouse_transfer_detail'),
    path('purchase-requests/', PurchaseRequestListAPIView.as_view(), name='api_warehouse_purchase_requests'),
    path('purchase-request/<uuid:pk>/', PurchaseRequestDetailAPIView.as_view(), name='api_warehouse_purchase_request_detail'),
    path('purchase-request-folder/', include(PurchaseRequestFolderRouter.urls), name='api_warehouse_purchase_request_folders'),
    path('purchases/', PurchaseListAPIView.as_view(), name='api_warehouse_purchases'),
    path('purchase/<uuid:pk>/', PurchaseDetailAPIView.as_view(), name='api_warehouse_purchase_detail'),
    path('purchase/<uuid:pk>/receive/', PurchaseReceiveAPIView.as_view(), name='api_warehouse_purchase_receive'),
    path('purchase/<uuid:pk>/stock/', PurchaseStockAPIView.as_view(), name='api_warehouse_purchase_stock'),
    path('purchase/<uuid:pk>/mouser-cart/', PurchaseMouserCartAPIView.as_view(), name='api_warehouse_purchase_mouser_cart'),
    path('purchase/<uuid:pk>/export-csv/', PurchaseExportCSVAPIView.as_view(), name='api_warehouse_purchase_export_csv'),
    path('reservations/', ReservationListAPIView.as_view(), name='api_warehouse_reservations'),
    path('reservation/<uuid:pk>/', ReservationDetailAPIView.as_view(), name='api_warehouse_reservation_detail'),
    #path('parameterTypes/', ParameterTypeListAPIView.as_view(), name='api_warehouse_parameter_types'),
    #path('parameterType/<uuid:pk>/', ParameterTypeDetailAPIView.as_view(), name='api_warehouse_parameter_type_detail'),
    path('print/packet/<uuid:uuid>/', PDFGeneratorView.as_view(), name='api_warehouse_print_packet'),

# Search
    # path('search/', warehouse.SearchView.as_view(), name='api_warehouse_search'),
]
