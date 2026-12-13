from django.urls import path, include
from nextintranet_backend.routers import NoFormatSuffixRouter as DefaultRouter

from .views.production import (
    ProductionFolderViewSet,
    ProductionViewSet,
    TemplateViewSet,
    TemplateComponentViewSet,
    RealizationViewSet,
    RealizationComponentViewSet,
)

from .views.assembly import (
    AssemblyGuideViewSet,
    AssemblyRunViewSet,
    AssemblyRunStepViewSet,
    ProductionOutputViewSet,
    ProductionSettingsView,
)

router = DefaultRouter()
router.register(r'folders', ProductionFolderViewSet, basename='productionfolder')
router.register(r'productions', ProductionViewSet, basename='production')
router.register(r'templates', TemplateViewSet, basename='template')
router.register(r'template-components', TemplateComponentViewSet, basename='templatecomponent')
router.register(r'realizations', RealizationViewSet, basename='realization')
router.register(r'realization-components', RealizationComponentViewSet, basename='realizationcomponent')
router.register(r'assembly-guides', AssemblyGuideViewSet, basename='assemblyguide')
router.register(r'assembly-runs', AssemblyRunViewSet, basename='assemblyrun')
router.register(r'assembly-steps', AssemblyRunStepViewSet, basename='assemblyrunstep')
router.register(r'outputs', ProductionOutputViewSet, basename='productionoutput')

urlpatterns = [
    path('settings/', ProductionSettingsView.as_view(), name='production-settings'),
    path('', include(router.urls)),
]
