/** 单件资产的原分配和检查来源；检查登记时间不冒充实物交接时间。 */
import { z } from "zod";
import { assetProfileId } from "./asset-operating-profile";
import type { RentalAllocationPickupReceipt } from "./contracts";

export const AssetRentalLineageQuerySchema = z.object({ after: assetProfileId.optional() }).strict();
export type RentalAssetRentalLineageQuery = z.infer<typeof AssetRentalLineageQuerySchema>;
export const ASSET_LINEAGE_PAGE_SIZE = 20;
/** 客户实际持有区间，供后续核对计租范围。开放区间不估算结束时间。 */
export type RentalAssetPossession =
  | { status: "missing" | "conflict"; startAt: null; endAt: null; endSource: null }
  | { status: "open"; startAt: string; endAt: null; endSource: null }
  | { status: "closed"; startAt: string; endAt: string;
      endSource: { kind: "return_receipt" | "carrier_handoff"; id: string } };
export interface RentalAssetRentalLineageAllocation {
  id: string; orderLineId: string; itemGroupId: string | null; assetNo: string | null;
  quantity: 1; status: string; current: boolean; assignedAt: string | null; exchangeId: string | null;
  pickupReceipt: RentalAllocationPickupReceipt | null;
  returnReceipt: { batchId: string; returnedAt: string; sourceAllocationId: string; orderLineId: string; quantity: 1 } | null;
  possession: RentalAssetPossession;
}
export interface RentalAssetRentalLineageOrder {
  orderId: string; orderNo: string;
  /** 订单约定时间与承运签收起租依据均为订单级，不能推给每条分配。 */
  plannedStartAt: string; plannedEndAt: string; carrierRentalStartAt: string | null;
  allocations: RentalAssetRentalLineageAllocation[];
  changes: Array<{ id: string; at: string; action: string;
    before: Array<{ allocationId: string; status: string }>; after: Array<{ allocationId: string; status: string }> }>;
  inspections: Array<{ id: string; revision: number; stage: "pickup" | "return"; recordedAt: string;
    exchangeId: string | null; allocations: Array<{ allocationId: string; quantity: 1 }> }>;
  /** 有原检查但没有这件资产的明确绑定时，不把整单检查自动分配给它。 */
  unboundInspectionCount: number;
}
export interface RentalAssetRentalLineageView {
  assetId: string; after: string | null; nextAfter: string | null; orders: RentalAssetRentalLineageOrder[];
}
