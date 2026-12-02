/** Rental商品与资产贡献复用原表单、卡片和库存作业，宿主供给当前会话。 */
import type { CoreAdminContribution } from "@rental-os/core-contracts";
import type { CoreRouteComponent } from "@rental-os/platform-admin/core";
import { CatalogPage } from "./CatalogPage";
import { AssetWorkspacePage } from "./AssetWorkspacePage";
import { AssetSchedulePage } from "./AssetSchedulePage";
import { AssetDetailPage } from "./AssetDetailPage";
import { AssetAcquisitionsPage } from "./AssetAcquisitionsPage";
import { FixedCompositionsPage } from "./FixedCompositionsPage";
import { OperatingLotsPage } from "./OperatingLotsPage";
import { AssetTransfersPage } from "./AssetTransfersPage";
import { AssetControlsPage } from "./AssetControlsPage";
import type { RentalCatalogPageContext } from "./page-context";
import { RENTAL_CATALOG_CORE_ID, RENTAL_CATALOG_PAGES } from "./pages";
export * from "./client";
export * from "./page-context";
export * from "./pages";
export * from "./listCapabilities";
export { CatalogPage } from "./CatalogPage";
export { AssetWorkspacePage } from "./AssetWorkspacePage";
export { AssetDetailPage } from "./AssetDetailPage";
export { ItemGroupPhoto } from "./ItemGroupPhoto";
export { StockOperationsPanel } from "./StockOperationsPanel";
export { CatalogCardMedia } from "./CatalogCardMedia";
export { catalogCards } from "./catalogCards";
export { assetCards, stockCards } from "./assetCards";
export { catalogAttributeText } from "./catalogAttributeText";
export function createRentalCatalogAdminContribution(
  implementationVersion: string,
  usePageContext: () => RentalCatalogPageContext,
): CoreAdminContribution<CoreRouteComponent> {
  const Catalog: CoreRouteComponent = () => <CatalogPage {...usePageContext()} />;
  const Assets: CoreRouteComponent = () => <AssetWorkspacePage {...usePageContext()} />;
  const Schedule: CoreRouteComponent = () => <AssetSchedulePage {...usePageContext()} />;
  const Detail: CoreRouteComponent = () => <AssetDetailPage {...usePageContext()} />;
  const Acquisitions: CoreRouteComponent = () => <AssetAcquisitionsPage {...usePageContext()} />;
  const Compositions: CoreRouteComponent = () => <FixedCompositionsPage {...usePageContext()} />;
  const Lots: CoreRouteComponent = () => <OperatingLotsPage {...usePageContext()} />;
  const Transfers: CoreRouteComponent = () => <AssetTransfersPage {...usePageContext()} />;
  const Controls: CoreRouteComponent = () => <AssetControlsPage {...usePageContext()} />;
  return {
    coreId: RENTAL_CATALOG_CORE_ID,
    implementationVersion,
    pages: [
      { ...RENTAL_CATALOG_PAGES.catalog, component: Catalog },
      { ...RENTAL_CATALOG_PAGES.assets, component: Assets },
      { ...RENTAL_CATALOG_PAGES.schedule, component: Schedule },
      { ...RENTAL_CATALOG_PAGES.assetDetail, component: Detail },
      { ...RENTAL_CATALOG_PAGES.acquisitions, component: Acquisitions },
      { ...RENTAL_CATALOG_PAGES.acquisitionDetail, component: Acquisitions },
      { ...RENTAL_CATALOG_PAGES.operatingLots, component: Lots },
      { ...RENTAL_CATALOG_PAGES.operatingLotDetail, component: Lots },
      { ...RENTAL_CATALOG_PAGES.fixedCompositions, component: Compositions },
      { ...RENTAL_CATALOG_PAGES.fixedCompositionDetail, component: Compositions },
      { ...RENTAL_CATALOG_PAGES.transfers, component: Transfers },
      { ...RENTAL_CATALOG_PAGES.controls, component: Controls },
    ],
  };
}
