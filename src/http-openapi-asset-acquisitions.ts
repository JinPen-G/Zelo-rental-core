/** 取得凭证的公开读/命令/原收据；原库存、付款与成本仍由各自权威执行。 */
import { ACQUISITION_ACTIONS, ACQUISITION_STATUSES, ACQUISITION_READ_CODES } from "./asset-acquisitions";
import { RENTAL_CURRENCY_CODES } from "./contracts";
import { objectOf, ref, type SchemaObject, type ContractOperation } from "./http-openapi-contract";
const id: SchemaObject = { type: "string", minLength: 1, maxLength: 191 };
const uuid: SchemaObject = { type: "string", format: "uuid" };
const instant: SchemaObject = { type: "string", format: "date-time" };
const text = (maxLength: number): SchemaObject => ({ type: "string", minLength: 1, maxLength });
const money: SchemaObject = { type: "number", minimum: 0, maximum: 1_000_000_000, multipleOf: .01, nullable: true };
const revision: SchemaObject = { type: "integer", minimum: 0, maximum: 2_000_000_000 };
const operation: SchemaObject = { type: "string", pattern: "^[A-Za-z0-9_-]{1,128}$" };
const action: SchemaObject = { type: "string", enum: [...ACQUISITION_ACTIONS] };
const sourceType: SchemaObject = { type: "string", enum: ["asset_onboarding", "stock_receive"] };
const array = (items: SchemaObject, maxItems?: number): SchemaObject => ({ type: "array", items, ...(maxItems ? { maxItems } : {}) });
const obj = (fields: Record<string, SchemaObject>) => objectOf(fields, Object.keys(fields), false);
const quantity: SchemaObject = { type: "integer", minimum: 1, maximum: 10_000_000 };
const line = objectOf({ id: uuid, itemGroupId: id, locationId: id, unit: text(191), quantity, amount: money, taxAmount: money, freightAmount: money,
  installationAmount: money, note: { ...text(500), nullable: true } }, ["id", "itemGroupId", "locationId", "quantity", "amount", "taxAmount", "freightAmount", "installationAmount", "note"], false);
const fields = obj({ supplierName: text(200), sourceReference: text(200), source: { type: "string", enum: ["purchased", "entrusted", "leased", "other"] },
  occurredAt: { ...instant, nullable: true }, currency: { type: "string", enum: [...RENTAL_CURRENCY_CODES] },
  evidenceReference: { ...text(1000), nullable: true }, note: { ...text(1000), nullable: true }, lines: { ...array(line, 30), minItems: 1 } });
const writeFields: SchemaObject = { ...fields, properties: { ...fields.properties,
  lines: { ...array({ ...line, required: [...(line.required ?? []), "unit"] }, 30), minItems: 1 } } };
const source = obj({ type: sourceType, id, scopeBasis: { type: "string", enum: ["current_asset", "original_receipt"] },
  assetId: { ...id, nullable: true }, assetNo: { ...text(191), nullable: true }, itemGroupId: id, locationId: id, recordedAt: instant,
  quantity: { ...quantity, maximum: 2_147_483_647 }, operationId: { ...id, nullable: true }, label: text(300) });
const link = obj({ id: uuid, lineId: uuid, quantity, source, status: { type: "string", enum: ["active", "voided"] },
  recordedAt: instant, recordedBy: id, voidedAt: { ...instant, nullable: true }, voidedBy: { ...id, nullable: true } });
const record = obj({ id: uuid, tenantId: id, workspaceId: id, revision: { ...revision, minimum: 1 },
  status: { type: "string", enum: [...ACQUISITION_STATUSES] }, fields,
  linesContext: array(obj({ lineId: uuid, itemGroupName: text(200), locationName: text(200) }), 30), links: array(link, 200),
  createdAt: instant, createdBy: id, updatedAt: instant, updatedBy: id, confirmedAt: { ...instant, nullable: true }, confirmedBy: { ...id, nullable: true } });
