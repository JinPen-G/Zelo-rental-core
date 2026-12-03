import { objectOf, type ContractOperation, type SchemaObject } from "./http-openapi-contract";
import { RENTAL_REVENUE_VIEW } from "./order-rent-basis";
import { ASSET_RENT_METHOD, ASSET_RENT_PENDING } from "./order-asset-rent";
import { RENTAL_REVENUE_CONFIRM } from "./order-rent-confirmation";
import { RENT_CASH_FINANCE_READ, RENT_CASH_PENDING } from "./confirmed-rent-cash";
import { RENT_CASH_ENTRY_LIMIT, RENT_CASH_TARGET_LIMIT, RENT_CASH_RECONCILE } from "./rent-cash-reconciliation";
import { EXCHANGE_ATTRIBUTION_PENDING, EXCHANGE_RENT_METHOD } from "./exchange-rent-attribution";
import { EXTENSION_RENT_METHOD, EXTENSION_RENT_PENDING } from "./extension-rent-attribution";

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
const cashAction: SchemaObject = { type: "string", enum: ["initiate", "append", "refund"] };
const cashSigned: SchemaObject = { type: "number", multipleOf: 0.01 };
const cashAsset = object({ assetId: id, assetNo: { ...id, nullable: true }, collected: amount, refunded: amount, net: cashSigned });
const cashEvent = { id, action: cashAction, amount, at: instant };
const cashTarget = object({ kind: { type: "string", enum: ["exchange", "extension"] }, id });
const optionalTarget = (fields: Record<string, SchemaObject>) => objectOf(fields, Object.keys(fields).filter(key => key !== "target"), false);
const entryHeader = { id, sequence: { ...count, maximum: RENT_CASH_ENTRY_LIMIT }, actorId: id, operationId: operation,
  quoteLine: count, target: cashTarget, eventId: id, amount, reason, recordedAt: instant };
const allocate: SchemaObject = { type: "string", enum: ["allocate"] }, reverse: SchemaObject = { type: "string", enum: ["reverse"] };
const evidence: SchemaObject = { type: "string", minLength: 1, maxLength: 191 };
const sheet = object({
  canAllocate: { type: "boolean" }, canReverse: { type: "boolean" },
  entries: { type: "array", maxItems: RENT_CASH_ENTRY_LIMIT, items: { oneOf: [
    optionalTarget({ ...entryHeader, kind: allocate, evidence, action: cashAction, eventAt: instant, eventAmount: amount }),
    optionalTarget({ ...entryHeader, kind: reverse, allocationId: id })
  ] } },
  events: { type: "array", maxItems: 200, items: object({ ...cashEvent, remaining: amount }) },
  lines: { type: "array", maxItems: RENT_CASH_TARGET_LIMIT, items: optionalTarget({ quoteLine: count, target: cashTarget,
    amount: cashSigned, collected: amount, refunded: amount, collectable: amount, refundable: amount,
    assets: { type: "array", maxItems: 400, items: cashAsset } }) }
});
const cashCommandHeader = { operationId: operation, orderUpdatedAt: instant,
  expectedSequence: { type: "integer", minimum: 0, maximum: RENT_CASH_ENTRY_LIMIT } as SchemaObject, reason };
