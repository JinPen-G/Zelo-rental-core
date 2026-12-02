/** 商品目录和资产工作区共用原导航身份、品类术语与权限声明。 */
import { rentalLegacyPermission, rentalPagePermissions } from "@rental-os/rental-core/permissions";
import type { CorePageDescriptor, CorePageLocation } from "@rental-os/core-contracts";
import { RENTAL_WORK_ORDER_PAGES } from "../work-orders/pages";
export { resolveTenantNavigationLabels, applyTenantNavigationLabels } from "./navigation-terminology";
export const RENTAL_CATALOG_CORE_ID = "rental";
export const RENTAL_CATALOG_LEGACY_PERMISSIONS = {
  catalog: { view: rentalLegacyPermission("catalog", "view"), manage: rentalLegacyPermission("catalog", "manage") },
  asset: { view: rentalLegacyPermission("asset", "view"), manage: rentalLegacyPermission("asset", "manage") },
} as const;
export const RENTAL_CATALOG_PAGES = {
  catalog: {
    id: "item-groups",
    path: "/item-groups",
    title: { default: "商品目录", translations: { "en-US": "Catalog" } },
    permissions: rentalPagePermissions("item-groups"),
    menu: {
      group: RENTAL_WORK_ORDER_PAGES.workOrders.menu.group,
      order: RENTAL_WORK_ORDER_PAGES.workOrders.menu.order - 30,
    },
  },
  assets: {
    id: "assets",
    path: "/assets",
    title: { default: "资产与库存", translations: { "en-US": "Assets & stock" } },
    permissions: rentalPagePermissions("assets"),
    menu: {
      group: RENTAL_WORK_ORDER_PAGES.workOrders.menu.group,
      order: RENTAL_WORK_ORDER_PAGES.workOrders.menu.order - 10,
    },
  },
  schedule: {
    id: "asset-schedule",
    path: "/asset-schedule",
    title: { default: "资产排班", translations: { "en-US": "Asset schedule" } },
    permissions: rentalPagePermissions("asset-schedule"),
    menu: { group: RENTAL_WORK_ORDER_PAGES.workOrders.menu.group, order: RENTAL_WORK_ORDER_PAGES.workOrders.menu.order - 5 },
  },
  assetDetail: {
    id: "asset-detail",
    path: "/assets/:assetId",
    title: { default: "资产详情", translations: { "en-US": "Asset details" } },
    parent: "assets",
    permissions: rentalPagePermissions("asset-detail"),
  },
  acquisitions: {
    id: "asset-acquisitions", path: "/asset-acquisitions",
    title: { default: "取得凭证", translations: { "en-US": "Asset acquisitions" } },
    permissions: rentalPagePermissions("asset-acquisitions"),
    menu: { group: RENTAL_WORK_ORDER_PAGES.workOrders.menu.group, order: RENTAL_WORK_ORDER_PAGES.workOrders.menu.order - 1 },
  },
  acquisitionDetail: {
    id: "asset-acquisition-detail", path: "/asset-acquisitions/:acquisitionId", parent: "asset-acquisitions",
    title: { default: "取得凭证详情", translations: { "en-US": "Acquisition details" } },
    permissions: rentalPagePermissions("asset-acquisition-detail"),
  },
  transfers: {
    id: "asset-transfers", path: "/asset-transfers",
    title: { default: "车辆调拨", translations: { "en-US": "Asset transfers" } },
    permissions: rentalPagePermissions("asset-transfers"),
    menu: { group: RENTAL_WORK_ORDER_PAGES.workOrders.menu.group, order: RENTAL_WORK_ORDER_PAGES.workOrders.menu.order - 2 },
  },
  operatingLots: {
    id: "operating-lots", path: "/operating-lots", title: { default: "经营批次", translations: { "en-US": "Operating lots" } },
    permissions: rentalPagePermissions("operating-lots"), menu: { group: RENTAL_WORK_ORDER_PAGES.workOrders.menu.group, order: RENTAL_WORK_ORDER_PAGES.workOrders.menu.order - .5 },
  },
  operatingLotDetail: {
    id: "operating-lot-detail", path: "/operating-lots/:lotId", parent: "operating-lots",
    title: { default: "经营批次详情", translations: { "en-US": "Operating lot details" } }, permissions: rentalPagePermissions("operating-lot-detail"),
  },
  fixedCompositions: {
    id: "fixed-compositions", path: "/fixed-compositions", title: { default: "固定组合", translations: { "en-US": "Fixed compositions" } },
    permissions: rentalPagePermissions("fixed-compositions"), menu: { group: RENTAL_WORK_ORDER_PAGES.workOrders.menu.group, order: RENTAL_WORK_ORDER_PAGES.workOrders.menu.order - .25 },
  },
  fixedCompositionDetail: {
    id: "fixed-composition-detail", path: "/fixed-compositions/:compositionId", parent: "fixed-compositions",
    title: { default: "固定组合详情", translations: { "en-US": "Fixed composition details" } }, permissions: rentalPagePermissions("fixed-composition-detail"),
  },
  controls: {
    id: "asset-controls", path: "/asset-controls",
    title: { default: "人工管控中心", translations: { "en-US": "Asset controls" } },
    permissions: rentalPagePermissions("asset-controls"),
    menu: { group: RENTAL_WORK_ORDER_PAGES.workOrders.menu.group, order: RENTAL_WORK_ORDER_PAGES.workOrders.menu.order - 3 },
  },
} satisfies Record<string, CorePageDescriptor>;

export function rentalAssetLocation(assetId?: string): CorePageLocation {
  return assetId
    ? { coreId: RENTAL_CATALOG_CORE_ID, pageId: RENTAL_CATALOG_PAGES.assetDetail.id, params: { assetId } }
    : { coreId: RENTAL_CATALOG_CORE_ID, pageId: RENTAL_CATALOG_PAGES.assets.id };
}