const command = { operationId: operation, expectedRevision: revision, reason: text(500), confirmed: { type: "boolean", enum: [true] } as SchemaObject };
export const RENTAL_ACQUISITION_SCHEMAS: Record<string, SchemaObject> = {
  AssetAcquisition: record,
  AcquisitionCommand: { oneOf: [obj(command), obj({ ...command, fields: writeFields }), obj({ ...command, lineId: uuid, sourceType, sourceId: id, quantity }),
    obj({ ...command, linkId: uuid })], description: "save/correct须fields且每行明确unit；link须lineId/sourceType/sourceId/quantity；void_link须linkId；其余只接受共同命令字段。历史正文unit可缺失，读取不补填。可空金额/资料须明确null。含费用总额包含运装，税额为其中税额；凭证确认不确认成本或付款。" },
  AcquisitionView: obj({ record: ref("AssetAcquisition"), history: array(obj({ action, operationId: operation, reason: text(500),
    before: { ...record, nullable: true }, after: ref("AssetAcquisition") }), 50), historyTruncated: { type: "boolean" }, timeZone: text(100) }),
  AcquisitionList: obj({ rows: array(ref("AssetAcquisition"), 50), hasMore: { type: "boolean" }, offset: revision, timeZone: text(100) }),
  AcquisitionOptions: obj({ groups: array(obj({ id, name: text(200), unit: text(191) }), 1000), locations: array(obj({ id, name: text(200) }), 1000),
    sources: array(source, 50), sourcesTruncated: { type: "boolean" }, sourceOffset: revision, timeZone: text(100) }),
  AcquisitionReceipt: { oneOf: [obj({ status: { type: "string", enum: ["unknown"] } }), obj({ status: { type: "string", enum: ["committed"] },
    operationId: operation, action, id: uuid, revision: { ...revision, minimum: 1 } }), obj({ status: { type: "string", enum: ["rejected"] },
    operationId: operation, action, id: uuid, expectedRevision: revision, message: { type: "string" } })] }
};
const base = "/api/rental/v1/asset-acquisitions";
const query = (name: string, schema: SchemaObject) => ({ name, in: "query" as const, schema });
export const RENTAL_ACQUISITION_OPERATIONS: ContractOperation[] = [
  { method: "get", path: base, operationId: "assetAcquisitions", tag: "RentalCore", summary: "当前范围取得凭证，每页50条；来源筛选只收窄范围，无全量总额",
    permissions: [...ACQUISITION_READ_CODES], responseSchema: "AcquisitionList", parameters: [query("offset", { ...revision, maximum: 100_000 }), query("sourceType", sourceType), query("sourceId", id)] },
  { method: "get", path: "/api/rental/v1/asset-acquisition-options", operationId: "assetAcquisitionOptions", tag: "RentalCore", summary: "受权型号/地点与每页50条原接收候选；两项筛选同时提供，原单件历史未记录型号地点时明确当前资产关联范围",
    permissions: [...ACQUISITION_READ_CODES], responseSchema: "AcquisitionOptions", parameters: [query("itemGroupId", id), query("locationId", id), query("sourceOffset", { ...revision, maximum: 100_000 })] },
  { method: "get", path: `${base}/{id}`, operationId: "assetAcquisition", tag: "RentalCore", summary: "取得凭证及最近50次原修订，历史前像仍核当前范围",
    permissions: [...ACQUISITION_READ_CODES], responseSchema: "AcquisitionView" },
  { method: "post", path: `${base}/{id}/commands/{action}`, operationId: "commandAssetAcquisition", tag: "RentalCore", summary: "原键命令：confirm/return_draft/correct需confirm，其余需manage；员工不可执行确认类动作",
    permissions: ["rental-core:asset:acquisition:manage", "rental-core:asset:acquisition:confirm"], requestSchema: "AcquisitionCommand", responseSchema: "AcquisitionReceipt",
    parameters: [{ name: "action", in: "path", required: true, schema: action }] },
  { method: "get", path: `${base}/{id}/operations/{operationId}`, operationId: "assetAcquisitionReceipt", tag: "RentalCore", summary: "本人原操作只读收据，unknown不允许重发；不新增Core停用例外",
    permissions: [...ACQUISITION_READ_CODES], responseSchema: "AcquisitionReceipt", parameters: [{ ...query("action", action), required: true }] }
];
