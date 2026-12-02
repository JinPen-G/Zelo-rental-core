/** 公开经营档案合同使用领域的字段集合、枚举和限制；无第二套HTTP DTO，输入由原Zod合同解析。 */
import { ASSET_PROFILE_SOURCES, ASSET_PROFILE_OWNERS, ASSET_PROFILE_LIMITS, ASSET_PROFILE_READ_CODES,
  ASSET_PROFILE_ID_PATTERN, ASSET_PROFILE_OPERATION_PATTERN, AssetOperatingProfileFieldsSchema, AssetOperatingProfileSchema } from "./asset-operating-profile";
import { RENTAL_CURRENCY_CODES } from "./contracts";
import { ASSET_LINEAGE_PAGE_SIZE, type RentalAssetRentalLineageAllocation, type RentalAssetRentalLineageOrder,
  type RentalAssetRentalLineageView } from "./asset-rental-lineage";
import { objectOf, arrayOf, ref, type SchemaObject, type ContractOperation } from "./http-openapi-contract";
const id: SchemaObject = { type: "string", pattern: ASSET_PROFILE_ID_PATTERN };
const instant: SchemaObject = { type: "string", format: "date-time" };
const operation: SchemaObject = { type: "string", pattern: ASSET_PROFILE_OPERATION_PATTERN };
const revision: SchemaObject = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const text = (maxLength: number): SchemaObject => ({ type: "string", minLength: 1, maxLength, pattern: "\\S" });
const fields: Record<keyof typeof AssetOperatingProfileFieldsSchema.shape, SchemaObject> = {
  source: { type: "string", enum: [...ASSET_PROFILE_SOURCES] }, ownerKind: { type: "string", enum: [...ASSET_PROFILE_OWNERS] },
  ownerName: { ...text(ASSET_PROFILE_LIMITS.owner), nullable: true }, acquiredAt: { ...instant, nullable: true },
  activatedAt: { ...instant, nullable: true }, effectiveFrom: instant,
  currency: { type: "string", enum: [...RENTAL_CURRENCY_CODES, null], nullable: true },
  sourceReference: { ...text(ASSET_PROFILE_LIMITS.reference), nullable: true }, note: { ...text(ASSET_PROFILE_LIMITS.note), nullable: true }
};
const request = { ...fields, operationId: operation, expectedRevision: revision, reason: text(ASSET_PROFILE_LIMITS.reason),
  confirmed: { type: "boolean", enum: [true] } as SchemaObject };
const profile = objectOf({ ...fields, tenantId: id, workspaceId: id, assetId: id, revision: { ...revision, minimum: 1 },
  recordedAt: instant, recordedBy: id }, Object.keys(AssetOperatingProfileSchema.shape), false);
