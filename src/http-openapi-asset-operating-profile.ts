/** 公开经营档案合同使用领域的字段集合、枚举和限制；无第二套HTTP DTO，输入由原Zod合同解析。 */
import { ASSET_PROFILE_SOURCES, ASSET_PROFILE_OWNERS, ASSET_PROFILE_LIMITS, ASSET_PROFILE_READ_CODES,
  ASSET_PROFILE_ID_PATTERN, ASSET_PROFILE_OPERATION_PATTERN, AssetOperatingProfileFieldsSchema, AssetOperatingProfileSchema } from "./asset-operating-profile";
import { RENTAL_CURRENCY_CODES } from "./contracts";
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
export const RENTAL_ASSET_PROFILE_SCHEMAS: Record<string, SchemaObject> = {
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
  { method: "get", path, operationId: "readAssetOperatingProfile", summary: "读取当前范围单件资产经营登记、实物保管地点与最近200次修订", tag: "RentalCore",
    permissions: [...ASSET_PROFILE_READ_CODES], responseSchema: "RentalAssetOperatingProfileView" },
  { method: "post", path, operationId: "saveAssetOperatingProfile", summary: "按原键及预期版本追加经营档案修订，不产生库存或资金变化", tag: "RentalCore",
    permissions: ["rental-core:asset:profile:manage"], requestSchema: "SaveRentalAssetOperatingProfile", responseSchema: "RentalAssetOperatingProfileReceipt" },
  { method: "get", path: `${path}/operations/{operationId}`, operationId: "readAssetOperatingProfileReceipt", summary: "只读本人原操作收据；unknown不能重发；未登记Core停用善后例外", tag: "RentalCore",
    permissions: [...ASSET_PROFILE_READ_CODES], responseSchema: "RentalAssetOperatingProfileReceipt" }
];
