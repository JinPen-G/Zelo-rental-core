import { objectOf, type SchemaObject, type ContractOperation } from "./http-openapi-contract";
import { COST_MANAGE, COST_CONFIRM, RECEIPT_COST_ACTIONS } from "./receipt-costs";
import { ACQUISITION_COST_VIEW } from "./acquisition-cost-basis";
import type { WorkCostRecord } from "./work-order-costs";
import { RENTAL_WORK_ORDER_TYPES, RENTAL_CURRENCY_CODES } from "./contracts";

const id: SchemaObject = { type: "string", minLength: 1, maxLength: 191 };
const instant: SchemaObject = { type: "string", format: "date-time" };
const revision: SchemaObject = { type: "integer", minimum: 1, maximum: 2_000_000_000 };
const expectedRevision = { ...revision, minimum: 0 };
const amount: SchemaObject = { type: "number", minimum: 0, maximum: 1_000_000_000, multipleOf: 0.01 };
const action: SchemaObject = { type: "string", enum: [...RECEIPT_COST_ACTIONS] };
const operationId: SchemaObject = { type: "string", pattern: "^[A-Za-z0-9_-]{1,128}$" };
const text = (maxLength: number): SchemaObject => ({ type: "string", minLength: 1, maxLength, pattern: "\\S" });
const obj = (fields: Record<string, SchemaObject>) => objectOf(fields, Object.keys(fields), false);
const source = obj({ workOrderId: id, workNo: id, type: { type: "string", enum: [...RENTAL_WORK_ORDER_TYPES] },
  assetId: { ...id, nullable: true }, itemGroupId: id, locationId: id, quantity: { type: "integer", minimum: 1 },
  reviewedAt: instant, reviewedBy: id, updatedAt: instant });
const classification = obj({ allocations: { type: "array", minItems: 1, maxItems: 2,
  items: obj({ classification: { type: "string", enum: ["capital", "expense"] }, amount }) },
  evidence: text(1000), serviceFrom: instant, serviceTo: instant });
const distribution = { ...obj({ method: { type: "string", enum: ["asset_count_v1","service_minutes_v1"] },
  targets: { type: "array", minItems: 2, maxItems: 30, items: obj({ workOrderId: id, assetId: id, locationId: id, updatedAt: instant,
    minutes: { type: "integer", minimum: 1, maximum: 10_000_000, nullable: true } }) } }), nullable: true };
const shares: SchemaObject = { type: "array", minItems: 2, maxItems: 30, items: obj({ assetId: id,
  weight: { type: "integer", minimum: 1 }, amount: { type: "number", minimum: 0 }, capital: amount, expense: amount }) };
const fields = objectOf({ distribution, currency: { type: "string", enum: [...RENTAL_CURRENCY_CODES] }, classification,
  lines: { type: "array", minItems: 1, maxItems: 30, items: obj({ issuer: text(191), document: text(191), line: text(191),
    amount, includedTax: { ...amount, nullable: true } }) } }, ["currency","classification","lines"], false);
const record: Record<keyof WorkCostRecord, SchemaObject> = { shares, id, tenantId: id, workspaceId: id, revision,
  status: { type: "string", enum: ["draft", "pending_review", "confirmed"] }, source, fields, createdBy: id, recordedBy: id, recordedAt: instant };
const saved = objectOf(record, Object.keys(record).filter(key => key !== "shares"), false);
const nullableRecord = { ...saved, nullable: true };
const command = { operationId, expectedRevision, workOrderUpdatedAt: instant, reason: text(500), confirmed: { type: "boolean", enum: [true] } as SchemaObject };
const receipt = { id, operationId, action };
export const RENTAL_WORK_ORDER_COST_SCHEMAS: Record<string, SchemaObject> = {
  WorkCostCommand: { oneOf: [obj(command), obj({ ...command, fields })], description: "save、correct须提供结算凭证行、分类、服务期间及证据，其余动作复用已保存修订。" },
  WorkCostAt: obj({ knownAt: instant, record: nullableRecord }),
  WorkCostView: obj({ timeZone: id, record: nullableRecord, historyTruncated: { type: "boolean" }, history: { type: "array", maxItems: 50,
    items: obj({ before: nullableRecord, after: saved, action, operationId, reason: text(500) }) } }),
  WorkCostReceipt: { oneOf: [obj({ status: { type: "string", enum: ["unknown"] } }),
    obj({ ...receipt, status: { type: "string", enum: ["committed"] }, revision }),
    obj({ ...receipt, status: { type: "string", enum: ["rejected"] }, expectedRevision, message: { type: "string" } })] }
};
const base = "/api/rental/v1/work-order-costs/{id}";
export const RENTAL_WORK_ORDER_COST_OPERATIONS: ContractOperation[] = [
  { method: "get", path: base + "/confirmed-at", operationId: "workOrderCostAt", summary: "按实际登记时点读取原已确认成本",
    permissions: [ACQUISITION_COST_VIEW], tag: "RentalCore", responseSchema: "WorkCostAt",
    parameters: [{ name: "knownAt", in: "query", required: true, schema: instant }] },
  { method: "get", path: base, operationId: "readWorkOrderCost", summary: "按原养护工单读取成本与近50次修订", tag: "RentalCore", permissions: [ACQUISITION_COST_VIEW], responseSchema: "WorkCostView" },
  { method: "post", path: base + "/commands/{action}", operationId: "commandWorkOrderCost", summary: "核查看权、对应办理权、权益和原工单验收事实后登记或审批成本",
    tag: "RentalCore", permissions: [COST_MANAGE, COST_CONFIRM], requestSchema: "WorkCostCommand", responseSchema: "WorkCostReceipt", parameters: [{ name: "action", in: "path", required: true, schema: action }] },
  { method: "get", path: base + "/operations/{operationId}", operationId: "readWorkOrderCostReceipt", summary: "以本人原操作键在当前受权范围核收据",
    tag: "RentalCore", permissions: [ACQUISITION_COST_VIEW], responseSchema: "WorkCostReceipt", parameters: [{ name: "action", in: "query", required: true, schema: action }] }
];
