import { objectOf, type ContractOperation, type SchemaObject } from "./http-openapi-contract";
import { RENTAL_REVENUE_VIEW } from "./order-rent-basis";
import { ASSET_RENT_METHOD, ASSET_RENT_PENDING } from "./order-asset-rent";

const id: SchemaObject = { type: "string" };
const amount: SchemaObject = { type: "number", minimum: 0, multipleOf: 0.01 };
const nullableAmount = { ...amount, nullable: true };
const count: SchemaObject = { type: "integer", minimum: 1 };
const object = (fields: Record<string, SchemaObject>) => objectOf(fields, Object.keys(fields), false);
const instant: SchemaObject = { type: "string", format: "date-time" };
const assetShare = object({
  assetId: id, assetNo: { ...id, nullable: true }, weightMillis: count, amount,
  roundingCent: { type: "integer", enum: [0, 1] },
  slices: { type: "array", maxItems: 400, items: object({
    allocationId: id, startAt: instant, endAt: instant, quantity: { type: "integer", enum: [1] },
    pickupBatchId: id, returnId: id, returnKind: { type: "string", enum: ["return_receipt", "carrier_handoff", "return_disposition"] }
  }) }
});

export const ORDER_RENT_BASIS_SCHEMA = object({
  orderId: id, quoteId: id, quoteNo: id, currency: id,
  orderUpdatedAt: { type: "string", format: "date-time" },
  status: { type: "string", enum: ["available", "source_missing", "source_conflict"] },
  lineLinkStatus: { type: "string", enum: ["available", "source_missing", "source_conflict"] },
  gross: nullableAmount, net: nullableAmount,
  assetAttributions: { type: "array", maxItems: 200, items: { oneOf: [
    object({ quoteLine: count, status: { type: "string", enum: ["pending"] }, reason: { type: "string", enum: [...ASSET_RENT_PENDING] } }),
    object({ quoteLine: count, status: { type: "string", enum: ["preview"] }, method: { type: "string", enum: [ASSET_RENT_METHOD] },
      amount, feeStartAt: instant, feeEndAt: instant, assets: { type: "array", maxItems: 400, items: assetShare } })
  ] } },
  groups: { type: "array", maxItems: 200, items: object({
    targetId: id, label: { ...id, nullable: true }, gross: amount, marketing: amount, coupon: amount, membership: amount, net: amount,
    lines: { type: "array", maxItems: 200, items: object({
      quoteLine: count, itemGroupId: id, quantity: count, gross: amount, net: nullableAmount,
      originalOrderLineId: { ...id, nullable: true }
    }) }
  }) }
});

export const ORDER_RENT_BASIS_OPERATION: ContractOperation = {
  method: "get", path: "/api/rental/v1/orders/{id}/original-rent-basis", tag: "RentalCore",
  operationId: "readOriginalOrderRentBasis", summary: "按原订单查看权及资产生命周期 Pro 核对原报价租金与减免",
  permissions: [RENTAL_REVENUE_VIEW], responseSchema: "OrderRentBasis"
};
