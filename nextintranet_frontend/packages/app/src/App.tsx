import { BrowserRouter, Routes, Route, Navigate, useParams } from 'react-router-dom';
import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiFetch, tokenStorage } from '@nextintranet/core';
import { LoginPage } from './pages/LoginPage';
import { HomePage } from './pages/HomePage';
import { StorePage } from './pages/StorePage';
import { ComponentDetailPage } from './pages/ComponentDetailPage';
import { LocationsPage } from './pages/LocationsPage';
import { SuppliersPage } from './pages/SuppliersPage';
import { CategoriesPage } from './pages/CategoriesPage';
import { ParameterTypesPage } from './pages/ParameterTypesPage';
import { InventoryCampaignsPage } from './pages/InventoryCampaignsPage';
import { InventoryLocationStatusPage } from './pages/InventoryLocationStatusPage';
import { InventoryPacketListPage } from './pages/InventoryPacketListPage';
import { InventoryPage } from './pages/InventoryPage';
import { ReservationsPage } from './pages/ReservationsPage';
import { TransfersPage } from './pages/TransfersPage';
import { PurchaseRequestsPage } from './pages/PurchaseRequestsPage';
import { ItemListsPage } from './pages/ItemListsPage';
import { PurchasesPage } from './pages/PurchasesPage';
import { PurchaseDetailPage } from './pages/PurchaseDetailPage';
import { UsersPage } from './pages/UsersPage';
import { UserDetailPage } from './pages/UserDetailPage';
import { ProfileRedirectPage } from './pages/MeRedirectPage';
import { ForbiddenPage } from './pages/ForbiddenPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { UnauthorizedPage } from './pages/UnauthorizedPage';
import { PacketDetailPage } from './pages/PacketDetailPage';
import { QrRedirectPage } from './pages/QrRedirectPage';
import { PrintQueuePage } from './pages/PrintQueuePage';
import { HardwarePage } from './pages/HardwarePage';
import { SettingsPage } from './pages/SettingsPage';
import { CurrenciesPage } from './pages/CurrenciesPage';
import { ServiceTokensPage } from './pages/ServiceTokensPage';
import { SoftwareSettingsPage } from './pages/SoftwareSettingsPage';
import { LabelTemplatesPage } from './pages/LabelTemplatesPage';
import { DocsPage } from './pages/DocsPage';
import { AboutPage } from './pages/AboutPage';
import { SupplierRelationPage } from './pages/SupplierRelationPage';
import { ProductionPage } from './pages/ProductionPage';
import { PutAwayPage } from './pages/PutAwayPage';
import { ProductionBomPage } from './pages/ProductionBomPage';
import { AssemblyGuidePage } from './pages/AssemblyGuidePage';
import { AssemblyRunPage } from './pages/AssemblyRunPage';
import { AssemblyGuidesPage } from './pages/AssemblyGuidesPage';
import { RequireAssemblyGuides } from './components/production/RequireAssemblyGuides';
import { PCB_ASSEMBLY_ROOT, bomPath, buildPath, guidePath, productPath } from './lib/productionPaths';
import { SalesOrdersPage } from './pages/SalesOrdersPage';
import { SalesOrderDetailPage } from './pages/SalesOrderDetailPage';
import { SalesCustomersPage } from './pages/SalesCustomersPage';
import { SalesPriceListPage } from './pages/SalesPriceListPage';
import { RequireSales } from './components/sales/RequireSales';
import { RequireAccounting } from './components/accounting/RequireAccounting';
import { AccountingOverviewPage } from './pages/AccountingOverviewPage';
import { AccountingEntriesPage } from './pages/AccountingEntriesPage';
import { ProtectedRoute } from './components/ProtectedRoute';
import { Layout } from './components/Layout';
import { RequirePermission } from './components/RequirePermission';
import { applyBrandingMeta, setInstallPrompt, type BrandingSettings, type BeforeInstallPromptEvent } from './lib/branding';

function useBrandingMeta() {
  const isAuthenticated = tokenStorage.isAuthenticated();
  const { data: branding } = useQuery({
    queryKey: ['branding-settings'],
    queryFn: () => apiFetch<BrandingSettings>('/api/v1/setting/branding/'),
    enabled: isAuthenticated,
    staleTime: 1000 * 60 * 5,
    retry: 1,
  });

  useEffect(() => {
    applyBrandingMeta(branding);
  }, [branding]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<BrandingSettings | null>).detail;
      applyBrandingMeta(detail);
    };
    window.addEventListener('branding-updated', handler);
    return () => window.removeEventListener('branding-updated', handler);
  }, []);
}

