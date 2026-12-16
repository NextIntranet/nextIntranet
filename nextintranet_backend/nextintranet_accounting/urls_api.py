from django.urls import include, path

from nextintranet_backend.routers import NoFormatSuffixRouter as DefaultRouter

from .views import AccountingSettingsView, BookViewSet, CategoryViewSet, EntryViewSet, LinkTargetsView

router = DefaultRouter()
router.register(r"books", BookViewSet, basename="accounting-book")
router.register(r"categories", CategoryViewSet, basename="accounting-category")
router.register(r"entries", EntryViewSet, basename="accounting-entry")

urlpatterns = [
    path("settings/", AccountingSettingsView.as_view(), name="accounting-settings"),
    path("link-targets/", LinkTargetsView.as_view(), name="accounting-link-targets"),
    path("", include(router.urls)),
]