const complete = (value: Record<string, SchemaObject>) => objectOf(value, Object.keys(value), false);
const one: SchemaObject = { type: "integer", enum: [1] };
const lineageAllocation: Record<keyof RentalAssetRentalLineageAllocation, SchemaObject> = {
  id, orderLineId: id, itemGroupId: { ...id, nullable: true }, assetNo: { type: "string", nullable: true }, quantity: one,
  status: { type: "string", enum: ["pre_assigned", "locked", "allocated", "picked_up", "consumed", "returned", "released"] },
  current: { type: "boolean" }, assignedAt: { ...instant, nullable: true }, exchangeId: { ...id, nullable: true },
  pickupReceipt: { ...complete({ batchId: id,
    basis: { type: "string", enum: ["direct_handover", "inspection", "carrier_signature", "exchange"] },
    pickedUpAt: instant, recordedAt: instant, sourceAllocationId: id, orderLineId: id, quantity: one }), nullable: true },
  returnReceipt: { ...complete({ batchId: id, returnedAt: instant, sourceAllocationId: id, orderLineId: id, quantity: one }), nullable: true },
  possession: complete({
    status: { type: "string", enum: ["missing", "conflict", "open", "closed"] },
    startAt: { ...instant, nullable: true }, endAt: { ...instant, nullable: true },
    endSource: { ...complete({ kind: { type: "string", enum: ["return_receipt", "carrier_handoff"] }, id }), nullable: true }
  })
};
const lineageOrder: Record<keyof RentalAssetRentalLineageOrder, SchemaObject> = {
  orderId: id, orderNo: { type: "string" }, plannedStartAt: instant, plannedEndAt: instant, carrierRentalStartAt: { ...instant, nullable: true },
  allocations: { ...arrayOf(complete(lineageAllocation)), maxItems: 200 },
  changes: { ...arrayOf(complete({ id, at: instant, action: { type: "string" },
    before: arrayOf(complete({ allocationId: id, status: { type: "string" } })), after: arrayOf(complete({ allocationId: id, status: { type: "string" } })) })), maxItems: 500 },
  inspections: { ...arrayOf(complete({ id, revision: { ...revision, minimum: 1 }, stage: { type: "string", enum: ["pickup", "return"] },
    recordedAt: instant, exchangeId: { ...id, nullable: true }, allocations: arrayOf(complete({ allocationId: id, quantity: one })) })), maxItems: 200 },
  unboundInspectionCount: { type: "integer", minimum: 0, maximum: 200 }
};
const lineageView: Record<keyof RentalAssetRentalLineageView, SchemaObject> = {
  assetId: id, after: { ...id, nullable: true }, nextAfter: { ...id, nullable: true }, orders: { ...arrayOf(complete(lineageOrder)), maxItems: ASSET_LINEAGE_PAGE_SIZE }
};
const registered = { assetId:id, registrationId:id };
const linked = { ...registered, acquisitionId:{type:"string",format:"uuid"} as SchemaObject, claimId:{type:"string",format:"uuid"} as SchemaObject };
const costMoney:SchemaObject = {type:"number",minimum:0,multipleOf:0.01,maximum:1_000_000_000};
export const RENTAL_ASSET_PROFILE_SCHEMAS: Record<string, SchemaObject> = {
  SerializedAcquisitionCost: {oneOf:[
    complete({assetId:id,status:{type:"string",enum:["registration_missing","registration_conflict"]}}),
    complete({...registered,status:{type:"string",enum:["unlinked"]}}),complete({...linked,status:{type:"string",enum:["pending"]}}),
    complete({...linked,status:{type:"string",enum:["confirmed"]},acquisitionRevision:{...revision,minimum:1},costRevision:{...revision,minimum:1},
      recordedAt:instant,currency:{type:"string",enum:[...RENTAL_CURRENCY_CODES]},amount:costMoney,capital:costMoney,expense:costMoney})
  ]},
  RentalAssetRentalLineageView: complete(lineageView),
  SaveRentalAssetOperatingProfile: { ...objectOf(request, Object.keys(request), false),
    description: "所有可空字段必须明确传null。外部所有权人必填名称；其他权属不填外部名称。已知来源须有依据。启用不早于取得，时间为已发生事实。登记不构成权属验证或经营授权。" },
  RentalAssetOperatingProfile: profile,
  RentalAssetOperatingProfileEvent: objectOf({ operationId: operation, reason: text(ASSET_PROFILE_LIMITS.reason),
    before: { ...profile, nullable: true }, after: ref("RentalAssetOperatingProfile") }, ["operationId", "reason", "before", "after"], false),
  RentalAssetOperatingProfileView: objectOf({ assetId: id, timeZone: { type: "string" }, profile: { ...profile, nullable: true },
    registration: ref("RentalAssetRegistrationSource"),
    custody: objectOf({ locationId: id, locationName: { type: "string" } }, ["locationId", "locationName"], false),
    history: arrayOf("RentalAssetOperatingProfileEvent"), historyTruncated: { type: "boolean" } },
    ["assetId", "timeZone", "profile", "custody", "registration", "history", "historyTruncated"], false),
  RentalAssetOperatingProfileReceipt: { oneOf: [objectOf({ status: { type: "string", enum: ["unknown"] } }, ["status"], false),
    objectOf({ status: { type: "string", enum: ["committed"] }, operationId: operation, assetId: id, revision: { ...revision, minimum: 1 } },
      ["status", "operationId", "assetId", "revision"], false),
    objectOf({ status: { type: "string", enum: ["rejected"] }, operationId: operation, assetId: id, expectedRevision: revision, message: { type: "string" } },
      ["status", "operationId", "assetId", "expectedRevision", "message"], false)] }
};
const path = "/api/rental/v1/assets/{assetId}/operating-profile";
export const RENTAL_ASSET_PROFILE_OPERATIONS: ContractOperation[] = [
  { method:"get", path:path+"/acquisition-cost", operationId:"readSerializedAcquisitionCost",tag:"RentalCore",
    summary:"按单件原登记和有效接收关联核当前确认成本、币种及分类，同时要求原资产、档案、凭证与成本范围",
    permissions:["rental-core:asset:cost:view"],responseSchema:"SerializedAcquisitionCost" },
  { method: "get", path: `${path}/rental-lineage`, operationId: "readAssetRentalLineage", tag: "RentalCore",
    summary: "读取单件资产原分配及明确绑定的交接检查；同时要求经营档案、资产、订单读取权及ALC权益；不推定实际租赁区间或收益",
    permissions: [...ASSET_PROFILE_READ_CODES], responseSchema: "RentalAssetRentalLineageView",
    parameters: [{ name: "after", in: "query", schema: id, description: "沿本资产使用上页nextAfter；每页按原订单ID升序最多20项，独立一致快照并复核当前范围。翻页期间历史新增可通过刷新首页重读。" }] },
  { method: "get", path, operationId: "readAssetOperatingProfile", summary: "读取当前范围单件资产经营登记、实物保管地点与最近200次修订", tag: "RentalCore",
    permissions: [...ASSET_PROFILE_READ_CODES], responseSchema: "RentalAssetOperatingProfileView" },
  { method: "post", path, operationId: "saveAssetOperatingProfile", summary: "按原键及预期版本追加经营档案修订，不产生库存或资金变化", tag: "RentalCore",
    permissions: ["rental-core:asset:profile:manage"], requestSchema: "SaveRentalAssetOperatingProfile", responseSchema: "RentalAssetOperatingProfileReceipt" },
  { method: "get", path: `${path}/operations/{operationId}`, operationId: "readAssetOperatingProfileReceipt", summary: "只读本人原操作收据；unknown不能重发；未登记Core停用善后例外", tag: "RentalCore",
    permissions: [...ASSET_PROFILE_READ_CODES], responseSchema: "RentalAssetOperatingProfileReceipt" }
];
