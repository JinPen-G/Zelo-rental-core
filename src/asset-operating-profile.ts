/** 单件资产经营资料与修订依据；登记不授予出租/处置权，不生成库存、采购或资金事实。 */
import { z } from "zod";
import { RENTAL_CURRENCY_CODES, type RentalCurrency } from "./contracts";
import type { RentalAssetRegistrationSource } from "./asset-receiving-sources";

export const ASSET_PROFILE_READ_CODES = ["rental-core:asset:profile:view", "rental-core:asset:profile:manage"] as const;
export const ASSET_PROFILE_SOURCES = ["purchased", "entrusted", "leased", "other", "unknown"] as const;
export const ASSET_PROFILE_OWNERS = ["tenant", "external", "unknown"] as const;
export const ASSET_PROFILE_LIMITS = { owner: 200, reference: 200, note: 1000, reason: 500 } as const;
export const ASSET_PROFILE_ID_PATTERN = "^[A-Za-z0-9][A-Za-z0-9._:-]{0,190}$";
export const ASSET_PROFILE_OPERATION_PATTERN = "^[A-Za-z0-9_-]{1,128}$";
export const assetProfileId = z.string().regex(new RegExp(ASSET_PROFILE_ID_PATTERN));
const instant = z.string().datetime({ offset: true });
const optionalText = (max: number) => z.string().trim().min(1).max(max).nullable();
export const AssetOperatingProfileFieldsSchema = z.object({
  source: z.enum(ASSET_PROFILE_SOURCES), ownerKind: z.enum(ASSET_PROFILE_OWNERS),
  ownerName: optionalText(ASSET_PROFILE_LIMITS.owner),
  acquiredAt: instant.nullable(), activatedAt: instant.nullable(), effectiveFrom: instant,
  currency: z.string().refine((value): value is RentalCurrency => RENTAL_CURRENCY_CODES.includes(value as RentalCurrency), "经营币种无效").nullable(),
  sourceReference: optionalText(ASSET_PROFILE_LIMITS.reference), note: optionalText(ASSET_PROFILE_LIMITS.note)
}).strict();
export type RentalAssetOperatingProfileFields = z.infer<typeof AssetOperatingProfileFieldsSchema>;
export const SaveAssetOperatingProfileSchema = AssetOperatingProfileFieldsSchema.extend({
  operationId: z.string().regex(new RegExp(ASSET_PROFILE_OPERATION_PATTERN)),
  expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  reason: z.string().trim().min(1).max(ASSET_PROFILE_LIMITS.reason), confirmed: z.literal(true)
}).strict().superRefine((value, context) => {
  if ((value.ownerKind === "external") !== (value.ownerName !== null))
    context.addIssue({ code: "custom", path: ["ownerName"], message: "外部所有权人须填写名称；租户或待核权属不填外部名称" });
  if (value.acquiredAt && value.activatedAt && Date.parse(value.activatedAt) < Date.parse(value.acquiredAt))
    context.addIssue({ code: "custom", path: ["activatedAt"], message: "启用时间不能早于取得时间" });
  if (value.source !== "unknown" && !value.sourceReference)
    context.addIssue({ code: "custom", path: ["sourceReference"], message: "已登记来源须填写原凭证或历史补录依据" });
});
export type SaveRentalAssetOperatingProfile = z.infer<typeof SaveAssetOperatingProfileSchema>;
export const AssetOperatingProfileSchema = AssetOperatingProfileFieldsSchema.extend({
  tenantId: assetProfileId, workspaceId: assetProfileId, assetId: assetProfileId,
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), recordedAt: instant, recordedBy: assetProfileId
}).strict();
export type RentalAssetOperatingProfile = z.infer<typeof AssetOperatingProfileSchema>;
export const AssetOperatingProfileEventSchema = z.object({
  operationId: z.string().regex(new RegExp(ASSET_PROFILE_OPERATION_PATTERN)),
  reason: z.string().min(1).max(ASSET_PROFILE_LIMITS.reason),
  before: AssetOperatingProfileSchema.nullable(), after: AssetOperatingProfileSchema
}).strict();
export type RentalAssetOperatingProfileEvent = z.infer<typeof AssetOperatingProfileEventSchema>;
export interface RentalAssetOperatingProfileView {
  assetId: string; timeZone: string; profile: RentalAssetOperatingProfile | null;
  /** 当前实物保管地点，不能冒充历史所有权人的地点。 */
  custody: { locationId: string; locationName: string };
  registration: RentalAssetRegistrationSource;
  history: RentalAssetOperatingProfileEvent[]; historyTruncated: boolean;
}
export type RentalAssetOperatingProfileReceipt = { status: "unknown" } | {
  status: "committed"; operationId: string; assetId: string; revision: number;
} | { status: "rejected"; operationId: string; assetId: string; expectedRevision: number; message: string };
