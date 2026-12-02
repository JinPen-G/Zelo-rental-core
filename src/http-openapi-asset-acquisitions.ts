/** 取得凭证的公开读/命令/原收据；原库存、付款与成本仍由各自权威执行。 */
import { ACQUISITION_ACTIONS, ACQUISITION_STATUSES, ACQUISITION_READ_CODES } from "./asset-acquisitions";
import { ACQUISITION_COST_VIEW } from "./acquisition-cost-basis";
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
fields.properties!.evidenceFileIds = { type: "array", items: id, maxItems: 30, uniqueItems: true,
  description: "当前修订明确选择的已冻结附件ID；缺失保持旧历史，空数组表示本次未选。上传不自动变更清单。" };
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
  CreateAcquisitionEvidenceRequest: objectOf({ idempotencyKey: operation, expectedRevision: { ...revision, minimum: 1 },
    fileName: { type: "string", pattern: "\\S", maxLength: 180 }, mimeType: { type: "string", enum: ["image/jpeg", "image/png", "image/webp", "application/pdf"] },
    sizeBytes: { type: "integer", minimum: 1, maximum: 20 * 1024 * 1024 }, contentHash: { type: "string", pattern: "^[a-f0-9]{64}$" } },
  ["expectedRevision", "idempotencyKey", "fileName", "mimeType", "sizeBytes", "contentHash"], false),
  CompleteAcquisitionEvidenceRequest: objectOf({ checksum: { type: "string", pattern: "^[a-f0-9]{64}$" } }, ["checksum"], false),
  AcquisitionEvidenceFile: objectOf({ id, fileName: text(180), mimeType: text(100), sizeBytes: { type: "integer", minimum: 1 }, uploadedBy: id, createdAt: instant },
    ["id", "fileName", "mimeType", "sizeBytes", "createdAt"], false),
  AcquisitionEvidenceObservation: objectOf({ operationId: operation, status: { type: "string", enum: ["unknown", "pending_upload", "freeze_pending", "failed", "completed"] },
    descriptionHash: { type: "string", pattern: "^[a-f0-9]{64}$" }, file: ref("AcquisitionEvidenceFile"), retryable: { type: "boolean", enum: [false] } }, ["operationId", "status", "retryable"], false),
  AcquisitionCostBasis: obj({ acquisitionId: uuid, revision: { ...revision, minimum: 1 },
    currency: { type: "string", enum: [...RENTAL_CURRENCY_CODES] }, method: { type: "string", enum: ["receipt_quantity_cumulative_v1"] },
    lines: array(obj({ lineId: uuid, itemGroupId: id, locationId: id, unit: { ...text(191), nullable: true }, quantity,
      receivedQuantity: { ...quantity, minimum: 0 }, outstandingQuantity: { ...quantity, minimum: 0 }, declaredAmount: money,
      receivedAmount: money, outstandingAmount: money, shares: array(obj({ claimId: uuid, receiptId: id, receiptType: sourceType,
        assetId: { ...id, nullable: true }, receivedAt: instant, quantity, amount: money }), 200) }), 30) }),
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
  ...([
    ["", "listAcquisitionEvidence", array(ref("AcquisitionEvidenceFile"), 200)],
    ["/operations/{operationId}", "observeAcquisitionEvidence", "AcquisitionEvidenceObservation"],
    ["/{fileId}/download-url", "downloadAcquisitionEvidence", "FileDownloadUrlSummary"]
  ] as const).map(([suffix, operationId, responseSchema]) => ({ method: "get" as const, path: `${base}/{acquisitionId}/evidence${suffix}`, operationId,
    tag: "RentalCore", summary: "取得凭证附件当前范围读取；普通列表/下载核ALC权益，本人原操作观察不签发PUT或新权限", permissions: [...ACQUISITION_READ_CODES], responseSchema })),
  ...([
    ["/uploads", "createAcquisitionEvidence", "CreateAcquisitionEvidenceRequest", "FileUploadSessionSummary"],
    ["/uploads/{sessionId}/complete", "completeAcquisitionEvidence", "CompleteAcquisitionEvidenceRequest", "AcquisitionEvidenceFile"],
    ["/operations/{operationId}/reconcile", "reconcileAcquisitionEvidence", undefined, "AcquisitionEvidenceObservation"]
  ] as const).map(([suffix, operationId, requestSchema, responseSchema]) => ({ method: "post" as const, path: `${base}/{acquisitionId}/evidence${suffix}`, operationId,
    tag: "RentalCore", summary: "草稿附件需manage，已确认补件需营运端confirm；新派发核ALC权益/原修订，reconcile仅核已有冻结结果，上传不改变正文清单",
    permissions: ["rental-core:asset:acquisition:manage", "rental-core:asset:acquisition:confirm"], ...(requestSchema ? { requestSchema } : {}), responseSchema })),
  { method: "get", path: `${base}/{id}/cost-basis`, operationId: "acquisitionCostBasis", tag: "RentalCore",
    summary: "当前确认修订的实收金额依据，另核凭证读取权、原接收范围及资产生命周期权益",
    permissions: [ACQUISITION_COST_VIEW], responseSchema: "AcquisitionCostBasis",
    parameters: [{ ...query("revision", { ...revision, minimum: 1 }), required: true }] },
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
