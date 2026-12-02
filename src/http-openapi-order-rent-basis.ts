import { objectOf, type ContractOperation, type SchemaObject } from "./http-openapi-contract";
import { RENTAL_REVENUE_VIEW } from "./order-rent-basis";

const id: SchemaObject = { type: "string" };
const amount: SchemaObject = { type: "number", minimum: 0, multipleOf: 0.01 };
const nullableAmount = { ...amount, nullable: true };
const count: SchemaObject = { type: "integer", minimum: 1 };
const object = (fields: Record<string, SchemaObject>) => objectOf(fields, Object.keys(fields), false);

export const ORDER_RENT_BASIS_SCHEMA = object({
  orderId: id, quoteId: id, quoteNo: id, currency: id,
  orderUpdatedAt: { type: "string", format: "date-time" },
  status: { type: "string", enum: ["available", "source_missing", "source_conflict"] },
  lineLinkStatus: { type: "string", enum: ["available", "source_missing", "source_conflict"] },
  gross: nullableAmount, net: nullableAmount,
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
