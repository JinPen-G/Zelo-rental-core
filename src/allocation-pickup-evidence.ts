import { ConflictException } from "@nestjs/common";
import { z } from "zod";
import type { RentalAllocation, RentalAllocationPickupReceipt } from "./contracts";
import { assetProfileId } from "./asset-operating-profile";

export const allocationPickupReceiptSchema = z.object({
  batchId: assetProfileId,
  basis: z.enum(["direct_handover", "inspection", "carrier_signature", "exchange"]),
  pickedUpAt: z.string().datetime({ offset: true }), recordedAt: z.string().datetime({ offset: true }),
  sourceAllocationId: assetProfileId, orderLineId: assetProfileId, quantity: z.number().int().positive()
}).strict().refine(value => Date.parse(value.pickedUpAt) <= Date.parse(value.recordedAt), "领取时间晚于登记时间");

/** Only called within the original handover/exchange transaction. Partial-return
 * splits retain the original source id and quantity, never create a new pickup. */
export function stampAllocationPickup(row: RentalAllocation,
  evidence: Pick<RentalAllocationPickupReceipt, "batchId" | "basis" | "pickedUpAt" | "recordedAt">): void {
  const parsed = allocationPickupReceiptSchema.safeParse({ ...evidence,
    sourceAllocationId: row.id, orderLineId: row.orderLineId, quantity: row.quantity });
  if (!parsed.success || row.metadata?.pickupReceipt || row.metadata?.returnReceipt) {
    throw new ConflictException("领取原依据无效或已存在，不能覆盖原交付记录");
  }
  row.metadata = { source: "manual", protected: true, assignedAt: evidence.recordedAt,
    ...row.metadata, pickupReceipt: parsed.data };
}