ORDER_RENT_CONFIRMATION_SCHEMAS.RentCashCommand = { oneOf: [
  optionalTarget({ ...cashCommandHeader, kind: allocate, eventId: id, quoteLine: count, target: cashTarget, amount: { ...amount, minimum: 0.01 }, evidence }),
  object({ ...cashCommandHeader, kind: reverse, allocationId: id })
] };
const cashReceiptHeader = { orderId: id, operationId: operation, kind: { type: "string", enum: ["allocate", "reverse"] } as SchemaObject };
ORDER_RENT_CONFIRMATION_SCHEMAS.RentCashReceipt = { oneOf: [
  object({ status: { type: "string", enum: ["unknown"] } }),
  object({ ...cashReceiptHeader, status: { type: "string", enum: ["committed"] }, entryId: id }),
  object({ ...cashReceiptHeader, status: { type: "string", enum: ["rejected"] }, message: reason })
] };
const cashHeader = {
  orderId: id, currency: id, orderUpdatedAt: instant, observedAt: instant,
  sources: { type: "array", maxItems: 200, items: object(cashEvent) } as SchemaObject
};
ORDER_RENT_CONFIRMATION_SCHEMAS.ConfirmedRentCash = { oneOf: [
  objectOf({ ...cashHeader, status: { type: "string", enum: ["pending"] },
    reason: { type: "string", enum: [...RENT_CASH_PENDING] }, totals: { ...cashTotals, nullable: true }, reconciliation: sheet },
    [...Object.keys(cashHeader), "status", "reason", "totals"], false),
  object({ ...cashHeader, status: { type: "string", enum: ["attributed"] }, quoteId: id, quoteLine: count, totals: cashTotals,
    assets: { type: "array", maxItems: 400, items: cashAsset } })
] };
const exchangeHeader = { exchangeId: id, orderLineId: id, quoteLine: count };
const signedAmount: SchemaObject = { type: "number", multipleOf: 0.01 };
ORDER_RENT_CONFIRMATION_SCHEMAS.OrderExchangeRentAdjustments = object({
  orderId: id, currency: id, orderUpdatedAt: instant,
  adjustments: { type: "array", maxItems: 100, items: { oneOf: [
    object({ ...exchangeHeader, status: { type: "string", enum: ["unresolved"] },
      reason: { type: "string", enum: ["original_basis_unverified", "applied_charge_unverified", "mixed_review_unallocated"] } }),
    object({ ...exchangeHeader, status: { type: "string", enum: ["awaiting_review", "not_posted"] } }),
    object({ ...exchangeHeader, status: { type: "string", enum: ["posted"] },
      rentalDelta: signedAmount, serviceDelta: signedAmount, totalDelta: signedAmount,
      chargeCode: { ...id, nullable: true }, reviewId: { ...id, nullable: true }, appliedAt: instant, recordedAt: instant })
  ] } }
});
const exchangeSource = object({
  exchangeId: id, orderLineId: id, status: { type: "string", enum: ["posted"] },
  rentalDelta: signedAmount, serviceDelta: signedAmount, totalDelta: signedAmount,
  chargeCode: { ...id, nullable: true }, reviewId: { ...id, nullable: true },
  appliedAt: instant, recordedAt: instant, feeStartAt: instant, feeEndAt: instant, sourceDigest: token
});
const signedShare = { ...assetShare, properties: { ...assetShare.properties, amount: signedAmount } };
const exchangeAttributionHeader = { orderId: id, orderUpdatedAt: instant, exchangeId: id, quoteLine: count, currency: id };
ORDER_RENT_CONFIRMATION_SCHEMAS.ExchangeRentAttributionPreview = { oneOf: [
  object({ ...exchangeAttributionHeader, status: { type: "string", enum: ["pending"] },
    reason: { type: "string", enum: [...EXCHANGE_ATTRIBUTION_PENDING] } }),
  object({ ...exchangeAttributionHeader, status: { type: "string", enum: ["awaiting_review", "not_posted", "not_required"] } }),
  object({ ...exchangeAttributionHeader, status: { type: "string", enum: ["preview"] },
    method: { type: "string", enum: [EXCHANGE_RENT_METHOD] }, previewToken: token, source: exchangeSource,
    rentalDelta: signedAmount, assets: { type: "array", minItems: 1, maxItems: 400, items: signedShare } })
] };
ORDER_RENT_CONFIRMATION_SCHEMAS.ConfirmedExchangeRentAttributions = { type: "array", maxItems: 100, items: object({
  ...exchangeAttributionHeader, quoteId: id, orderLineId: id, method: { type: "string", enum: [EXCHANGE_RENT_METHOD] },
  previewToken: token, sourceDigest: token, rentalDelta: signedAmount, serviceDelta: signedAmount, totalDelta: signedAmount,
  chargeCode: { ...id, nullable: true }, reviewId: { ...id, nullable: true },
  feeStartAt: instant, feeEndAt: instant, appliedAt: instant, feeRecordedAt: instant,
  assets: { type: "array", minItems: 1, maxItems: 400, items: signedShare }, recordedAt: instant, actorId: id, operationId: operation, reason
}) };
ORDER_RENT_CONFIRMATION_SCHEMAS.ConfirmExchangeRentInput = object({ previewToken: token, operationId: operation, reason,
  confirmed: { type: "boolean", enum: [true] } });
