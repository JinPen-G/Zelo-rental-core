import { objectOf, type ContractOperation, type SchemaObject } from "./http-openapi-contract";
import { RENTAL_REVENUE_VIEW } from "./order-rent-basis";
import { ASSET_RENT_METHOD, ASSET_RENT_PENDING } from "./order-asset-rent";
import { RENTAL_REVENUE_CONFIRM } from "./order-rent-confirmation";
import { RENT_CASH_FINANCE_READ, RENT_CASH_PENDING } from "./confirmed-rent-cash";

const id: SchemaObject = { type: "string" };
const amount: SchemaObject = { type: "number", minimum: 0, multipleOf: 0.01 };
const nullableAmount = { ...amount, nullable: true };
const count: SchemaObject = { type: "integer", minimum: 1 };
const object = (fields: Record<string, SchemaObject>) => objectOf(fields, Object.keys(fields), false);
const instant: SchemaObject = { type: "string", format: "date-time" };
const token: SchemaObject = { type: "string", pattern: "^[0-9a-f]{64}$" };
const operation: SchemaObject = { type: "string", pattern: "^[A-Za-z0-9_-]{1,128}$" };
const reason: SchemaObject = { type: "string", minLength: 1, maxLength: 500 };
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
  previewTokens: { type: "object", additionalProperties: token },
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

export const ORDER_RENT_CONFIRMATION_SCHEMAS: Record<string, SchemaObject> = {
  ConfirmRentInput: object({ quoteLine: count, previewToken: token, operationId: operation, reason, confirmed: { type: "boolean", enum: [true] } }),
  ConfirmedRent: { type: "array", maxItems: 200, items: object({
    orderId: id, orderLineId: id, quoteId: id, quoteLine: count, currency: id, orderUpdatedAt: instant, previewToken: token,
    method: { type: "string", enum: [ASSET_RENT_METHOD] }, amount, feeStartAt: instant, feeEndAt: instant,
    assets: { type: "array", maxItems: 400, items: assetShare }, actorId: id, reason, recordedAt: instant
  }) },
  RentConfirmationReceipt: { oneOf: [
    object({ status: { type: "string", enum: ["unknown"] } }),
    object({ status: { type: "string", enum: ["committed"] }, orderId: id, quoteLine: count, operationId: operation, previewToken: token }),
    object({ status: { type: "string", enum: ["rejected"] }, orderId: id, quoteLine: count, operationId: operation, message: reason })
  ] }
};
const cashTotals = object({ collected: amount, refunded: amount, net: { type: "number", multipleOf: 0.01 } });
const cashHeader = {
  orderId: id, currency: id, orderUpdatedAt: instant, observedAt: instant,
  sources: { type: "array", maxItems: 200, items: object({
    id, action: { type: "string", enum: ["initiate", "append", "refund"] }, amount, at: instant
  }) } as SchemaObject
};
ORDER_RENT_CONFIRMATION_SCHEMAS.ConfirmedRentCash = { oneOf: [
  object({ ...cashHeader, status: { type: "string", enum: ["pending"] },
    reason: { type: "string", enum: [...RENT_CASH_PENDING] }, totals: { ...cashTotals, nullable: true } }),
  object({ ...cashHeader, status: { type: "string", enum: ["attributed"] }, quoteId: id, quoteLine: count, totals: cashTotals,
    assets: { type: "array", maxItems: 400, items: object({
      assetId: id, assetNo: { ...id, nullable: true }, collected: amount, refunded: amount, net: amount
    }) } })
] };
const confirmation = "/api/rental/v1/orders/{id}/original-rent-attribution";
export const ORDER_RENT_CONFIRMATION_OPERATIONS: ContractOperation[] = [
  { method: "get", path: confirmation + "/cash", tag: "RentalCore", operationId: "confirmedOriginalRentCash",
    summary: "沿原实收、实退与已确认权重核对租金现金归属", permissions: [...RENT_CASH_FINANCE_READ], responseSchema: "ConfirmedRentCash" },
  { method: "get", path: confirmation, tag: "RentalCore", operationId: "confirmedOriginalRent",
    summary: "按当前授权读取已确认的原租金分摊", permissions: [RENTAL_REVENUE_VIEW], responseSchema: "ConfirmedRent" },
  { method: "post", path: confirmation + "/confirm", tag: "RentalCore", operationId: "confirmOriginalRent",
    summary: "在原订单事务核对预览版本并确认逐件归集", permissions: [RENTAL_REVENUE_CONFIRM],
    requestSchema: "ConfirmRentInput", responseSchema: "RentConfirmationReceipt" },
  { method: "get", path: confirmation + "/operations/{operationId}", tag: "RentalCore", operationId: "rentConfirmationReceipt",
    summary: "按当前授权核本人原租金确认收据", permissions: [RENTAL_REVENUE_VIEW], responseSchema: "RentConfirmationReceipt" }
];
