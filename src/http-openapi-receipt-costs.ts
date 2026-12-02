import { objectOf, type SchemaObject, type ContractOperation } from "./http-openapi-contract";
import { COST_MANAGE, COST_CONFIRM, RECEIPT_COST_ACTIONS, type ReceiptCostRecord, type ReceiptCostSource } from "./receipt-costs";
import { ACQUISITION_COST_VIEW } from "./acquisition-cost-basis";
import { RENTAL_CURRENCY_CODES } from "./contracts";

const id: SchemaObject = { type: "string", minLength: 1, maxLength: 191 };
const uuid: SchemaObject = { type: "string", format: "uuid" };
const instant: SchemaObject = { type: "string", format: "date-time" };
const revision: SchemaObject = { type: "integer", minimum: 1, maximum: 2_000_000_000 };
const expectedRevision = { ...revision, minimum: 0 };
const amount: SchemaObject = { type: "number", minimum: 0, maximum: 1_000_000_000, multipleOf: 0.01 };
const action: SchemaObject = { type: "string", enum: [...RECEIPT_COST_ACTIONS] };
const operationId: SchemaObject = { type: "string", pattern: "^[A-Za-z0-9_-]{1,128}$" };
const text = (maxLength: number): SchemaObject => ({ type: "string", minLength: 1, maxLength, pattern: "\\S" });
const obj = (fields: Record<string, SchemaObject>) => objectOf(fields, Object.keys(fields), false);
const sourceRef = { acquisitionId: uuid, acquisitionRevision: revision, claimId: uuid };
const source: Record<keyof ReceiptCostSource, SchemaObject> = { ...sourceRef, lineId: uuid, receiptId: id,
  receiptType: { type: "string", enum: ["asset_onboarding", "stock_receive"] }, assetId: { ...id, nullable: true },
  groupId: id, locationId: id, unit: id, quantity: { type: "integer", minimum: 1, maximum: 10_000_000 }, amount,
  currency: { type: "string", enum: [...RENTAL_CURRENCY_CODES] }, receivedAt: instant, method: { type: "string", enum: ["receipt_quantity_cumulative_v1"] } };
const fields = obj({ allocations: { type: "array", minItems: 1, maxItems: 2,
  items: obj({ classification: { type: "string", enum: ["capital", "expense"] }, amount }) },
  evidence: text(1000), serviceFrom: instant, serviceTo: instant });
const record: Record<keyof ReceiptCostRecord, SchemaObject> = { id: uuid, tenantId: id, workspaceId: id, revision,
  status: { type: "string", enum: ["draft", "pending_review", "confirmed"] }, source: obj(source), fields, createdBy: id, recordedBy: id, recordedAt: instant };
const nullableRecord = { ...obj(record), nullable: true };
const command = { operationId, expectedRevision, source: obj(sourceRef), reason: text(500), confirmed: { type: "boolean", enum: [true] } as SchemaObject };
const receipt = { id: uuid, operationId, action };
export const RENTAL_RECEIPT_COST_SCHEMAS: Record<string, SchemaObject> = {
  ReceiptCostCommand: { oneOf: [obj(command), obj({ ...command, fields })], description: "save、correct须提供完整分类、服务期间及证据，其余动作复用已保存修订。" },
  ReceiptCostAt: obj({ knownAt: instant, record: nullableRecord }),
  ReceiptCostView: obj({ record: nullableRecord, historyTruncated: { type: "boolean" }, history: { type: "array", maxItems: 50,
    items: obj({ before: nullableRecord, after: obj(record), action, operationId, reason: text(500) }) } }),
  ReceiptCostReceipt: { oneOf: [obj({ status: { type: "string", enum: ["unknown"] } }),
    obj({ ...receipt, status: { type: "string", enum: ["committed"] }, revision }),
    obj({ ...receipt, status: { type: "string", enum: ["rejected"] }, expectedRevision, message: { type: "string" } })] }
};
const base = "/api/rental/v1/receipt-costs/{id}";
export const RENTAL_RECEIPT_COST_OPERATIONS: ContractOperation[] = [
  { method: "get", path: base + "/confirmed-at", operationId: "receiptCostAt", summary: "按实际登记时点读取原已确认成本",
    permissions: [ACQUISITION_COST_VIEW], tag: "RentalCore", responseSchema: "ReceiptCostAt",
    parameters: [{ name: "knownAt", in: "query", required: true, schema: instant }] },
  { method: "get", path: base, operationId: "readReceiptCost", summary: "按原实收关联读取成本与近50次修订", tag: "RentalCore", permissions: [ACQUISITION_COST_VIEW], responseSchema: "ReceiptCostView" },
  { method: "post", path: base + "/commands/{action}", operationId: "commandReceiptCost", summary: "核查看权、对应办理权、权益和原实收修订后登记或审批成本",
    tag: "RentalCore", permissions: [COST_MANAGE, COST_CONFIRM], requestSchema: "ReceiptCostCommand", responseSchema: "ReceiptCostReceipt", parameters: [{ name: "action", in: "path", required: true, schema: action }] },
  { method: "get", path: base + "/operations/{operationId}", operationId: "readReceiptCostReceipt", summary: "以本人原操作键在当前受权范围核收据",
    tag: "RentalCore", permissions: [ACQUISITION_COST_VIEW], responseSchema: "ReceiptCostReceipt", parameters: [{ name: "action", in: "query", required: true, schema: action }] }
];