/** Keeps the old /production/... addresses working after PCB assembly and assembly guides got their own pages. */
function LegacyBomRedirect() {
  const { bomId, tab } = useParams<{ bomId: string; tab: string }>();
  return <Navigate to={bomPath(bomId ?? '', tab)} replace />;
}

function LegacyProductionRedirect() {
  const { productId } = useParams<{ productId: string }>();
  return <Navigate to={productPath(productId ?? '')} replace />;
}

function LegacyGuideRedirect() {
  const { guideId, runId } = useParams<{ guideId: string; runId: string }>();
  return <Navigate to={runId ? buildPath(runId) : guidePath(guideId ?? '')} replace />;
}

export function App() {
  useBrandingMeta();

  useEffect(() => {
    const handler = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        
        <Route
          path="/"
          element={
            <ProtectedRoute>
              <Layout />
            </ProtectedRoute>
          }
        >
          <Route index element={<HomePage />} />
          <Route path="q/:kind/:id" element={<QrRedirectPage />} />
          <Route path="docs/*" element={<DocsPage />} />
          <Route path="store" element={<StorePage />} />
          <Route
            path="store/location"
            element={
              <RequirePermission area="warehouse" minLevel="read">
                <LocationsPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/location/:id"
            element={
              <RequirePermission area="warehouse" minLevel="read">
                <LocationsPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/supplier"
            element={
              <RequirePermission area="warehouse" minLevel="read">
                <SuppliersPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/supplier/:id"
            element={
              <RequirePermission area="warehouse" minLevel="read">
                <SuppliersPage />
              </RequirePermission>
            }
          />
          <Route path="store/category" element={<CategoriesPage />} />
          <Route path="store/category/:id" element={<CategoriesPage />} />
          <Route
            path="store/parameter-type"
            element={
              <RequirePermission area="warehouse" minLevel="read">
                <ParameterTypesPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/parameter-type/:id"
            element={
              <RequirePermission area="warehouse" minLevel="read">
                <ParameterTypesPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/inventory-campaign"
            element={
              <RequirePermission area="warehouse" minLevel="read">
                <InventoryCampaignsPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/inventory-campaign/:id"
            element={
              <RequirePermission area="warehouse" minLevel="read">
                <InventoryCampaignsPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/inventory"
            element={
              <RequirePermission area="warehouse" minLevel="read">
                <InventoryPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/inventory/packets"
            element={
              <RequirePermission area="warehouse" minLevel="read">
                <InventoryPacketListPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/inventory/status"
            element={
              <RequirePermission area="warehouse" minLevel="read">
                <InventoryLocationStatusPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/put-away"
            element={
              <RequirePermission area="warehouse" minLevel="read">
                <PutAwayPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/reservations"
            element={
              <RequirePermission area="warehouse-operations" minLevel="read">
                <ReservationsPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/transfer"
            element={
              <RequirePermission area="warehouse-operations" minLevel="read">
                <TransfersPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/reservations/:id"
            element={
              <RequirePermission area="warehouse-operations" minLevel="read">
                <ReservationsPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/purchase"
            element={
              <RequirePermission area="warehouse-operations" minLevel="read">
                <PurchasesPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/purchase/:id"
            element={
              <RequirePermission area="warehouse-operations" minLevel="read">
                <PurchaseDetailPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/list"
            element={
              <RequirePermission area="warehouse" minLevel="read">
                <ItemListsPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/list/:id"
            element={
              <RequirePermission area="warehouse" minLevel="read">
                <ItemListsPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/purchase-requests"
            element={
              <RequirePermission area="warehouse-operations" minLevel="read">
                <PurchaseRequestsPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/purchase-requests/:id"
            element={
              <RequirePermission area="warehouse-operations" minLevel="read">
                <PurchaseRequestsPage />
              </RequirePermission>
            }
          />
          <Route path="store/component/:id" element={<ComponentDetailPage />} />
          <Route
            path="store/supplier-relation/:id"
            element={
              <RequirePermission area="warehouse" minLevel="read">
                <SupplierRelationPage />
              </RequirePermission>
            }
          />
          <Route
            path="store/packet/:id"
            element={
              <RequirePermission area="warehouse" minLevel="read">
                <PacketDetailPage />
              </RequirePermission>
            }
          />
          <Route
            path="print/queue"
            element={
              <RequirePermission area="warehouse-operations" minLevel="read">
                <PrintQueuePage />
              </RequirePermission>
            }
          />
          <Route
            path="print/queue/:id"
            element={
              <RequirePermission area="warehouse-operations" minLevel="read">
                <PrintQueuePage />
              </RequirePermission>
            }
          />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="settings/service-token" element={<ServiceTokensPage />} />
          <Route path="settings/currency" element={<CurrenciesPage />} />
          <Route path="settings/software" element={<SoftwareSettingsPage />} />
          <Route path="settings/label-template" element={<LabelTemplatesPage />} />
          <Route path="setting/hardware" element={<HardwarePage />} />
          <Route path="settings/hardware" element={<Navigate to="/setting/hardware" replace />} />
          <Route path="setting/service-token" element={<Navigate to="/settings/service-token" replace />} />
          <Route path="setting/software" element={<Navigate to="/settings/software" replace />} />
          <Route path="hardware" element={<Navigate to="/setting/hardware" replace />} />
          <Route path="production" element={<Navigate to={PCB_ASSEMBLY_ROOT} replace />} />
          <Route path="production/pcb-assembly" element={<ProductionPage />} />
          <Route path="production/pcb-assembly/:productId" element={<ProductionPage />} />
          <Route path="production/pcb-assembly/bom/:bomId" element={<ProductionBomPage />} />
          <Route path="production/pcb-assembly/bom/:bomId/:tab" element={<ProductionBomPage />} />
          <Route
            path="production/assembly-guide"
            element={<RequireAssemblyGuides><AssemblyGuidesPage /></RequireAssemblyGuides>}
          />
          <Route
            path="production/assembly-guide/:guideId"
            element={<RequireAssemblyGuides><AssemblyGuidePage /></RequireAssemblyGuides>}
          />
          <Route
            path="production/assembly-guide/build/:runId"
            element={<RequireAssemblyGuides><AssemblyRunPage /></RequireAssemblyGuides>}
          />
          {/* Old addresses (bookmarks, notes, printed links) keep working. */}
          <Route path="production/:productId" element={<LegacyProductionRedirect />} />
          <Route path="production/bom/:bomId" element={<LegacyBomRedirect />} />
          <Route path="production/bom/:bomId/:tab" element={<LegacyBomRedirect />} />
          <Route path="production/guide/:guideId" element={<LegacyGuideRedirect />} />
          <Route path="production/run/:runId" element={<LegacyGuideRedirect />} />
          <Route path="production/:productId/bom/:bomId" element={<LegacyBomRedirect />} />
          <Route path="production/:productId/bom/:bomId/:tab" element={<LegacyBomRedirect />} />
          <Route path="sales" element={<Navigate to="/sales/order" replace />} />
          <Route path="sales/order" element={<RequireSales><SalesOrdersPage /></RequireSales>} />
          <Route path="sales/order/:id" element={<RequireSales><SalesOrderDetailPage /></RequireSales>} />
          <Route path="sales/customer" element={<RequireSales><SalesCustomersPage /></RequireSales>} />
          <Route path="sales/price-list" element={<RequireSales><SalesPriceListPage /></RequireSales>} />
          <Route path="accounting" element={<RequireAccounting><AccountingOverviewPage /></RequireAccounting>} />
          <Route path="accounting/entry" element={<RequireAccounting><AccountingEntriesPage /></RequireAccounting>} />
          {/* Seller profiles and number series are setup, not daily work: they live in Settings. */}
          <Route path="sales/seller" element={<Navigate to="/settings#sales" replace />} />
          <Route path="sales/number-series" element={<Navigate to="/settings#sales" replace />} />
          <Route
            path="user"
            element={
              <RequirePermission area="user" minLevel="read">
                <UsersPage />
              </RequirePermission>
            }
          />
          <Route path="user/:id" element={<UserDetailPage />} />
          <Route path="profile" element={<ProfileRedirectPage />} />
          <Route path="about" element={<AboutPage />} />
          <Route path="401" element={<UnauthorizedPage />} />
          <Route path="403" element={<ForbiddenPage />} />
          <Route path="404" element={<NotFoundPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
