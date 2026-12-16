
from django.urls import path
from django.urls import include

from rest_framework_simplejwt.views import TokenObtainPairView, TokenRefreshView
from drf_spectacular.views import SpectacularAPIView, SpectacularRedocView, SpectacularSwaggerView

from nextintranet_backend.routers import NoFormatSuffixRouter as DefaultRouter


from .views import home
from .views import user
from .views import identifier
from .views.search import SearchApiView
from .views.printList import (
    PrintListRouter,
    PrintItemRouter,
    PrintRenderJobRouter,
    PrintApi,
    PrintItemUploadView,
    PrintItemAddView,
)
from .views.dashboard import DashboardMetricsAPIView
from .views.plugins import PluginInstanceRouter, PluginExecuteView
from .views.serviceToken import ServiceTokenRouter
from .views.branding import BrandingSettingsView, pwa_manifest_view
from .views.labelTemplate import LabelTemplateRouter, LabelTemplatePreviewView
from .views.version import VersionView
from .views.notes import AttachmentViewSet, NoteViewSet, UserLookupView


from .schema import schema

from django.urls import include

from graphene_django.views import GraphQLView

from nextintranet_warehouse import urls_api as warehouse_api_urls
from nextintranet_warehouse.views import kicad as kicadViews
from nextintranet_production import urls_api as production_api_urls
from nextintranet_invoicing import urls_api as invoicing_api_urls
from nextintranet_accounting import urls_api as accounting_api_urls


CoreRouter = DefaultRouter()
CoreRouter.register(r'users', user.UserAdminViewSet, basename='core-users')
CoreRouter.register(r'notes', NoteViewSet, basename='core-notes')
CoreRouter.register(r'attachments', AttachmentViewSet, basename='core-attachments')


kicad_urlpatterns = [
    path('nextIntranet.kicad_httplib', kicadViews.KicadAPITemplateView.as_view(), name='kicad-httplib'),
    path('v1/categories.json', kicadViews.KicadAPICategoriesView.as_view(), name='kicad-parts-category'),
    path('v1/parts/category/<id>.json', kicadViews.KicadPartsCategoryView.as_view(), name='kicad-parts-category'),
    path('v1/parts/<id>.json', kicadViews.KicadPartsView.as_view(), name='kicad-parts'),
    path('v1/', kicadViews.KicadApiView.as_view(), name='kicad'),
]

# /api/
urlpatterns = [
    path('schema/', SpectacularAPIView.as_view(), name='schema'),
        # Optional UI:
    path('schema/swagger-ui/', SpectacularSwaggerView.as_view(url_name='schema'), name='swagger-ui'),
    path('schema/redoc/', SpectacularRedocView.as_view(url_name='schema'), name='redoc'),

    path('token/', TokenObtainPairView.as_view(), name='token_obtain_pair'),
    path('token/refresh/', TokenRefreshView.as_view(), name='token_refresh'),
    path('kicad/', include(kicad_urlpatterns)),
    path('v1/version/', VersionView.as_view(), name='api-version'),
    path('v1/me/', user.UserApiDetailedView.as_view(), name='api-user-detail'),
    path('v1/me/change-password/', user.UserChangePasswordView.as_view(), name='api-user-change-password'),
    path('v1/dashboard/', DashboardMetricsAPIView.as_view(), name='api-dashboard'),
    path('v1/search/', SearchApiView.as_view(), name='api-search'),
    path('v1/core/identifier/', identifier.IdentifierApiView.as_view(), name='identifier'),
    path('v1/core/users/lookup/', UserLookupView.as_view(), name='core-users-lookup'),
    path('v1/core/', include(CoreRouter.urls)),
    path('v1/store/', include(warehouse_api_urls)),
    path('v1/production/', include(production_api_urls)),
    path('v1/invoicing/', include(invoicing_api_urls)),
    path('v1/accounting/', include(accounting_api_urls)),
    path('v1/graphql/', GraphQLView.as_view(graphiql=True, schema=schema), name='graphql'),

    path('v1/setting/branding/', BrandingSettingsView.as_view(), name='api_setting_branding'),
    path('v1/setting/branding/pwa-manifest.json', pwa_manifest_view, name='api_setting_branding_pwa_manifest'),
    path('v1/print/template/preview/', LabelTemplatePreviewView.as_view(), name='api_print_template_preview'),
    path('v1/print/template/', include(LabelTemplateRouter.urls), name='api_print_template'),
    path('v1/print/list/', include(PrintListRouter.urls), name='api_print_list'),
    path('v1/print/render/', include(PrintRenderJobRouter.urls), name='api_print_render'),
    path('v1/print/item/upload/', PrintItemUploadView.as_view(), name='api_print_item_upload'),
    path('v1/print/item/add/', PrintItemAddView.as_view(), name='api_print_item_add'),
    path('v1/print/item/', include(PrintItemRouter.urls), name='api_print_item'),
    path('v1/print/', PrintApi.as_view(), name='api_print'),

    path('v1/plugins/', include(PluginInstanceRouter.urls), name='api_plugins'),
    path('v1/plugins/instances/<uuid:pk>/execute/', PluginExecuteView.as_view(), name='api_plugin_execute'),
    path('v1/service-token/', include(ServiceTokenRouter.urls), name='api_service_token'),
]
