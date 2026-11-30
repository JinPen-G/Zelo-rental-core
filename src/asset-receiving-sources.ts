/** 原登记/入库来源的只读投影；证明记录及数量，不证明采购付款、权属或真实批次余额。 */
import { z } from "zod";
import { assetProfileId } from "./asset-operating-profile";

export const STOCK_RECEIVING_READ_CODES = ["rental-core:asset:view", "rental-core:asset:manage"] as const;
export const STOCK_RECEIVING_PAGE_LIMIT = 100;
export const StockReceivingSourcesQuerySchema = z.object({
  itemGroupId: assetProfileId.optional(), locationId: assetProfileId.optional(),
  cursor: z.string().min(1).max(2048).regex(/^[A-Za-z0-9_-]+$/u).optional(),
  limit: z.union([z.number(), z.string().regex(/^[1-9]\d*$/u).transform(Number)])
    .pipe(z.number().int().min(1).max(STOCK_RECEIVING_PAGE_LIMIT)).default(50)
}).strict();
export type RentalStockReceivingSourcesQuery = z.input<typeof StockReceivingSourcesQuerySchema>;
export type RentalAssetRegistrationSource = { status: "missing" | "conflict" } | {
  status: "recorded"; sourceType: "asset_onboarding"; eventId: string; assetId: string;
  assetNoAtRegistration: string; recordedAt: string; quantity: 1;
  /** 原事件没有这两个历史字段，不以当前资产资料补齐。 */
  itemGroupIdAtRegistration: null; locationIdAtRegistration: null;
};
export interface RentalStockReceivingSource {
  sourceType: "stock_receive"; entryId: string; operationId: string; recordedAt: string;
  itemGroupId: string; locationId: string; receivedQuantity: number; onHandBefore: number; onHandAfter: number;
  batchLabel: string | null; sourceDocumentNo: string | null;
  /** 名称仅作当前导航标签，不能解释为原接收时名称或真实批次身份。 */
  currentItemGroupName: string; currentLocationName: string;
}
export interface RentalStockReceivingSourcesView {
  observedAt: string; recordedThrough: string; timeZone: string;
  filters: { itemGroupId: string | null; locationId: string | null };
  granularity: "item_group_location"; rows: RentalStockReceivingSource[]; nextCursor: string | null;
}