ORDER_RENT_CONFIRMATION_SCHEMAS.ExchangeRentReceipt = { oneOf: [
  object({ status: { type: "string", enum: ["unknown"] } }),
  object({ status: { type: "string", enum: ["committed"] }, orderId: id, exchangeId: id, operationId: operation, previewToken: token }),
  object({ status: { type: "string", enum: ["rejected"] }, orderId: id, exchangeId: id, operationId: operation, message: reason })
] };
const confirmation = "/api/rental/v1/orders/{id}/original-rent-attribution";
const extensionSource = object({
  extensionId: id, sequence: count, mode: { type: "string", enum: ["incremental", "original_total"] },
  feeStartAt: instant, feeEndAt: instant, effectiveAt: instant, feeRecordedAt: instant,
  rentalDelta: signedAmount, serviceDelta: signedAmount, fulfillmentDelta: signedAmount, totalDelta: signedAmount,
  chargeCodes: { type: "array", maxItems: 1000, items: id },
  lines: { type: "array", maxItems: 200, items: object({ quoteLine: count, orderLineId: id,
    amount: { ...signedAmount, nullable: true }, timeBased: { type: "boolean" } }) }
});
const extensionHeader = { orderId: id, orderUpdatedAt: instant, extensionId: id, currency: id };
const extensionLines: SchemaObject = { type: "array", minItems: 1, maxItems: 200, items: object({
  quoteLine: count, orderLineId: id, amount: signedAmount,
  assets: { type: "array", minItems: 1, maxItems: 400, items: signedShare }
}) };
ORDER_RENT_CONFIRMATION_SCHEMAS.OrderExtensionRentSources = object({ orderId: id, orderUpdatedAt: instant, currency: id,
  extensions: { type: "array", maxItems: 100, items: { oneOf: [
    object({ extensionId: id, sequence: count, status: { type: "string", enum: ["inactive"] },
      originalStatus: { type: "string", enum: ["pending_payment", "cancelled", "expired"] } }),
    object({ extensionId: id, sequence: count, status: { type: "string", enum: ["pending"] },
      reason: { type: "string", enum: [...EXTENSION_RENT_PENDING] } }),
    object({ extensionId: id, sequence: count, status: { type: "string", enum: ["awaiting_review", "not_posted"] } }),
    object({ extensionId: id, sequence: count, status: { type: "string", enum: ["available"] }, source: extensionSource })
  ] } }
});
ORDER_RENT_CONFIRMATION_SCHEMAS.ExtensionRentAttributionPreview = { oneOf: [
  object({ ...extensionHeader, status: { type: "string", enum: ["pending"] }, reason: { type: "string", enum: [...EXTENSION_RENT_PENDING] } }),
  object({ ...extensionHeader, status: { type: "string", enum: ["inactive", "awaiting_review", "not_posted", "not_required"] } }),
  object({ ...extensionHeader, status: { type: "string", enum: ["preview"] }, method: { type: "string", enum: [EXTENSION_RENT_METHOD] },
    previewToken: token, sourceDigest: token, source: extensionSource, lines: extensionLines })
] };
ORDER_RENT_CONFIRMATION_SCHEMAS.ConfirmedExtensionRentAttributions = { type: "array", maxItems: 100, items: object({
  orderId: id, quoteId: id, orderUpdatedAt: instant, currency: id, method: { type: "string", enum: [EXTENSION_RENT_METHOD] },
  previewToken: token, sourceDigest: token, source: extensionSource, lines: extensionLines, recordedAt: instant, actorId: id, operationId: operation, reason
}) };
ORDER_RENT_CONFIRMATION_SCHEMAS.ConfirmExtensionRentInput = ORDER_RENT_CONFIRMATION_SCHEMAS.ConfirmExchangeRentInput;
ORDER_RENT_CONFIRMATION_SCHEMAS.ExtensionRentReceipt = { oneOf: [
  object({ status: { type: "string", enum: ["unknown"] } }),
  object({ status: { type: "string", enum: ["committed"] }, orderId: id, extensionId: id, operationId: operation, previewToken: token }),
  object({ status: { type: "string", enum: ["rejected"] }, orderId: id, extensionId: id, operationId: operation, message: reason })
] };
export const ORDER_RENT_CONFIRMATION_OPERATIONS: ContractOperation[] = [
  { method: "get", path: confirmation + "/extension-attributions/sources", tag: "RentalCore", operationId: "originalExtensionRentSources",
    summary: "核对原续租生效、净租金分项及实际费用账，待审核减不提前扣减", permissions: [RENTAL_REVENUE_VIEW], responseSchema: "OrderExtensionRentSources" },
  { method: "get", path: confirmation + "/extension-attributions", tag: "RentalCore", operationId: "confirmedExtensionRentAttributions",
    summary: "按当前原订单和资产范围读取已确认续租归属", permissions: [RENTAL_REVENUE_VIEW], responseSchema: "ConfirmedExtensionRentAttributions" },
  { method: "get", path: confirmation + "/extension-attributions/{extensionId}/preview", tag: "RentalCore", operationId: "previewExtensionRentAttribution",
    summary: "按原续租费用期间与完整实际区间准备逐件归属", permissions: [RENTAL_REVENUE_VIEW], responseSchema: "ExtensionRentAttributionPreview" },
  { method: "post", path: confirmation + "/extension-attributions/{extensionId}/confirm", tag: "RentalCore", operationId: "confirmExtensionRentAttribution",
    summary: "原事务复核并冻结续租净租金、实际权重及尾差，非租金单列", permissions: [RENTAL_REVENUE_CONFIRM], requestSchema: "ConfirmExtensionRentInput", responseSchema: "ExtensionRentReceipt" },
  { method: "get", path: confirmation + "/extension-attributions/operations/{operationId}", tag: "RentalCore", operationId: "extensionRentAttributionReceipt",
    summary: "独立于 Pro 开通核本人原续租归属收据，保留当前对象授权", permissions: [RENTAL_REVENUE_VIEW], responseSchema: "ExtensionRentReceipt" },
  { method: "get", path: confirmation + "/exchange-attributions", tag: "RentalCore", operationId: "confirmedExchangeRentAttributions",
    summary: "按当前订单和资产范围读取已确认的换货费用归属", permissions: [RENTAL_REVENUE_VIEW], responseSchema: "ConfirmedExchangeRentAttributions" },
  { method: "get", path: confirmation + "/exchange-attributions/{exchangeId}/preview", tag: "RentalCore", operationId: "previewExchangeRentAttribution",
    summary: "按原已入账租金差额和实际计租区间准备逐件追加归属", permissions: [RENTAL_REVENUE_VIEW], responseSchema: "ExchangeRentAttributionPreview" },
  { method: "post", path: confirmation + "/exchange-attributions/{exchangeId}/confirm", tag: "RentalCore", operationId: "confirmExchangeRentAttribution",
    summary: "原事务核对预览并冻结换货费用的逐件追加归属", permissions: [RENTAL_REVENUE_CONFIRM], requestSchema: "ConfirmExchangeRentInput", responseSchema: "ExchangeRentReceipt" },
  { method: "get", path: confirmation + "/exchange-attributions/operations/{operationId}", tag: "RentalCore", operationId: "exchangeRentAttributionReceipt",
    summary: "独立于 Pro 开通核本人原换货归属收据，保留当前对象授权", permissions: [RENTAL_REVENUE_VIEW], responseSchema: "ExchangeRentReceipt" },
  { method: "get", path: confirmation + "/exchange-adjustments", tag: "RentalCore", operationId: "originalExchangeRentAdjustments",
    summary: "沿已确认原租金行核对原换货已生效费用、已入账核减及待核依据",
    permissions: [RENTAL_REVENUE_VIEW], responseSchema: "OrderExchangeRentAdjustments" },
  { method: "get", path: confirmation + "/cash", tag: "RentalCore", operationId: "confirmedOriginalRentCash",
    summary: "沿原实收、实退与已确认权重核对租金现金归属", permissions: [...RENT_CASH_FINANCE_READ], responseSchema: "ConfirmedRentCash" },
  { method: "post", path: confirmation + "/cash/commands", tag: "RentalCore", operationId: "reconcileOriginalRentCash",
    summary: "按原财务流水和确认租金行记录现金归属或追加撤销", permissions: [RENT_CASH_RECONCILE],
    requestSchema: "RentCashCommand", responseSchema: "RentCashReceipt" },
  { method: "get", path: confirmation + "/cash/operations/{operationId}", tag: "RentalCore", operationId: "rentCashReconciliationReceipt",
    summary: "按当前财务、订单和资产授权读取本人原现金归属收据", permissions: [...RENT_CASH_FINANCE_READ], responseSchema: "RentCashReceipt" },
  { method: "get", path: confirmation, tag: "RentalCore", operationId: "confirmedOriginalRent",
    summary: "按当前授权读取已确认的原租金分摊", permissions: [RENTAL_REVENUE_VIEW], responseSchema: "ConfirmedRent" },
  { method: "post", path: confirmation + "/confirm", tag: "RentalCore", operationId: "confirmOriginalRent",
    summary: "在原订单事务核对预览版本并确认逐件归集", permissions: [RENTAL_REVENUE_CONFIRM],
    requestSchema: "ConfirmRentInput", responseSchema: "RentConfirmationReceipt" },
  { method: "get", path: confirmation + "/operations/{operationId}", tag: "RentalCore", operationId: "rentConfirmationReceipt",
    summary: "按当前授权核本人原租金确认收据", permissions: [RENTAL_REVENUE_VIEW], responseSchema: "RentConfirmationReceipt" }
];
